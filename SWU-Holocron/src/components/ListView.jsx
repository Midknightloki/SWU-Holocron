import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle, Download, FileText, Link2, Minus, Plus, Share2, ShoppingCart, Trash2, X } from 'lucide-react';
import CardPickerModal from './CardPickerModal';
import CopyTextButton from './CopyTextButton';
import { ListService } from '../services/ListService';
import { loadListPrices } from '../services/listLoader';
import { downloadText } from '../utils/downloadText';
import {
  FINISH_LABEL, cardItem, changeFinish, itemKey, listLines, listSummary, mergeItems, toListCsv, toListTCGPlayer, toListText, toPublicList,
} from '../utils/cardLists';
import { copyTextToClipboard } from '../utils/tcgplayerExport';

const money = (v) => `$${v.toFixed(2)}`;
const btn = 'flex items-center gap-1 px-3 py-2 rounded-lg bg-gray-800 text-sm';
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'list';

/** One saved list: edit it in place and share it. Every edit saves at once. */
export default function ListView({ uid, list, collectionData, onBack, onDeleted, service = ListService, loadPrices = loadListPrices, saveDelay = 800 }) {
  const [items, setItems] = useState(list.items ?? {});
  const [name, setName] = useState(list.name);
  const [savedName, setSavedName] = useState(list.name);
  const [showPrices, setShowPrices] = useState(list.showPrices !== false);
  const [prices, setPrices] = useState(null);
  // When the prices were loaded: the public copy's "prices as of".
  const [pricesAt, setPricesAt] = useState(null);
  const [priceError, setPriceError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [publicCode, setPublicCode] = useState(list.publicCode ?? null);
  const [syncError, setSyncError] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copiedTCGPlayer, setCopiedTCGPlayer] = useState(false);
  const wants = list.kind === 'wants';

  // Re-price only when the set of cards changes, not on every quantity tap.
  const priceKey = Object.keys(items).sort().join('|');
  useEffect(() => {
    let cancelled = false;
    loadPrices(items).then((res) => {
      if (cancelled) return;
      setPrices(res.prices ?? {});
      setPricesAt(Date.now());
      setPriceError(Boolean(res.error));
    });
    return () => { cancelled = true; };
  }, [priceKey]); // eslint-disable-line react-hooks/exhaustive-deps -- keyed on the card set

  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);

  const lines = useMemo(() => listLines(items, prices ?? {}), [items, prices]);
  const summary = useMemo(() => listSummary(lines), [lines]);
  const listText = useMemo(() => toListText({ kind: list.kind, name: savedName }, lines, { showPrices }), [list.kind, savedName, lines, showPrices]);

  const publicBody = () => toPublicList({ kind: list.kind, name: savedName }, lines, { showPrices, now: pricesAt ?? Date.now() });

  // Edits are saved together after a short pause: a burst of + taps is one
  // write to the list and one to its public copy.
  const pending = useRef({ patch: null, publicDirty: false, timer: null, justShared: false });
  const latest = useRef({});
  latest.current = { publicCode, publicBody };

  const flush = useCallback(async () => {
    const p = pending.current;
    clearTimeout(p.timer);
    p.timer = null;
    const patch = p.patch;
    const publish = p.publicDirty;
    p.patch = null;
    p.publicDirty = false;
    if (patch) {
      const res = await service.updateList(uid, list.id, patch);
      setSaveError(Boolean(res?.error));
    }
    const { publicCode: code, publicBody: body } = latest.current;
    if (publish && code) {
      const res = await service.updatePublic(uid, code, body());
      // Stopped on another device: show it as not shared.
      if (res?.error === 'not-shared') { setPublicCode(null); setSyncError(false); return; }
      setSyncError(Boolean(res?.error));
    }
  }, [service, uid, list.id]);

  const schedule = useCallback(() => {
    const p = pending.current;
    clearTimeout(p.timer);
    p.timer = setTimeout(flush, saveDelay);
  }, [flush, saveDelay]);

  const save = (patch) => {
    pending.current.patch = { ...(pending.current.patch ?? {}), ...patch };
    schedule();
  };
  const saveItems = (next) => { setItems(next); save({ items: next }); };

  // While shared, keep the public copy current: once prices load (which also
  // refreshes "prices as of") and after every change -- but not straight
  // after sharing, whose write already carried this content, and not after a
  // failed price load, which would publish every price missing.
  useEffect(() => {
    if (!publicCode || prices === null || priceError) return;
    if (pending.current.justShared) { pending.current.justShared = false; return; }
    pending.current.publicDirty = true;
    schedule();
  }, [publicCode, lines, savedName, showPrices]); // eslint-disable-line react-hooks/exhaustive-deps -- publish on content change

  // Leaving (unmount, page close) sends whatever is still waiting.
  useEffect(() => {
    // Phones rarely fire beforeunload: switching apps (hidden) and pagehide
    // are the last reliable moments to save.
    const onUnload = () => { flush(); };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
      document.removeEventListener('visibilitychange', onHidden);
      flush();
    };
  }, [flush]);

  const setQty = (key, qty) => saveItems({ ...items, [key]: { ...items[key], qty } });
  const remove = (key) => { const next = { ...items }; delete next[key]; saveItems(next); };
  const setFinish = (key, finish) => saveItems(changeFinish(items, key, finish));
  const setNote = (key, note) => {
    const trimmed = note.trim();
    if ((items[key].note ?? '') === trimmed) return;
    const next = { ...items[key] };
    if (trimmed) next.note = trimmed; else delete next.note;
    saveItems({ ...items, [key]: next });
  };
  const addCard = (card) => {
    setPicking(false);
    saveItems(mergeItems(items, { [itemKey(card.Set, card.Number, 'any')]: cardItem(card, 'any', 1) }));
  };
  const rename = () => {
    const trimmed = name.trim();
    if (!trimmed) { setName(savedName); return; }
    if (trimmed === savedName) return;
    setSavedName(trimmed);
    save({ name: trimmed });
  };
  const togglePrices = () => { const next = !showPrices; setShowPrices(next); save({ showPrices: next }); };

  const current = { kind: list.kind, name: savedName };
  const exportCsv = () => {
    const date = new Date().toISOString().slice(0, 10);
    downloadText(toListCsv(current, lines, { showPrices }), `${slug(savedName)}-${date}.csv`);
  };
  const copyTCGPlayer = async () => {
    const text = toListTCGPlayer(lines);
    const success = await copyTextToClipboard(text);
    if (success) {
      setCopiedTCGPlayer(true);
      setTimeout(() => setCopiedTCGPlayer(false), 2000);
    }
  };
  const del = async () => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    // Never save into a list that is being deleted.
    clearTimeout(pending.current.timer);
    pending.current.patch = null;
    pending.current.publicDirty = false;
    const res = publicCode ? await service.deleteList(uid, list.id, publicCode) : await service.deleteList(uid, list.id);
    if (res?.error) { setSaveError(true); setConfirmDelete(false); return; }
    onDeleted();
  };

  const link = publicCode ? `${window.location.origin}/list/${publicCode}` : '';
  const share = async () => {
    setSharing(true);
    setShareError(false);
    const res = await service.shareList(uid, list.id, publicBody());
    setSharing(false);
    if (res?.code) {
      // The share write already carried this content: no republish for it.
      // Shared before prices loaded: let them republish it once they arrive.
      pending.current.justShared = prices !== null && !priceError;
      setPublicCode(res.code);
    } else setShareError(true);
  };
  const stopSharing = async () => {
    if (!confirmStop) { setConfirmStop(true); return; }
    setConfirmStop(false);
    const res = await service.unshareList(uid, list.id, publicCode);
    if (res?.error) { setShareError(true); return; }
    pending.current.publicDirty = false;
    setPublicCode(null);
    setSyncError(false);
    setLinkCopied(false);
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
    } catch {
      // The link is in a selectable field right above.
    }
  };

  return (
    <section aria-label={savedName} className="space-y-4">
      <div className="flex items-center gap-2 print:hidden">
        <button type="button" onClick={() => { flush(); onBack(); }} className={btn}><ArrowLeft className="w-4 h-4" /> Back</button>
      </div>
      <input
        aria-label="List name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={rename}
        className="w-full bg-transparent text-xl font-bold border-b border-gray-800 focus:border-yellow-500 outline-none py-1 print:border-0"
      />
      {list.source?.label && <p className="text-xs text-gray-500">From {list.source.label}</p>}

      {saveError && <p role="alert" className="text-sm text-red-400">Couldn&apos;t save — check your connection.</p>}
      {showPrices && priceError && <p className="text-sm text-yellow-300">Prices are unavailable right now.</p>}

      <div className="flex flex-wrap gap-2 print:hidden">
        <button type="button" aria-pressed={showPrices} onClick={togglePrices}
          className={`px-3 py-2 rounded-lg text-sm border ${showPrices ? 'bg-gray-800 border-gray-600 text-gray-100' : 'bg-gray-900 border-gray-700 text-gray-500'}`}>
          Show prices
        </button>
        {wants && <button type="button" onClick={() => setPicking(true)} className={btn}><Plus className="w-4 h-4" /> Add card</button>}
        <CopyTextButton text={listText} count={summary.cards} fallbackLabel="List text" disabled={lines.length === 0} />
        <button type="button" onClick={copyTCGPlayer} disabled={lines.length === 0} className={`${btn} disabled:opacity-40`}>
          {copiedTCGPlayer ? <CheckCircle className="w-4 h-4 text-green-400" /> : <ShoppingCart className="w-4 h-4" />}
          {copiedTCGPlayer ? 'Copied for TCGplayer!' : 'Copy for TCGplayer'}
        </button>
        <button type="button" onClick={exportCsv} disabled={lines.length === 0} className={`${btn} disabled:opacity-40`}><Download className="w-4 h-4" /> Download CSV</button>
        <button type="button" onClick={() => setPrinting(true)} disabled={lines.length === 0} className={`${btn} disabled:opacity-40`}><FileText className="w-4 h-4" /> Save as PDF</button>
      </div>

      <div className="rounded-lg border border-gray-800 p-3 space-y-2 print:hidden">
        {publicCode ? (
          <>
            <p className="text-sm text-gray-300">Shared — anyone with the link can see this list. It updates as you edit.</p>
            <input readOnly aria-label="Share link" value={link} onFocus={(e) => e.target.select()}
              className="w-full bg-gray-900 border border-gray-700 rounded-lg px-2 py-1.5 text-sm font-mono" />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={copyLink} className={btn}><Link2 className="w-4 h-4" /> Copy link</button>
              <button type="button" onClick={stopSharing} className={`${btn} text-red-300`}>
                {confirmStop ? 'Tap again to stop sharing' : 'Stop sharing'}
              </button>
            </div>
            {linkCopied && <p role="status" className="text-xs text-green-400">Link copied</p>}
            {syncError && <p role="status" className="text-xs text-yellow-300">Shared link not updated yet — check your connection.</p>}
          </>
        ) : (
          <button type="button" onClick={share} disabled={sharing} className={`${btn} disabled:opacity-40`}>
            <Share2 className="w-4 h-4" /> Share link
          </button>
        )}
        {shareError && <p role="alert" className="text-sm text-red-400">Couldn&apos;t update sharing — check your connection.</p>}
      </div>

      <div className="flex gap-4 text-sm">
        <span>Cards <strong data-testid="list-cards">{summary.cards}</strong></span>
        {showPrices && summary.priced > 0 && <span>Value <strong data-testid="list-value">{money(summary.value)}</strong></span>}
      </div>

      {lines.length === 0 ? (
        <p className="text-sm text-gray-500">{wants ? 'No cards yet — use Add card.' : 'No cards in this list.'}</p>
      ) : (
        <ul className="divide-y divide-gray-800">
          {lines.map((l) => (
            <li key={l.key} data-testid="list-row" className="py-2 space-y-1">
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">
                  <span className="block font-medium truncate">{l.name}{l.subtitle ? `, ${l.subtitle}` : ''}</span>
                  <span className="block text-xs text-gray-500">{l.set} {l.number}{wants ? '' : ` · ${FINISH_LABEL[l.finish]}`}
                    {/* The finish picker is hidden in print: say it in the PDF. */}
                    {wants && <span data-testid="print-finish" className="hidden print:inline"> · {FINISH_LABEL[l.finish]}</span>}
                  </span>
                </span>
                {showPrices && l.unitPrice !== null && (
                  <span className="text-xs text-gray-400 text-right">{money(l.unitPrice)}{l.priceIsFallback ? ' ↺' : ''}</span>
                )}
                <div className="flex items-center gap-1 print:hidden">
                  <button type="button" aria-label={`Fewer ${l.name}`} disabled={l.qty <= 1} onClick={() => setQty(l.key, l.qty - 1)}
                    className="p-1 rounded-full bg-gray-800 disabled:opacity-30"><Minus className="w-3 h-3" /></button>
                  <span className="w-6 text-center font-bold">{l.qty}</span>
                  <button type="button" aria-label={`More ${l.name}`} onClick={() => setQty(l.key, l.qty + 1)}
                    className="p-1 rounded-full bg-gray-800"><Plus className="w-3 h-3" /></button>
                  <button type="button" aria-label={`Remove ${l.name}`} onClick={() => remove(l.key)}
                    className="p-1 rounded-full text-gray-400 hover:text-red-400"><X className="w-4 h-4" /></button>
                </div>
                <span className="hidden print:inline">×{l.qty}</span>
              </div>
              <div className="flex gap-2 print:hidden">
                {wants && (
                  <select aria-label={`Finish for ${l.name}`} value={l.finish} onChange={(e) => setFinish(l.key, e.target.value)}
                    className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs">
                    {['any', 'standard', 'foil'].map((f) => <option key={f} value={f}>{FINISH_LABEL[f]}</option>)}
                  </select>
                )}
                <input aria-label={`Note for ${l.name}`} defaultValue={l.note ?? ''} placeholder="Note"
                  onBlur={(e) => setNote(l.key, e.target.value)}
                  className="flex-1 bg-gray-900 border border-gray-800 rounded px-2 py-1 text-xs" />
              </div>
              {l.note && <p className="hidden print:block text-xs">{l.note}</p>}
            </li>
          ))}
        </ul>
      )}

      <div className="pt-4 print:hidden">
        <button type="button" onClick={del} className={`${btn} text-red-300`}>
          <Trash2 className="w-4 h-4" /> {confirmDelete ? 'Tap again to delete' : 'Delete list'}
        </button>
      </div>

      {picking && <CardPickerModal collectionData={collectionData} onSelect={addCard} onClose={() => setPicking(false)} />}
    </section>
  );
}
