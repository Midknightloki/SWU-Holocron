/**
 * Official Site Card Scraper (Payload REST API version)
 *
 * Fetches every expansion and card printing directly from the official
 * `back.starwarsunlimited.com/api/card-database` JSON endpoints (which replaced
 * `admin.starwarsunlimited.com` in late 2026 — no headless browser needed),
 * persists `official-data` documents per set, and registers any official-only
 * expansions (such as `G26` — 2026 Gift Box) into `cardDatabase/sets` so the
 * reconciliation step can publish them even before swu-db adds them.
 */

import { initFirestore } from './firebaseAdmin.js';
import {
  buildCardListUrl,
  buildFiltersUrl,
  extractPayloadPrintingsPage,
  mapPayloadPrintingToCard,
  normalizeOfficialSetCode,
} from '../src/officialCardApi.js';
import { mergeOfficialSetsIntoRegistry } from '../src/setCatalog.js';
import { fileURLToPath } from 'url';

const OFFICIAL_BASE_URL = 'https://starwarsunlimited.com';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const isNode = typeof process !== 'undefined' && process.versions?.node;

let cachedDb = null;
async function getDb() {
  if (cachedDb) return cachedDb;
  if (isNode) {
    cachedDb = await initFirestore();
  } else {
    const { db: firestoreDb } = await import('../src/firebase.js');
    cachedDb = firestoreDb;
  }
  return cachedDb;
}

async function getAppId() {
  const { APP_ID } = await import('../src/firebase.js');
  return APP_ID;
}

/**
 * Map either a new Payload CMS printing document (`{ card, set, cardNumber }`)
 * or a legacy Strapi record (`{ attributes }`) into SWU-Holocron's card shape.
 */
function mapOfficialCardToInternal(officialCard) {
  if (officialCard && typeof officialCard === 'object' && officialCard.card && officialCard.set) {
    return mapPayloadPrintingToCard(officialCard);
  }

  const src = officialCard?.attributes || officialCard || {};
  const expansion = src.expansion?.data?.attributes || {};
  const rarity = src.rarity?.data?.attributes || {};
  const type = src.type?.data?.attributes || {};
  const type2 = src.type2?.data?.attributes || {};

  const relation = (key, mapFn) => {
    if (Array.isArray(src[key]?.data)) return src[key].data.map(mapFn).filter(Boolean);
    if (Array.isArray(src[key])) return src[key];
    return undefined;
  };

  const aspects =
    relation('aspects', (a) => a.attributes?.englishName || a.attributes?.name) ??
    (Array.isArray(src.affinities) ? src.affinities : undefined);
  const traits = relation('traits', (t) => t.attributes?.name);
  const keywords = relation('keywords', (k) => k.attributes?.name);
  const arenas =
    relation('arenas', (a) => a.attributes?.name) ??
    (src.arena !== undefined ? src.arena : undefined);

  const rawCode = expansion.code || src.expansionCode || src.set || src.setCode || 'UNKNOWN';
  const setCode = normalizeOfficialSetCode(rawCode) || 'UNKNOWN';
  const setName = expansion.name || src.expansionName || src.setName || src.set || 'Unknown Set';
  const cardId = src.cardId || src.id || src.cardUid || officialCard?.id;
  const frontArt = src.artFront?.data?.attributes?.url || src.frontArt || src.imageUrl || null;
  const backArt = src.artBack?.data?.attributes?.url || src.backArt || null;

  const card = {
    Set: setCode,
    SetName: setName,
    Number: src.number ?? src.cardNumber ?? src.serialCode ?? null,
    FrontArt: frontArt,
    BackArt: backArt,
    OfficialUrl: src.url || (cardId ? `${OFFICIAL_BASE_URL}/cards?cid=${cardId}` : null),
    _scrapedFrom: 'official',
    _scrapedAt: Date.now(),
  };

  const setIfPresent = (key, value) => {
    if (value !== undefined && value !== null && value !== '') card[key] = value;
  };

  setIfPresent('Name', src.name ?? src.title);
  setIfPresent('Subtitle', src.subtitle ?? src.subTitle);
  setIfPresent('Type', type.name || type.value || src.type);
  setIfPresent('Type2', type2.name || type2.value);
  setIfPresent('Cost', src.cost);
  setIfPresent('Power', src.power ?? src.attack);
  setIfPresent('HP', src.hp ?? src.health);
  setIfPresent('Rarity', rarity.name || rarity.englishName || src.rarity);
  setIfPresent('FrontText', src.text ?? src.frontText ?? src.description);
  setIfPresent('BackText', src.deployBox ?? src.epicAction ?? src.backText);
  setIfPresent('OfficialCode', src.officialCode ?? src.cardCode ?? src.serialCode ?? src.cardUid);
  if ('unique' in src) card.Unique = src.unique;
  if (aspects !== undefined) card.Aspects = aspects;
  if (traits !== undefined) card.Traits = traits;
  if (keywords !== undefined) card.Keywords = keywords;
  if (arenas !== undefined) card.Arenas = Array.isArray(arenas) ? arenas : [arenas];

  return card;
}

