/**
 * Official site (starwarsunlimited.com) card-database API client & mapper.
 *
 * Pure URL and data-mapping logic with no Vite-specific imports, so both the
 * Node scraper and the Vitest suite can import it (same rule as cardData.js).
 *
 * HISTORY
 *
 * 1. Originally starwarsunlimited.com ran Strapi v4 at
 *    `https://admin.starwarsunlimited.com/api/card-list`, and the scraper
 *    used Playwright to intercept the browser's XHRs (which accidentally
 *    inherited UI type filters until we built the query ourselves).
 * 2. In late 2026 starwarsunlimited.com migrated to a Payload CMS backend at
 *    `https://back.starwarsunlimited.com/api/card-database/{filters,cards}`,
 *    retiring `admin.starwarsunlimited.com` completely. The new JSON endpoints
 *    are directly queryable over HTTPS without a headless browser.
 *
 * @environment:none — pure functions, safe everywhere
 */

import { normalizeCardNumber } from './cardReconcile.js';

/** Live Payload CMS endpoints backing starwarsunlimited.com/cards. */
export const OFFICIAL_FILTERS_ENDPOINT =
  'https://back.starwarsunlimited.com/api/card-database/filters';

export const OFFICIAL_CARDS_ENDPOINT =
  'https://back.starwarsunlimited.com/api/card-database/cards';

/** Kept as an alias so existing imports keep resolving. */
export const OFFICIAL_CARD_LIST_ENDPOINT = OFFICIAL_CARDS_ENDPOINT;

/** Maximum `limit` accepted per category bucket by the Payload cards endpoint. */
export const MAX_PAGE_SIZE = 100;

/**
 * Weekly Play expansion codes on starwarsunlimited.com (`*WP`) that correspond
 * to existing swu-db codes (`*OP` / `*P`). Mapping them at ingest prevents
 * duplicate set buckets and lets official card text reconcile against swu-db.
 */
export const OFFICIAL_SET_CODE_ALIASES = {
  JTLWP: 'JTLOP',
  LOFWP: 'LOFOP',
  SECWP: 'SECOP',
  LAWWP: 'LAWP',
  ASHWP: 'ASHOP',
  HMWWP: 'HMWP',
};

/**
 * Normalise an official expansion code onto the canonical set code used in
 * Firestore and swu-db.
 *
 * @param {string|null|undefined} code
 * @returns {string}
 */
export function normalizeOfficialSetCode(code) {
  const trimmed = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!trimmed) return '';
  return OFFICIAL_SET_CODE_ALIASES[trimmed] || trimmed;
}

/**
 * Build a Payload card-database query URL, discarding any UI query parameters
 * that might have been present on `capturedUrl`.
 *
 * `printingType` defaults to `'all'` rather than `'default'` because reprints
 * (e.g. Icons 2027 returning cards) and Gift Box exclusives (`G26`, whose
 * printings carry `printingType: 'variant'`, `variantType: 'gift-box'`) are
 * excluded by `printingType=default`.
 *
 * @param {string|null} capturedUrl optional endpoint URL override
 * @param {{page?:number, pageSize?:number, setId?:string|null, printingType?:string}} options
 * @returns {string}
 */
export function buildCardListUrl(
  capturedUrl,
  { page = 1, pageSize = MAX_PAGE_SIZE, setId = null, printingType = 'all' } = {}
) {
  let base;
  try {
    base = new URL(capturedUrl || OFFICIAL_CARDS_ENDPOINT);
  } catch {
    base = new URL(OFFICIAL_CARDS_ENDPOINT);
  }

  // Keep only origin + pathname; rebuild every query parameter from scratch.
  const url = new URL(`${base.origin}${base.pathname}`);
  const size = Math.min(Math.max(1, Number(pageSize) || MAX_PAGE_SIZE), MAX_PAGE_SIZE);

  url.searchParams.set('locale', 'en');
  url.searchParams.set('page', String(Math.max(1, Number(page) || 1)));
  url.searchParams.set('limit', String(size));
  url.searchParams.set('filters[printingType]', printingType || 'all');

  if (setId) {
    url.searchParams.set('filters[sets][0]', String(setId));
  }

  return url.toString();
}

/**
 * Build the filters discovery URL (`sets`, `aspects`, `cardTypes`, etc.).
 *
 * @param {string|null} [endpoint]
 * @returns {string}
 */
