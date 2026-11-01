/**
 * TCGplayer Import/Export Utilities for Star Wars: Unlimited
 *
 * Formats cards, decks, shopping lists, and saved wants/trade lists into the
 * exact syntax required by the TCGplayer Mobile App ("Import List") and
 * TCGplayer Web ("Mass Entry") with zero manual editing needed:
 *
 * Syntax:
 *   [Quantity] [Card Name] - [Subtitle] [SET] [Number] (optional: (Foil))
 *   [Quantity] [Card Name] [SET] [Number] (optional: (Foil))
 *
 * Rules:
 *   1. Subtitle is required for cards with subtitles (separated by " - ")
 *   2. Set code must be bracketed in uppercase, e.g. [SOR], [SHD], [TWI]
 *   3. Collector / card number is included to resolve specific printings
 *   4. Diacritics are stripped (Chirrut Îmwe -> Chirrut Imwe) for ASCII catalog match
 *   5. Curly/smart apostrophes/quotes are normalized to straight ASCII
 *   6. Foil indicator "(Foil)" is appended when card is foil
 *   7. No headers, comments, or blank lines (which break TCGplayer's parser)
 *
 * @environment:none — pure functions, safe everywhere
 */

/**
 * Normalizes text for TCGplayer lookup:
 * - Strips diacritics / accent marks (e.g. Î -> I)
 * - Converts curly quotes and apostrophes to standard ASCII straight characters
 * - Normalizes multiple spaces and trims
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeTCGPlayerString(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Remove diacritics
    .replace(/[\u2018\u2019\u201A\u201B`]/g, "'") // Straight single quote / apostrophe
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"') // Straight double quotes
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes card/collector number for TCGplayer lookup.
 * Formats pure numeric values padded to 3 digits (e.g. 8 -> 008, 008 -> 008, 101 -> 101),
 * stripping fraction totals (008/252 -> 008) which break Mass Entry parsing.
 *
 * @param {string|number} number
 * @returns {string}
 */
export function normalizeTCGPlayerNumber(number) {
  if (number === null || number === undefined || number === '') return '';
  const str = String(number).trim();
  if (str.includes('/')) {
    const part = str.split('/')[0].trim();
    if (/^\d+$/.test(part)) return part.padStart(3, '0');
    return part;
  }
  if (/^\d+$/.test(str)) {
    return str.padStart(3, '0');
  }
  return str;
}

/**
 * Formats a card name and optional subtitle for TCGplayer.
 * Joins Name and Subtitle with " - ".
 *
 * @param {string} name - Card name
 * @param {string} [subtitle] - Optional card subtitle
 * @returns {string}
 */
export function formatTCGPlayerCardName(name, subtitle) {
  const cleanName = normalizeTCGPlayerString(name);
  const cleanSubtitle = normalizeTCGPlayerString(subtitle);

  if (!cleanName) return '';
  if (!cleanSubtitle) return cleanName;

  // Prevent duplicating subtitle if cleanName already ends with it
  const subtitleSuffix = ` - ${cleanSubtitle}`.toLowerCase();
  if (cleanName.toLowerCase().endsWith(subtitleSuffix)) {
    return cleanName;
  }

  return `${cleanName} - ${cleanSubtitle}`;
}

/**
 * Formats a single line for TCGplayer import.
 *
 * @param {object} options
 * @param {number} [options.qty=1]
 * @param {string} options.name
 * @param {string} [options.subtitle]
 * @param {string} [options.set]
 * @param {string|number} [options.number]
 * @param {boolean} [options.isFoil=false]
 * @returns {string}
 */
export function formatTCGPlayerLine({
  qty = 1,
  name = '',
  subtitle = '',
  set = '',
  number = '',
  isFoil = false,
} = {}) {
  const cardTitle = formatTCGPlayerCardName(name, subtitle);
  if (!cardTitle) return '';

  const quantity = Math.max(1, parseInt(qty, 10) || 1);
  const cleanSet = normalizeTCGPlayerString(set).toUpperCase();
  const setPart = cleanSet ? ` [${cleanSet}]` : '';
  const cleanNumber = normalizeTCGPlayerNumber(number);
  const numPart = cleanNumber ? ` ${cleanNumber}` : '';
  const foilPart = isFoil ? ' (Foil)' : '';

  return `${quantity} ${cardTitle}${setPart}${numPart}${foilPart}`;
}

/**
 * Internal helper to lookup card by cardId from various database shapes
 * (Array, Map, or Object keyed by cardId).
 */
function resolveCardFromDatabase(cardId, cardDatabase) {
  if (!cardId || !cardDatabase) return null;

  if (cardDatabase instanceof Map) {
    return cardDatabase.get(cardId) || null;
  }

  if (Array.isArray(cardDatabase)) {
    return (
      cardDatabase.find(
        (c) =>
          `${c.Set || c.set}_${c.Number || c.number}` === cardId ||
          c.id === cardId
      ) || null
    );
  }

  if (typeof cardDatabase === 'object') {
    return cardDatabase[cardId] || null;
  }

  return null;
}