function cleanUndefined(card) {
  const cleaned = {};
  for (const [key, value] of Object.entries(card)) {
    if (value !== undefined) cleaned[key] = value;
  }
  return cleaned;
}

function filterPromoCards(cards) {
  const promoSets = ['PROMO', 'P26', 'P25', 'J25', 'J24', 'C26', 'C25', 'C24', 'G26', 'G25', 'GG', 'CST', 'MV26', 'IBH'];
  return cards.filter((card) => {
    const set = card.Set || card.expansionCode || card.set || card.setCode;
    return promoSets.includes(set);
  });
}

const SCRAPE_PAGE_SIZE = 50;
const REQUEST_DELAY_MS = 150;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJsonWithRetry(url, { retries = 5, timeoutMs = 45000 } = {}) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': USER_AGENT,
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return await res.json();
    } catch (error) {
      if (attempt === retries) throw error;
      const delay = Math.min(1000 * Math.pow(2, attempt - 1), 10000);
      console.warn(`    ↻ Retry ${attempt}/${retries - 1} in ${delay}ms (${error.message})`);
      await sleep(delay);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Fetch all official expansions and their printings via Payload's REST API.
 *
 * Iterating per set keeps pagination shallow (at most ~12 pages for the largest
 * base set) and gives us authoritative per-set metadata (`code`, `name`,
 * `releaseDate` / `createdAt`, `cardCount`) for official-only sets like `G26`.
 */
async function fetchAllOfficialPrintings({ setCodeFilter = '' } = {}) {
  const filtersUrl = buildFiltersUrl();
  console.log(`Fetching official filter catalog: ${filtersUrl}`);
  const filters = await fetchJsonWithRetry(filtersUrl);
  const filterSets = Array.isArray(filters?.sets) ? filters.sets : [];

  if (filterSets.length === 0) {
    throw new Error('Official card-database filters returned zero sets');
  }

  console.log(`Discovered ${filterSets.length} official expansions`);

  const targetCode = setCodeFilter ? normalizeOfficialSetCode(setCodeFilter) : '';
  const allDocs = [];
  const discoveredSets = [];
  const failedSets = [];

  for (const filterSet of filterSets) {
    const setId = filterSet?.id || filterSet?.value;
    if (!setId) continue;

    try {
      const firstPageUrl = buildCardListUrl(null, {
        page: 1,
        pageSize: SCRAPE_PAGE_SIZE,
        setId,
        printingType: 'all',
      });
      const firstPayload = await fetchJsonWithRetry(firstPageUrl);
      await sleep(REQUEST_DELAY_MS);

      const firstPage = extractPayloadPrintingsPage(firstPayload);
      if (firstPage.docs.length === 0) continue;

      const sampleSet = firstPage.docs[0]?.set || {};
      const canonicalCode = normalizeOfficialSetCode(sampleSet.code);

      // Short-circuit before paging the rest of a set when --filter=<CODE> is used.
      if (targetCode && canonicalCode !== targetCode) continue;

      const setDocs = [...firstPage.docs];
      let hasMore = firstPage.hasNextPage;
      let page = 2;
      const maxPages = 50;

      while (hasMore && page <= maxPages) {
        const pageUrl = buildCardListUrl(null, {
          page,
          pageSize: SCRAPE_PAGE_SIZE,
          setId,
          printingType: 'all',
        });
        const payload = await fetchJsonWithRetry(pageUrl);
        await sleep(REQUEST_DELAY_MS);
        const { docs, hasNextPage } = extractPayloadPrintingsPage(payload);
        if (docs.length === 0) break;
        setDocs.push(...docs);
        hasMore = hasNextPage;
        page += 1;
      }

      const releaseIso = sampleSet.releaseDate
        ? String(sampleSet.releaseDate).slice(0, 10)
        : (sampleSet.createdAt ? String(sampleSet.createdAt).slice(0, 10) : null);

      discoveredSets.push({
        code: canonicalCode,
        rawCode: sampleSet.code || canonicalCode,
        name: sampleSet.name || filterSet.label || canonicalCode,
        releaseDate: releaseIso,
        cardCount: setDocs.length,
      });

      console.log(
        `  ✓ [${canonicalCode}] ${sampleSet.name || filterSet.label}: ${setDocs.length} printing(s)`
      );

      // Sort so default / standard printings come before alternate variants if two
      // printings ever share a card number within the same set.
      setDocs.sort((a, b) => {
        if (Boolean(a?.isDefault) !== Boolean(b?.isDefault)) return a?.isDefault ? -1 : 1;
        const aStd = a?.variantType?.slug === 'standard' ? 0 : 1;
        const bStd = b?.variantType?.slug === 'standard' ? 0 : 1;
        if (aStd !== bStd) return aStd - bStd;
        return (Number(a?.cardNumber) || 0) - (Number(b?.cardNumber) || 0);
      });

      const seenInSet = new Set();
      for (const doc of setDocs) {
        const numKey = `${canonicalCode}_${doc?.cardNumber ?? doc?.id}`;
        if (seenInSet.has(numKey)) continue;
        seenInSet.add(numKey);
        allDocs.push(doc);
      }

      if (targetCode && canonicalCode === targetCode) break;
    } catch (error) {
      const label = filterSet?.label || setId;
      console.warn(`  ⚠️  Failed to fetch official expansion "${label}": ${error.message}`);
      failedSets.push({ label, error: error.message });
    }
  }

  if (discoveredSets.length === 0 && failedSets.length > 0) {
    throw new Error(`All official expansion fetches failed (${failedSets[0].error})`);
  }

  return {
    docs: allDocs,
    discoveredSets,
    metadata: {
      scrapedAt: Date.now(),
      source: 'back.starwarsunlimited.com',
      expansionsCount: discoveredSets.length,
    },
  };
}

async function registerOfficialOnlySets(discoveredSets) {
  if (!Array.isArray(discoveredSets) || discoveredSets.length === 0) return [];

  const db = await getDb();
  const appId = await getAppId();
  const registryRef = db
    .collection('artifacts')
    .doc(appId)
    .collection('public')
    .doc('data')
    .collection('cardDatabase')
    .doc('sets');

  const snap = await registryRef.get();
  const current = snap.exists && Array.isArray(snap.data()?.sets) ? snap.data().sets : [];
  const { registry, added } = mergeOfficialSetsIntoRegistry(current, discoveredSets);

  if (added.length > 0) {
    await registryRef.set(
      {
        sets: registry,
        setCount: registry.length,
        discoveredAt: Date.now(),
        officialMergedAt: Date.now(),
      },
      { merge: true }
    );
    console.log(
      `  ✓ Registered ${added.length} official-only set(s) into set registry: ${added.map((s) => `${s.code} (${s.name})`).join(', ')}`
    );
  }

  return added;
}

async function saveScrapedCards(cards, options = {}) {
  const { promoOnly = false } = options;
  const cardsToSave = promoOnly ? filterPromoCards(cards) : cards;

  if (cardsToSave.length === 0) {
    console.log('⚠️  No cards to save');
    return { saved: 0, skipped: 0 };
  }

  console.log(`\nSaving ${cardsToSave.length} cards to Firestore...`);

  const cardsBySet = {};
  for (const card of cardsToSave) {
    const setCode = card.Set;
    if (!cardsBySet[setCode]) cardsBySet[setCode] = [];
    cardsBySet[setCode].push(card);
  }

  const db = await getDb();
  const appId = await getAppId();

  let saved = 0;
  let skipped = 0;

  for (const [setCode, setCards] of Object.entries(cardsBySet)) {
    try {
      const setRef = db
        .collection('artifacts')
        .doc(appId)
        .collection('public')
        .doc('data')
        .collection('cardDatabase')
        .doc('sets')
        .collection(setCode)
        .doc('official-data');

      const setData = {
        code: setCode,
        name: setCards[0].SetName,
        totalCards: setCards.length,
        lastSync: Date.now(),
        syncVersion: '2.0-payload-api',
        syncSource: 'starwarsunlimited.com',
        cards: setCards,
      };

      await setRef.set(setData);
      console.log(`  ✓ Saved ${setCards.length} cards to ${setCode}/official-data`);
      saved += setCards.length;
    } catch (error) {
      console.error(`  ✗ Failed to save ${setCode}:`, error.message);
      skipped += setCards.length;
    }
  }

  return { saved, skipped };
}

async function scrapeOfficialCards(options = {}) {
  const { promoOnly = false, dryRun = false, searchFilter = '' } = options;

  console.log('='.repeat(60));
  console.log('  SWU Holocron - Official Site Card Scraper');
  console.log('='.repeat(60));
  console.log('');
  console.log(`Mode: ${promoOnly ? 'Promotional cards only' : 'All cards'}`);
  console.log(`Dry run: ${dryRun ? 'Yes (no Firestore writes)' : 'No'}`);
  console.log('');

  const startTime = Date.now();

  const { docs, discoveredSets, metadata } = await fetchAllOfficialPrintings({
    setCodeFilter: searchFilter,
  });

  console.log(`\nFetched ${docs.length} official printings across ${discoveredSets.length} expansions`);

  const mappedCards = docs
    .map(mapOfficialCardToInternal)
    .map(cleanUndefined)
    .filter((c) => c.Name && c.Set && c.Number);

  const cardsToProcess = promoOnly ? filterPromoCards(mappedCards) : mappedCards;

  console.log(`Cards to process: ${cardsToProcess.length}`);

  let result = { saved: 0, skipped: 0 };
  let addedRegistrySets = [];

  if (!dryRun) {
    result = await saveScrapedCards(cardsToProcess, { promoOnly });
    if (!promoOnly && !searchFilter) {
      addedRegistrySets = await registerOfficialOnlySets(discoveredSets);
    }
  } else {
    console.log('\n🔍 DRY RUN - No data written to Firestore');
    console.log(`Would save ${cardsToProcess.length} cards across ${discoveredSets.length} sets`);
  }

  const duration = Date.now() - startTime;

  console.log('\n' + '='.repeat(60));
  console.log('  Summary');
  console.log('='.repeat(60));
  console.log(`  ✓ Fetched (raw): ${docs.length} printings`);
  console.log(`  ✓ Processed: ${cardsToProcess.length} cards`);
  console.log(`  ✓ Saved: ${result.saved} cards`);
  console.log(`  ✓ Official-only sets registered: ${addedRegistrySets.length}`);
  console.log(`  ✗ Skipped: ${result.skipped} cards`);
  console.log(`  ⏱ Duration: ${(duration / 1000).toFixed(2)}s`);
  console.log('='.repeat(60));

  return {
    success: result.skipped === 0,
    cards: cardsToProcess,
    discoveredSets,
    addedRegistrySets,
    metadata,
    result,
  };
}

export { scrapeOfficialCards, mapOfficialCardToInternal, filterPromoCards };

if (isNode) {
  const scriptPath = fileURLToPath(import.meta.url);
  const execPath = process.argv[1];

  if (scriptPath === execPath || scriptPath.replace(/\\/g, '/') === execPath?.replace(/\\/g, '/')) {
    const args = process.argv.slice(2);
    const options = {
      promoOnly: args.includes('--promo-only'),
      dryRun: args.includes('--dry-run'),
      searchFilter: args.find((arg) => arg.startsWith('--filter='))?.split('=')[1] || '',
    };

    scrapeOfficialCards(options)
      .then((res) => {
        process.exit(res.success ? 0 : 1);
      })
      .catch((error) => {
        console.error('\n✗ Fatal error:', error);
        process.exit(1);
      });
  }
}