export function buildFiltersUrl(endpoint = OFFICIAL_FILTERS_ENDPOINT) {
  const url = new URL(endpoint || OFFICIAL_FILTERS_ENDPOINT);
  url.searchParams.set('locale', 'en');
  return url.toString();
}

const TITLE_CASE_ICONS = {
  exhaust: 'Exhaust',
  aggression: '[Aggression]',
  vigilance: '[Vigilance]',
  command: '[Command]',
  cunning: '[Cunning]',
  heroism: '[Heroism]',
  villainy: '[Villainy]',
  unique: '[Unique]',
};

function formatLexicalIcon(iconName, inBracket) {
  const raw = String(iconName || '').trim().toLowerCase();
  if (!raw) return '';

  const costMatch = raw.match(/^cost_(\d+|x)$/i);
  if (costMatch) {
    const amount = costMatch[1].toUpperCase();
    if (inBracket) return `C=${amount}`;
    return `${amount} ${amount === '1' ? 'resource' : 'resources'}`;
  }

  if (TITLE_CASE_ICONS[raw]) return TITLE_CASE_ICONS[raw];
  return `[${raw}]`;
}

function appendTokenWithSpacing(current, token) {
  if (!token) return current;
  if (!current) return token;

  const prevChar = current[current.length - 1];
  const nextChar = token[0];

  // Payload omits spaces around inline icon nodes ("costs" + icon(2) + "less",
  // or "," + icon(exhaust)). Insert a space after commas or between word chars.
  if (prevChar === ',' && nextChar !== ' ') {
    return `${current} ${token}`;
  }
  if (/[A-Za-z0-9\]]/.test(prevChar) && /[A-Za-z0-9[]/.test(nextChar)) {
    return `${current} ${token}`;
  }
  return `${current}${token}`;
}

/**
 * Render Payload's Lexical rich-text AST (`abilityText` / `auxiliaryText`)
 * into plain SWU card text matching swu-db conventions.
 *
 * @param {object|null|undefined} lexical
 * @returns {string|undefined}
 */
export function lexicalToCardText(lexical) {
  const paragraphs = lexical?.root?.children;
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) return undefined;

  const lines = [];

  for (const para of paragraphs) {
    const children = Array.isArray(para?.children) ? para.children : [];
    let line = '';
    let bracketDepth = 0;

    const walkNodes = (nodes) => {
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;

        if (node.type === 'text' && typeof node.text === 'string') {
          const cleaned = node.text
            .replace(/\u00a0/g, ' ')
            .replace(/\u2013(?=\d)/g, '-');

          for (const ch of cleaned) {
            if (ch === '[') bracketDepth += 1;
            else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
          }

          if (
            line.length > 0 &&
            /[A-Za-z0-9\]]/.test(line[line.length - 1]) &&
            /^[A-Za-z0-9]/.test(cleaned) &&
            node._afterIcon
          ) {
            line += ` ${cleaned}`;
          } else {
            line += cleaned;
          }
        } else if (node.type === 'icon') {
          const rendered = formatLexicalIcon(node.icon, bracketDepth > 0);
          line = appendTokenWithSpacing(line, rendered);
          // Mark if next sibling text starts immediately with a word char
          line = line.replace(/\s+$/, ' ');
        } else if (node.type === 'linebreak') {
          line += '\n';
        } else if (Array.isArray(node.children)) {
          walkNodes(node.children);
        }
      }
    };

    // Tag text nodes that immediately follow an icon node so "costs" + icon + "less"
    // gets a trailing space before "less" without breaking punctuation like "]:".
    const tagged = children.map((child, idx) => {
      if (child?.type === 'text' && idx > 0 && children[idx - 1]?.type === 'icon') {
        return { ...child, _afterIcon: true };
      }
      return child;
    });

    walkNodes(tagged);

    const trimmed = line.replace(/[ \t]+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
  }

  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * Convert one Payload CMS printing document (`leaders.docs[i]`, `bases.docs[i]`,
 * or `other.docs[i]`) into SWU-Holocron's internal card schema.
 *
 * Only fields genuinely present on the official record are emitted so
 * reconciliation never overwrites real swu-db fields with fabricated blanks.
 *
 * @param {object} doc Payload printing document
 * @param {number} [now]
 * @returns {object}
 */
