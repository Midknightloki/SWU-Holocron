import { CardService } from './CardService';
import { CardCache } from './cardCache';

/**
 * Cards for one set: the IndexedDB cache first (invalidated automatically when
 * `minSavedAt` — typically `cardDatabase/metadata.lastFullSync` — is newer than
 * the cached snapshot), otherwise CardService's Firestore -> live API fallback,
 * then cached.
 *
 * A cache failure never fails the load. The old localStorage cache threw
 * QuotaExceededError on write once full, and that turned a successful fetch
 * into App's "Network offline" collection-only fallback.
 *
 * @returns {Promise<{ cards: object[], source: string }>} rejects only if the fetch fails
 */
export async function loadSet(
  setCode,
  { force = false, minSavedAt = 0, cache = CardCache, fetchSet = CardService.fetchSetData } = {}
) {
  if (!force) {
    let cached = null;
    try {
      cached =
        minSavedAt > 0
          ? await cache.get(setCode, undefined, { minSavedAt })
          : await cache.get(setCode);
    } catch {
      cached = null;
    }
    if (cached) {
      CardService.registerCardArt?.(cached);
      return { cards: cached, source: 'cache' };
    }
  }

  const { data, source } = await fetchSet(setCode);
  const cards = [...data].sort((a, b) =>
    String(a.Number).localeCompare(String(b.Number), undefined, { numeric: true })
  );
  CardService.registerCardArt?.(cards);

  // Cache in the background: the cards are ready now, and a slow or hung
  // IndexedDB write must never hold them back.
  try {
    Promise.resolve(cache.set(setCode, cards)).catch(() => {});
  } catch {
    // Not cached this time; it is fetched again next load.
  }
  return { cards, source };
}
