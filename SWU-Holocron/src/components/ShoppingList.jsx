import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ShoppingCart, ExternalLink, DollarSign, Loader2, Plus, Minus, Sparkles, ListPlus, Copy, CheckCircle
} from 'lucide-react';
import { PricingService } from '../services/PricingService';
import SaveListDialog from './SaveListDialog';
import { itemsFromDeckGaps } from '../utils/cardLists';
import { getCollectionId } from '../utils/collectionHelpers';
import { exportShoppingListToTCGPlayer, copyTextToClipboard } from '../utils/tcgplayerExport';

/**
 * ShoppingList — Panel component showing cards needed to complete a deck
 *
 * Props:
 * - deck: { cards: {cardId: count}, leaderId, baseId }
 * - collectionData: { 'SOR_008_std': { quantity: N } }
 * - cardDatabase: array of card objects with { Set, Number, Name }
 * - onUpdateQuantity: (card, delta, { isFoil }) => void — optional. Supplying it
 *   puts collection controls in each row, so a card bought at a store is added
 *   here rather than by navigating to the binder (CLAUDE.md, House rules).
 *   Without it the list is read-only.
 * - uid, deckName: optional; with a uid the gaps can be saved as a wants list.
 *
 * @environment:react
 */
export default function ShoppingList({ deck, collectionData, cardDatabase, onUpdateQuantity, uid, deckName }) {
  const [prices, setPrices] = useState({});
  const [loading, setLoading] = useState(false);
  // cardId -> true when that row's controls are pointed at the foil printing.
  const [foilRows, setFoilRows] = useState({});
  const [savingList, setSavingList] = useState(false);
  const [copiedTCGPlayer, setCopiedTCGPlayer] = useState(false);

  // Pricing is optional and needs no configuration: prices arrive with the
  // weekly card sync and are read from Firestore. What varies is whether the
  // sync has prices for *these* cards -- not every set has a TCGplayer group --
  // so the pricing surface appears when there is something to show and stays
  // out of the way when there is not.
  const [pricesLoaded, setPricesLoaded] = useState(false);
  const pricingEnabled = pricesLoaded && Object.keys(prices).length > 0;

  // Compute cards needed to acquire
  const gapCards = useMemo(() => {
    if (!deck || !deck.cards) return [];

    const gaps = [];

    Object.entries(deck.cards).forEach(([cardId, needed]) => {
      // Find card in database
      const card = cardDatabase?.find(c => `${c.Set}_${c.Number}` === cardId);
      if (!card) return;

      // Check collection (both std and foil variants). Deck ids can be
      // unpadded (TS26_1); collection docs are always padded (TS26_001_std).
      const standard = collectionData?.[getCollectionId(card.Set, card.Number, false)]?.quantity || 0;
      const foil = collectionData?.[getCollectionId(card.Set, card.Number, true)]?.quantity || 0;
      const owned = standard + foil;

      const gap = needed - owned;
      if (gap > 0) {
        gaps.push({
          cardId,
          cardName: card.Name,
          needed,
          owned,
          standard,
          foil,
          gap,
          card
        });
      }
    });

    return gaps;
  }, [deck, collectionData, cardDatabase]);

  // Fetch prices for gap cards
  useEffect(() => {
    if (gapCards.length === 0) {
      setLoading(false);
      setPricesLoaded(true);
      return undefined;
    }

    let cancelled = false;

    const fetchPrices = async () => {
      setLoading(true);

      try {
        // Keyed by set and card number, so one Firestore read covers a whole
        // set however many of its cards are in the list.
        const priceMap = await PricingService.getBulkPrices(
          gapCards.map(g => ({
            cardId: g.cardId,
            set: g.card?.Set,
            number: g.card?.Number,
            isFoil: false,
          }))
        );
        if (cancelled) return;
        // Drop the misses so the presence of any key means a real price.
        setPrices(Object.fromEntries(Object.entries(priceMap).filter(([, v]) => v)));
      } catch (error) {
        console.error('ShoppingList: Error fetching prices:', error);
      } finally {
        if (!cancelled) {
          setLoading(false);
          setPricesLoaded(true);
        }
      }
    };

    fetchPrices();
    return () => { cancelled = true; };
  }, [gapCards]);

  // Compute total acquisition cost
  const totalCost = useMemo(() => {
    let total = 0;
    gapCards.forEach(gap => {
      const priceData = prices[gap.cardId];
      if (priceData?.market) {
        total += gap.gap * priceData.market;
      }
    });
    return total;
  }, [gapCards, prices]);

  const toggleFoilRow = useCallback((cardId) => {
    setFoilRows(prev => ({ ...prev, [cardId]: !prev[cardId] }));
  }, []);

  const handleCopyTCGPlayer = useCallback(async () => {
    const text = exportShoppingListToTCGPlayer(gapCards, { foilRows });
    const success = await copyTextToClipboard(text);
    if (success) {
      setCopiedTCGPlayer(true);
      setTimeout(() => setCopiedTCGPlayer(false), 2000);
    }
  }, [gapCards, foilRows]);

  // Empty state: deck complete
  if (gapCards.length === 0 && !loading) {
    return (
      <div className="p-6 bg-gradient-to-b from-green-900/20 to-transparent border border-green-500/30 rounded-lg">
        <div className="flex items-center gap-3 text-green-400">
          <ShoppingCart size={20} />
          <div>
            <p className="font-semibold">You own everything!</p>
            <p className="text-sm text-green-400/70">All cards in this deck are in your collection.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 bg-zinc-900/50 border border-zinc-700 rounded-lg p-4">
      {/* Header */}
      <div className="flex items-center gap-2 pb-3 border-b border-zinc-700">
        <ShoppingCart size={18} className="text-amber-400" />
        <h3 className="font-semibold text-zinc-100">Shopping List</h3>
        <span className="ml-auto text-sm text-zinc-400">{gapCards.length} cards needed</span>
        {gapCards.length > 0 && (
          <button
            type="button"
            onClick={handleCopyTCGPlayer}
            aria-label="Copy for TCGplayer"
            title="Copy list formatted for TCGplayer App Import or Mass Entry"
            className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700/60 hover:bg-emerald-600 border border-emerald-500/40 text-xs font-medium text-emerald-100 transition-colors"
          >
            {copiedTCGPlayer ? <CheckCircle size={13} className="text-emerald-300" /> : <Copy size={13} />}
            {copiedTCGPlayer ? 'Copied!' : 'Copy for TCGplayer'}
          </button>
        )}
        {uid && gapCards.length > 0 && (
          <button type="button" onClick={() => setSavingList(true)}
            className="flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 hover:border-zinc-500">
            <ListPlus size={13} /> Save as wants list
          </button>
        )}
      </div>

      {/* Loading State */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-6 text-zinc-400">
          <Loader2 size={16} className="animate-spin" />
          <span className="text-sm">Fetching prices...</span>
        </div>
      )}

      {/* Card List */}
      {!loading && (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {gapCards.map(gap => {
            const priceData = prices[gap.cardId];
            const subtotal = gap.gap * (priceData?.market || 0);
            const buyingFoil = Boolean(foilRows[gap.cardId]);
            const variantCount = buyingFoil ? gap.foil : gap.standard;

            return (
              <div
                key={gap.cardId}
                data-card-id={gap.cardId}
                className="p-3 bg-zinc-800/50 border border-zinc-700 rounded-md hover:border-zinc-600 transition"
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-zinc-100 truncate">{gap.cardName}</p>
                    <p className="text-xs text-zinc-400">
                      <span className="text-green-400">
                        Own: {gap.standard}
                        {gap.foil > 0 && (
                          <span className="ml-1 text-[10px] text-yellow-400">+{gap.foil}F</span>
                        )}
                      </span>
                      {' '}
                      <span className="text-amber-400">Need: {gap.needed}</span>
                      {' '}
                      <span className="text-yellow-400">Gap: {gap.gap}</span>
                    </p>
                  </div>

                  {/* TCGplayer Link */}
                  <a
                    href={PricingService.getTCGPlayerUrl(gap.cardName, priceData)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 hover:bg-blue-500/20 text-blue-400 hover:text-blue-300 rounded transition"
                    title="Search on TCGplayer"
                  >
                    <ExternalLink size={14} />
                  </a>
                </div>

                {/* Collection controls — bought it, own it, without leaving the list */}
                {onUpdateQuantity && (
                  <div className="flex items-center gap-1.5 mb-2">
                    <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-700 rounded-full px-1 py-0.5">
                      <button
                        type="button"
                        aria-label={`Remove ${gap.cardName}`}
                        disabled={variantCount === 0}
                        onClick={() => onUpdateQuantity(gap.card, -1, { isFoil: buyingFoil })}
                        className="p-1 rounded-full text-zinc-300 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-zinc-300 transition"
                      >
                        <Minus size={13} />
                      </button>
                      <span
                        data-variant-count
                        className={`w-5 text-center text-xs font-bold ${buyingFoil ? 'text-yellow-300' : 'text-zinc-100'}`}
                      >
                        {variantCount}
                      </span>
                      <button
                        type="button"
                        aria-label={`Add ${gap.cardName}`}
                        onClick={() => onUpdateQuantity(gap.card, 1, { isFoil: buyingFoil })}
                        className="p-1 rounded-full text-zinc-300 hover:bg-green-500/20 hover:text-green-300 transition"
                      >
                        <Plus size={13} />
                      </button>
                    </div>

                    <button
                      type="button"
                      aria-label={`Buy foil copies of ${gap.cardName}`}
                      aria-pressed={buyingFoil}
                      title={buyingFoil ? 'Adding foil copies' : 'Adding standard copies'}
                      onClick={() => toggleFoilRow(gap.cardId)}
                      className={`flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold border transition ${
                        buyingFoil
                          ? 'bg-yellow-500 text-black border-yellow-400'
                          : 'bg-zinc-900 text-zinc-400 border-zinc-700 hover:text-zinc-200'
                      }`}
                    >
                      <Sparkles size={11} /> Foil
                    </button>
                  </div>
                )}

                {/* Price Row */}
                {pricingEnabled && (priceData ? (
                  <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <DollarSign size={13} className="text-yellow-400" />
                      <span className="text-yellow-400 font-semibold">
                        {PricingService.formatPrice(priceData.market)}
                      </span>
                      <span className="text-zinc-500 text-xs">
                        × {gap.gap}
                      </span>
                      {/* Say which printing the number is when it is not the one
                          asked for: foils and standards differ enough that an
                          unlabelled substitute would mislead a buyer. */}
                      {priceData.isFallback && (
                        <span className="text-[10px] text-zinc-500 italic">
                          {priceData.printing === 'foil' ? 'foil price' : 'standard price'}
                        </span>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="text-yellow-300 font-semibold">
                        {PricingService.formatPrice(subtotal)}
                      </p>
                      {priceData.low !== null && priceData.high !== null && (
                        <p className="text-xs text-zinc-400">
                          {PricingService.formatPrice(priceData.low)}
                          {' '}–{' '}
                          {PricingService.formatPrice(priceData.high)}
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-zinc-500 italic">Price not available</div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {/* Total Cost Footer */}
      {pricingEnabled && !loading && gapCards.length > 0 && (
        <div className="pt-3 border-t border-zinc-700 flex items-center justify-between">
          <span className="text-sm font-medium text-zinc-300">Total Acquisition Cost</span>
          <div className="text-right">
            <p className="text-lg font-bold text-yellow-300">
              {PricingService.formatPrice(totalCost)}
            </p>
            {totalCost > 0 && (
              <p className="text-xs text-zinc-400">
                for {gapCards.reduce((sum, g) => sum + g.gap, 0)} cards
              </p>
            )}
          </div>
        </div>
      )}

      {savingList && (
        <SaveListDialog uid={uid} kind="wants" items={itemsFromDeckGaps(gapCards)}
          source={{ type: 'deck', label: deckName || 'Deck' }} defaultName={`Wants: ${deckName || 'Deck'}`}
          onClose={() => setSavingList(false)} />
      )}
    </div>
  );
}