export function mapPayloadPrintingToCard(doc, now = Date.now()) {
  const cardData = doc?.card || {};
  const rev = cardData?.reverse || null;
  const hasReverse = Array.isArray(rev?.types) && rev.types.length > 0;

  const rawSetCode = doc?.set?.code || '';
  const setCode = normalizeOfficialSetCode(rawSetCode) || 'UNKNOWN';
  const setName = doc?.set?.name || setCode;

  const number = normalizeCardNumber(doc?.cardNumber);
  const typeName = cardData?.types?.[0]?.name;
  const isBase = String(typeName || '').trim().toLowerCase() === 'base';

  const frontArt = doc?.cardImage?.url || null;
  const backArt = doc?.reverse?.cardImage?.url || rev?.cardImage?.url || null;
  const officialUrl = doc?.url
    ? (doc.url.startsWith('http') ? doc.url : `https://starwarsunlimited.com${doc.url}`)
    : null;

  const mapped = {
    Set: setCode,
    SetName: setName,
    Number: number || null,
    FrontArt: frontArt,
    BackArt: backArt,
    OfficialUrl: officialUrl,
    DoubleSided: hasReverse,
    _scrapedFrom: 'official',
    _scrapedAt: now,
  };

  const setIfPresent = (key, value) => {
    if (value !== undefined && value !== null && value !== '') {
      mapped[key] = value;
    }
  };

  setIfPresent('Name', cardData.title);
  setIfPresent('Subtitle', cardData.subtitle);
  setIfPresent('Type', typeName);

  // Payload stores cost: 0 and power: 0 on Bases; bases have neither stat in SWU.
  const cost = cardData.cost ?? (hasReverse ? rev.cost : undefined);
  const power = cardData.power ?? (hasReverse ? rev.power : undefined);
  const hp = cardData.hp ?? (hasReverse ? rev.hp : undefined);

  if (!(isBase && (cost === 0 || cost === null))) setIfPresent('Cost', cost);
  if (!(isBase && (power === 0 || power === null))) setIfPresent('Power', power);
  setIfPresent('HP', hp);

  setIfPresent('Rarity', doc?.rarity?.name);

  const variantName = doc?.variantType?.name;
  if (variantName) {
    setIfPresent('VariantType', variantName === 'Standard' ? 'Normal' : variantName);
  }

  setIfPresent('FrontText', lexicalToCardText(cardData.abilityText));
  setIfPresent('EpicAction', lexicalToCardText(cardData.auxiliaryText));
  if (hasReverse) {
    setIfPresent('BackText', lexicalToCardText(rev.abilityText));
  }

  setIfPresent('OfficialCode', doc?.importId || cardData.cardUID || doc?.legacyUid);

  if (typeof cardData.unique === 'boolean') mapped.Unique = cardData.unique;

  if (Array.isArray(cardData.aspects)) {
    mapped.Aspects = cardData.aspects.map((a) => a?.name).filter(Boolean);
  }
  if (Array.isArray(cardData.traits)) {
    mapped.Traits = cardData.traits.map((t) => t?.name).filter(Boolean);
  }
  if (Array.isArray(cardData.keywords)) {
    mapped.Keywords = cardData.keywords.map((k) => k?.name).filter(Boolean);
  }

  const arenaSource =
    Array.isArray(cardData.arenas) && cardData.arenas.length > 0
      ? cardData.arenas
      : (hasReverse && Array.isArray(rev?.arenas) ? rev.arenas : undefined);
  if (Array.isArray(arenaSource)) {
    mapped.Arenas = arenaSource.map((a) => a?.name).filter(Boolean);
  }

  return mapped;
}

/**
 * Extract all printing documents from one Payload `/api/card-database/cards`
 * response (`{ leaders, bases, other }`), plus whether any bucket has more pages.
 *
 * @param {object} payload
 * @returns {{docs: Array<object>, hasNextPage: boolean}}
 */
export function extractPayloadPrintingsPage(payload) {
  if (!payload || typeof payload !== 'object') {
    return { docs: [], hasNextPage: false };
  }

  const buckets = [payload.leaders, payload.bases, payload.other].filter(
    (b) => b && typeof b === 'object'
  );

  const docs = [];
  let hasNextPage = false;

  for (const bucket of buckets) {
    if (Array.isArray(bucket.docs)) docs.push(...bucket.docs);
    if (bucket.hasNextPage === true) hasNextPage = true;
  }

  return { docs, hasNextPage };
}