/**
 * Exports a full deck to TCGplayer import list format.
 * Includes leader(s), base, main deck, and sideboard.
 * Consolidates duplicate cards between main deck and sideboard so the user buys
 * the exact total required with no duplicate line errors.
 *
 * @param {object} deck - Internal deck object { leaderId, leaderId2, baseId, cards, sideboard }
 * @param {Array|object|Map} cardDatabase - Database to look up card names/subtitles/sets
 * @returns {string} Newline-separated list ready to paste directly into TCGplayer
 */
export function exportDeckToTCGPlayer(deck, cardDatabase = null) {
  if (!deck || typeof deck !== 'object') {
    throw new Error('Invalid deck object');
  }

  const lines = [];

  const getCardDetails = (cardId) => {
    const card = resolveCardFromDatabase(cardId, cardDatabase);
    const parts = cardId && cardId.includes('_') ? cardId.split('_') : [];
    const setFallback = parts[0] || '';
    const numberFallback = parts[1] || '';
    return {
      name: card?.Name || card?.name || cardId,
      subtitle: card?.Subtitle || card?.subtitle || '',
      set: card?.Set || card?.set || setFallback,
      number: card?.Number || card?.number || numberFallback,
    };
  };

  // 1. Leader(s)
  if (deck.leaderId) {
    const leader = getCardDetails(deck.leaderId);
    lines.push(formatTCGPlayerLine({ qty: 1, ...leader }));
  }
  if (deck.leaderId2) {
    const leader2 = getCardDetails(deck.leaderId2);
    lines.push(formatTCGPlayerLine({ qty: 1, ...leader2 }));
  }

  // 2. Base
  if (deck.baseId) {
    const base = getCardDetails(deck.baseId);
    lines.push(formatTCGPlayerLine({ qty: 1, ...base }));
  }

  // 3. Consolidated Deck & Sideboard Cards
  const consolidated = {};
  for (const [cardId, count] of Object.entries(deck.cards || {})) {
    const qty = parseInt(count, 10);
    if (qty > 0) {
      consolidated[cardId] = (consolidated[cardId] || 0) + qty;
    }
  }
  for (const [cardId, count] of Object.entries(deck.sideboard || {})) {
    const qty = parseInt(count, 10);
    if (qty > 0) {
      consolidated[cardId] = (consolidated[cardId] || 0) + qty;
    }
  }

  // Sort alphabetically by card title
  const sortedEntries = Object.entries(consolidated)
    .map(([cardId, qty]) => ({ cardId, qty, ...getCardDetails(cardId) }))
    .sort((a, b) => {
      const titleA = formatTCGPlayerCardName(a.name, a.subtitle).toLowerCase();
      const titleB = formatTCGPlayerCardName(b.name, b.subtitle).toLowerCase();
      return titleA.localeCompare(titleB);
    });

  for (const entry of sortedEntries) {
    lines.push(
      formatTCGPlayerLine({
        qty: entry.qty,
        name: entry.name,
        subtitle: entry.subtitle,
        set: entry.set,
        number: entry.number,
      })
    );
  }

  return lines.filter(Boolean).join('\n');
}

/**
 * Exports ShoppingList gap cards directly to TCGplayer import format.
 *
 * @param {Array} gapCards - Array of gap objects { cardId, cardName, gap, card }
 * @param {object} [options]
 * @param {object} [options.foilRows] - Map of cardId -> boolean (whether foil variant requested)
 * @returns {string} Newline-separated list
 */
export function exportShoppingListToTCGPlayer(gapCards, options = {}) {
  if (!Array.isArray(gapCards) || gapCards.length === 0) return '';

  const foilRows = options.foilRows || {};
  const lines = [];

  for (const item of gapCards) {
    if (!item) continue;
    const card = item.card || {};
    const cardId = item.cardId || (card.Set && card.Number ? `${card.Set}_${card.Number}` : '');
    const qty = item.gap ?? item.needed ?? 1;
    if (qty <= 0) continue;

    const name = card.Name || card.name || item.cardName || cardId;
    const subtitle = card.Subtitle || card.subtitle || '';
    const parts = cardId && cardId.includes('_') ? cardId.split('_') : [];
    const setFallback = parts[0] || '';
    const numberFallback = parts[1] || '';
    const set = card.Set || card.set || setFallback;
    const number = card.Number || card.number || numberFallback;
    const isFoil = Boolean(foilRows[cardId]);

    const line = formatTCGPlayerLine({ qty, name, subtitle, set, number, isFoil });
    if (line) lines.push(line);
  }

  return lines.join('\n');
}

/**
 * Exports saved Wants or Trade list items (listLines) to TCGplayer import format.
 *
 * @param {Array} lines - Array of line objects { qty, name, subtitle, set, finish }
 * @returns {string} Newline-separated list
 */
export function exportListToTCGPlayer(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return '';

  const out = [];
  for (const l of lines) {
    if (!l || !(l.qty > 0)) continue;
    const isFoil = l.finish === 'foil';
    const line = formatTCGPlayerLine({
      qty: l.qty,
      name: l.name,
      subtitle: l.subtitle,
      set: l.set,
      number: l.number,
      isFoil,
    });
    if (line) out.push(line);
  }

  return out.join('\n');
}

/**
 * Safely copies text to the user's clipboard across different environments.
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyTextToClipboard(text) {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to fallback
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const successful = document.execCommand('copy');
      document.body.removeChild(textarea);
      return Boolean(successful);
    } catch {
      return false;
    }
  }

  return false;
}
