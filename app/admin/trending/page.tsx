'use client';

// app/admin/trending/page.tsx — CJ Trending Radar — English-only admin
// ═══════════════════════════════════════════════════════════════════════════════
// Dedicated trending-products section (owner request 2026-12-14): the official CJ
// feed (listV2 productFlag — Trending / New / Video) with ONE-CLICK import into
// the live catalog through the exact same /api/admin/import-cj contract as the
// Import Products section (commit · auto placement · quality gates · idempotent
// skip by cj_product_id · edge purge · system event).
//
//   · Feed tabs: Trending (0) / New arrivals (1) / Video products (2)
//   · Filters: CJ leaf category, verified stock, min stock, price range, sort
//   · One click: per-card Import · Import selected · Import whole page
//   · Paste box: product links copied from CJ Ad Trends / Sales Trends pages
//     (those pages are captcha-gated for servers — paste is the reliable path)
//   · Duplicates are skipped server-side — double import is harmless
//
// React-hooks v6 discipline: fetchFeed holds NO synchronous setState — it is safe
// to call from effects; every event handler sets its own loading state explicitly.
// ═══════════════════════════════════════════════════════════════════════════════

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import adminApi from '../../utils/adminApi';
import AdminShell from '../_shell/AdminShell';
import { uiConfirm } from '../../../lib/ui-dialog';

// ─── types ──────────────────────────────────────────────────────────────────────

interface CjLeaf {
  id: number;
  name: string;
  slug: string;
  cjCategoryId: string;
  parentName: string | null;
  gpName: string | null;
}

interface TrendingItem {
  pid: string;
  title: string;
  image: string;
  cost: number;
  estPrice: number;
  listedNum: number;
  deliveryCycle: string;
  isVideo: boolean;
  inventory: number;
  supplierName: string;
  verified: boolean;
  categoryId: string;
  /** Site product id when this pid is already imported (null = new). */
  importedId: number | null;
}

interface CategoryNode {
  id: number;
  name: string;
  slug: string;
  children?: CategoryNode[];
}

interface SiteCategory {
  slug: string;
  path: string;
}

interface ItemResult {
  pid: string;
  status: 'preview' | 'imported' | 'skipped' | 'failed' | 'gated';
  id?: number;
  title?: string;
  price?: number;
  image?: string;
  error?: string;
  reason?: string;
}

interface RunSummary {
  parsed: number;
  imported: number;
  skipped: number;
  gated: number;
  failed: number;
  purged: number | null;
}

interface FeedResponse {
  items?: TrendingItem[];
  total?: number;
  page?: number;
  size?: number;
  hasMore?: boolean;
}

type GatePreset = 'none' | 'standard' | 'premium';

const BATCH = 8; // CJ detail calls are paced server-side — 8 × ~2 calls ≈ 17s, under the 60s timeout

const GATE_INFO: Record<GatePreset, string> = {
  none: 'No filters — you decide from the cards.',
  standard: 'Cost ≥ $1 · 2+ images · 100+ chars description · slow-movers rejected.',
  premium: 'Standard + supplier scores ≥ 4.0 · disputes ≤ 2% · 3+ images · 300+ chars · must have reviews.',
};

const GATE_REASON_LABEL: Record<string, string> = {
  no_reviews: 'No reviews',
  cost_below_floor: 'Cost below floor',
  unsold_product: 'Slow mover (unsold)',
  description_thin: 'Description too thin',
  too_few_images: 'Too few images',
  supplier_dispute_high: 'Supplier dispute rate high',
  supplier_logistic_low: 'Logistic score low',
  supplier_service_low: 'Service score low',
  excluded_major_market: 'Excludes major markets',
};

const FEED_TABS: { flag: 0 | 1 | 2; label: string; hint: string }[] = [
  { flag: 0, label: 'Trending', hint: 'CJ trending products — hot right now across the marketplace' },
  { flag: 1, label: 'New arrivals', hint: 'Just added to CJ — fresh finds before the crowd' },
  { flag: 2, label: 'Video products', hint: 'Products with ready-made promo videos' },
];

const SORT_OPTIONS = [
  { value: '1', label: 'Most listed (default trending order)' },
  { value: '0', label: 'Best match' },
  { value: '2', label: 'Highest sell price' },
  { value: '3', label: 'Newest first' },
  { value: '4', label: 'Most inventory' },
];

function splitLines(raw: string): string[] {
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function flattenTree(nodes: CategoryNode[], parentPath: string, out: SiteCategory[]) {
  for (const n of nodes) {
    const path = parentPath ? `${parentPath} / ${n.name}` : n.name;
    out.push({ slug: n.slug, path });
    if (n.children?.length) flattenTree(n.children, path, out);
  }
}

// ─── page ───────────────────────────────────────────────────────────────────────

function TrendingContent() {
  // feed
  const [flag, setFlag] = useState<0 | 1 | 2>(0);
  const [items, setItems] = useState<TrendingItem[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);

  // discrete filters — committed instantly (each change = one deliberate fetch)
  const [leaves, setLeaves] = useState<CjLeaf[]>([]);
  const [leafCjId, setLeafCjId] = useState(''); // '' = all CJ categories
  const [verified, setVerified] = useState(false);
  const [orderBy, setOrderBy] = useState('1');

  // numeric filters — typed locally, applied on Enter / Apply (no per-keystroke CJ calls)
  const [minStockInput, setMinStockInput] = useState('');
  const [minPriceInput, setMinPriceInput] = useState('');
  const [maxPriceInput, setMaxPriceInput] = useState('');
  const [applied, setApplied] = useState({ minStock: '', minPrice: '', maxPrice: '' });

  // import settings
  const [gates, setGates] = useState<GatePreset>('standard');
  const [catMode, setCatMode] = useState<'auto' | 'manual'>('auto');
  const [siteCats, setSiteCats] = useState<SiteCategory[]>([]);
  const [manualSlug, setManualSlug] = useState('');

  // selection + run
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<ItemResult[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [pasteRaw, setPasteRaw] = useState('');
  const runIdRef = useRef(0);

  // ── category sources ──
  useEffect(() => {
    let alive = true;
    adminApi.get('/admin/import-cj', { params: { list: 'cjcats' } })
      .then((res) => {
        if (!alive) return;
        const cats: CjLeaf[] = Array.isArray(res.data?.categories) ? res.data.categories : [];
        setLeaves(cats);
      })
      .catch(() => undefined);
    adminApi.get('/categories')
      .then((res) => {
        if (!alive) return;
        const data = Array.isArray(res.data) ? res.data : [];
        const out: SiteCategory[] = [];
        flattenTree(data, '', out);
        setSiteCats(out);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // ── feed state appliers — pure setState bundles, safe in any callback ──
  const applyFeed = useCallback((d: FeedResponse, p: number) => {
    setFeedError(null);
    setItems(Array.isArray(d.items) ? d.items : []);
    setTotal(Number(d.total) || 0);
    setHasMore(Boolean(d.hasMore));
    setPage(Number(d.page) || p);
    setChecked(new Set());
    setLoading(false);
  }, []);

  const failFeed = useCallback((e: unknown) => {
    const err = e as { response?: { data?: { error?: string } }; message?: string };
    setFeedError(err?.response?.data?.error || err?.message || 'Feed failed to load');
    setItems([]);
    setLoading(false);
  }, []);

  // shared query params for the feed (pure — no setState)
  const feedParams = useCallback((p: number, f: 0 | 1 | 2) => ({
    flag: f,
    page: p,
    size: 20,
    orderBy,
    ...(leafCjId ? { cats: leafCjId } : {}),
    ...(verified ? { verified: '1' } : {}),
    ...(applied.minStock ? { minStock: applied.minStock } : {}),
    ...(applied.minPrice ? { minPrice: applied.minPrice } : {}),
    ...(applied.maxPrice ? { maxPrice: applied.maxPrice } : {}),
  }), [leafCjId, verified, orderBy, applied]);

  // initial load + silent refetch whenever the feed identity changes —
  // every setState lives inside a promise callback (react-hooks/set-state-in-effect)
  useEffect(() => {
    let alive = true;
    adminApi.get('/admin/trending', { params: feedParams(1, flag) })
      .then((res) => {
        if (!alive) return;
        applyFeed((res.data || {}) as FeedResponse, 1);
      })
      .catch((e) => {
        if (!alive) return;
        failFeed(e);
      });
    return () => { alive = false; };
  }, [feedParams, flag, applyFeed, failFeed]);

  // event-driven fetch (refresh, pagination, post-import refresh)
  const fetchFeed = useCallback(async (p: number, f: 0 | 1 | 2) => {
    try {
      const res = await adminApi.get('/admin/trending', { params: feedParams(p, f) });
      applyFeed((res.data || {}) as FeedResponse, p);
    } catch (e) {
      failFeed(e);
    }
  }, [feedParams, applyFeed, failFeed]);

  const refetchPage = useCallback((p: number) => {
    setLoading(true);
    void fetchFeed(p, flag);
  }, [fetchFeed, flag]);

  const refreshCurrent = useCallback(() => { refetchPage(page); }, [refetchPage, page]);

  // ── import runner (same contract as Import Products) ──
  const runImport = useCallback(async (runLines: string[]) => {
    if (!runLines.length) return;
    setRunning(true);
    setResults([]);
    setSummary(null);
    setProgress({ done: 0, total: runLines.length });
    const myRun = ++runIdRef.current;
    const all: ItemResult[] = [];
    let purged: number | null = null;
    for (let i = 0; i < runLines.length; i += BATCH) {
      if (runIdRef.current !== myRun) return; // a newer run took over
      const batch = runLines.slice(i, i + BATCH);
      try {
        const res = await adminApi.post('/admin/import-cj', {
          mode: 'commit',
          lines: batch,
          category: catMode === 'auto' ? 'auto' : manualSlug,
          gates,
        });
        const d = res.data || {};
        for (const r of d.results || []) all.push(r);
        if (typeof d.purged === 'number') purged = (purged ?? 0) + d.purged;
      } catch (e) {
        const err = e as { response?: { data?: { error?: string } }; message?: string };
        const msg = err?.response?.data?.error || err?.message || 'Request failed';
        for (const l of batch) all.push({ pid: l, status: 'failed', error: msg });
      }
      setProgress({ done: Math.min(i + BATCH, runLines.length), total: runLines.length });
      setResults([...all]);
    }
    setSummary({
      parsed: runLines.length,
      imported: all.filter((x) => x.status === 'imported').length,
      skipped: all.filter((x) => x.status === 'skipped').length,
      gated: all.filter((x) => x.status === 'gated').length,
      failed: all.filter((x) => x.status === 'failed').length,
      purged,
    });
    setRunning(false);
    setChecked(new Set());
    refetchPage(page); // refresh imported badges
  }, [catMode, manualSlug, gates, refetchPage, page]);

  const importChecked = useCallback(() => {
    const lines = items.filter((it) => checked.has(it.pid) && it.importedId === null).map((it) => it.pid);
    void runImport(lines);
  }, [items, checked, runImport]);

  const importWholePage = useCallback(async () => {
    const lines = items.map((it) => it.pid);
    const ok = await uiConfirm(`Import all ${lines.length} products on this page into the catalog? Duplicates are skipped automatically.`);
    if (!ok) return;
    void runImport(lines);
  }, [items, runImport]);

  const importPasted = useCallback(() => {
    const lines = splitLines(pasteRaw);
    if (!lines.length) return;
    void runImport(lines);
  }, [pasteRaw, runImport]);

  const toggleCheck = (pid: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const applyNumericFilters = useCallback(() => {
    setLoading(true);
    setApplied({
      minStock: minStockInput,
      minPrice: minPriceInput,
      maxPrice: maxPriceInput,
    });
  }, [minStockInput, minPriceInput, maxPriceInput]);

  const newOnPage = items.filter((it) => it.importedId === null).length;
  const leafGroups = useMemo(() => {
    const groups = new Map<string, CjLeaf[]>();
    for (const l of leaves) {
      const key = l.gpName || 'Other';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(l);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [leaves]);
  const pasteCount = useMemo(() => splitLines(pasteRaw).length, [pasteRaw]);

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="bg-white rounded-2xl p-5 border border-temu-gray-border-light">
        <h2 className="text-base font-black text-temu-black">CJ Trending Radar</h2>
        <p className="text-xs text-gray-500 mt-1">
          Official CJ feed of trending, new and video products — review a card, click Import, and the product
          lands in your catalog fully built (images, variants, auto category, pricing). Duplicates are skipped automatically.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-bold">
          <span className="text-gray-400 uppercase tracking-wider">Intelligence pages (copy links to paste below):</span>
          <a href="https://www.cjdropshipping.com/intelligence/ad-trends" target="_blank" rel="noreferrer"
            className="px-2.5 py-1 rounded-full border border-temu-gray-border-light text-temu-black hover:border-[#5F8271] transition">
            Ad Trends ↗
          </a>
          <a href="https://www.cjdropshipping.com/intelligence/sales-trends" target="_blank" rel="noreferrer"
            className="px-2.5 py-1 rounded-full border border-temu-gray-border-light text-temu-black hover:border-[#5F8271] transition">
            Sales Trends ↗
          </a>
        </div>
      </div>

      {/* import settings */}
      <div className="bg-white rounded-2xl p-5 border border-temu-gray-border-light grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="block text-[11px] font-black uppercase tracking-wider text-gray-400 mb-1.5">Quality gates</label>
          <select value={gates} onChange={(e) => setGates(e.target.value as GatePreset)}
            className="w-full text-sm rounded-xl border border-temu-gray-border-light px-3 py-2 bg-white cursor-pointer">
            <option value="standard">Standard (recommended)</option>
            <option value="premium">Premium</option>
            <option value="none">None</option>
          </select>
          <p className="text-[10px] text-gray-400 mt-1">{GATE_INFO[gates]}</p>
        </div>
        <div>
          <label className="block text-[11px] font-black uppercase tracking-wider text-gray-400 mb-1.5">Category placement</label>
          <select value={catMode} onChange={(e) => setCatMode(e.target.value as 'auto' | 'manual')}
            className="w-full text-sm rounded-xl border border-temu-gray-border-light px-3 py-2 bg-white cursor-pointer">
            <option value="auto">Auto — CJ map → title match (recommended)</option>
            <option value="manual">Manual — pick a store category</option>
          </select>
          {catMode === 'manual' && (
            <select value={manualSlug} onChange={(e) => setManualSlug(e.target.value)}
              className="w-full text-sm rounded-xl border border-temu-gray-border-light px-3 py-2 bg-white cursor-pointer mt-2">
              <option value="">Choose category…</option>
              {siteCats.map((c) => (
                <option key={c.slug} value={c.slug}>{c.path}</option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-end">
          <p className="text-[11px] text-gray-400 leading-relaxed">
            Imports run in batches of {BATCH} with live progress. Every import is logged, the edge cache is purged
            immediately, and repeat imports of the same product are skipped — not duplicated.
          </p>
        </div>
      </div>

      {/* feed controls */}
      <div className="bg-white rounded-2xl p-4 border border-temu-gray-border-light space-y-3">
        <div className="flex gap-2 flex-wrap">
          {FEED_TABS.map((t) => (
            <button key={t.flag}
              onClick={() => { setLoading(true); setFlag(t.flag); }}
              title={t.hint}
              className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                flag === t.flag
                  ? 'bg-[#5F8271] text-white shadow-md'
                  : 'bg-white border border-temu-gray-border-light text-gray-500 hover:text-temu-black'
              }`}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
          <select value={leafCjId}
            onChange={(e) => { setLoading(true); setLeafCjId(e.target.value); }}
            className="text-xs rounded-xl border border-temu-gray-border-light px-2 py-2 bg-white cursor-pointer md:col-span-2">
            <option value="">All CJ categories</option>
            {leafGroups.map(([g, ls]) => (
              <optgroup key={g} label={g}>
                {ls.map((l) => (
                  <option key={l.cjCategoryId} value={l.cjCategoryId}>
                    {[l.parentName, l.name].filter(Boolean).join(' / ')}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select value={orderBy}
            onChange={(e) => { setLoading(true); setOrderBy(e.target.value); }}
            className="text-xs rounded-xl border border-temu-gray-border-light px-2 py-2 bg-white cursor-pointer">
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <input value={minStockInput}
            onChange={(e) => setMinStockInput(e.target.value.replace(/[^0-9]/g, ''))}
            onKeyDown={(e) => { if (e.key === 'Enter') applyNumericFilters(); }}
            placeholder="Min stock" inputMode="numeric"
            className="text-xs rounded-xl border border-temu-gray-border-light px-3 py-2" />
          <input value={minPriceInput}
            onChange={(e) => setMinPriceInput(e.target.value.replace(/[^0-9.]/g, ''))}
            onKeyDown={(e) => { if (e.key === 'Enter') applyNumericFilters(); }}
            placeholder="Min price $" inputMode="decimal"
            className="text-xs rounded-xl border border-temu-gray-border-light px-3 py-2" />
          <input value={maxPriceInput}
            onChange={(e) => setMaxPriceInput(e.target.value.replace(/[^0-9.]/g, ''))}
            onKeyDown={(e) => { if (e.key === 'Enter') applyNumericFilters(); }}
            placeholder="Max price $" inputMode="decimal"
            className="text-xs rounded-xl border border-temu-gray-border-light px-3 py-2" />
        </div>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <label className="flex items-center gap-2 text-xs font-bold text-gray-600 cursor-pointer">
            <input type="checkbox" checked={verified}
              onChange={(e) => { setLoading(true); setVerified(e.target.checked); }}
              className="w-4 h-4 accent-[#5F8271]" />
            Verified warehouse stock only
          </label>
          <div className="flex items-center gap-2">
            <button onClick={applyNumericFilters}
              className="px-3 py-1.5 rounded-xl text-xs font-black bg-[#26332C] text-white transition cursor-pointer active:scale-95">
              Apply filters
            </button>
            <button onClick={refreshCurrent} disabled={loading || running}
              className="px-3 py-1.5 rounded-xl text-xs font-black bg-white border border-temu-gray-border-light text-gray-600 hover:text-temu-black transition cursor-pointer disabled:opacity-50">
              ↻ Refresh
            </button>
            {total > 0 && (
              <span className="text-[11px] text-gray-400 font-bold">
                {total.toLocaleString()} products · page {page}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* action bar */}
      <div className="sticky top-14 z-20 bg-temu-offwhite/90 backdrop-blur-md rounded-2xl border border-temu-gray-border-light px-4 py-3 flex flex-wrap items-center gap-3">
        <span className="text-xs font-black text-temu-black">
          {checked.size > 0 ? `${checked.size} selected` : `${newOnPage} new on this page`}
        </span>
        <button onClick={importChecked} disabled={running || checked.size === 0}
          className="px-4 py-2 rounded-xl text-xs font-black bg-[#5F8271] text-white shadow-md transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed">
          Import selected
        </button>
        <button onClick={() => { void importWholePage(); }} disabled={running || items.length === 0}
          className="px-4 py-2 rounded-xl text-xs font-black bg-white border border-[#5F8271] text-[#5F8271] transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed">
          Import whole page ({items.length})
        </button>
        {running && (
          <span className="text-xs font-bold text-[#C86F4E]">
            Importing… {progress.done}/{progress.total}
            <span className="inline-block w-24 h-1.5 bg-gray-200 rounded-full ml-2 overflow-hidden align-middle">
              <span className="block h-full bg-[#C86F4E]" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </span>
          </span>
        )}
      </div>

      {/* paste box */}
      <div className="bg-white rounded-2xl p-5 border border-temu-gray-border-light">
        <h3 className="text-sm font-black text-temu-black mb-1">Paste from CJ Ad Trends / Sales Trends</h3>
        <p className="text-[11px] text-gray-500 mb-2.5">
          Open an intelligence page (links at the top), copy the product links or IDs you like, paste one per line,
          and import with one click. Same contract as the Import Products section — links, bare IDs and UUIDs all work.
        </p>
        <textarea value={pasteRaw} onChange={(e) => setPasteRaw(e.target.value)} rows={4}
          placeholder={'https://www.cjdropshipping.com/product/…\n1392009095543918592\n5F9B011D-3393-4B82-A414-491ADE80C872'}
          className="w-full text-xs font-mono rounded-xl border border-temu-gray-border-light px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-[#5F8271]/30" />
        <div className="flex items-center justify-between mt-2.5">
          <span className="text-[11px] text-gray-400 font-bold">{pasteCount} lines ready</span>
          <button onClick={importPasted} disabled={running || pasteCount === 0}
            className="px-4 py-2 rounded-xl text-xs font-black bg-[#C86F4E] text-white transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed">
            Import pasted
          </button>
        </div>
      </div>

      {/* results */}
      {summary && (
        <div className="bg-white rounded-2xl p-5 border border-temu-gray-border-light">
          <h3 className="text-sm font-black text-temu-black mb-3">Last import run</h3>
          <div className="flex flex-wrap gap-2 mb-3">
            <span className="px-3 py-1.5 rounded-full text-[11px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200">Imported {summary.imported}</span>
            <span className="px-3 py-1.5 rounded-full text-[11px] font-black bg-gray-50 text-gray-500 border border-gray-200">Skipped (already in catalog) {summary.skipped}</span>
            <span className="px-3 py-1.5 rounded-full text-[11px] font-black bg-amber-50 text-amber-700 border border-amber-200">Filtered by gates {summary.gated}</span>
            <span className="px-3 py-1.5 rounded-full text-[11px] font-black bg-red-50 text-red-600 border border-red-200">Failed {summary.failed}</span>
            {summary.purged !== null && (
              <span className="px-3 py-1.5 rounded-full text-[11px] font-black bg-sky-50 text-sky-700 border border-sky-200">Cache purged {summary.purged}</span>
            )}
          </div>
          {results.length > 0 && (
            <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
              {results.map((r, i) => (
                <div key={`${r.pid}-${i}`} className="flex items-center justify-between gap-3 text-[11px] px-3 py-2 rounded-xl border border-gray-100 bg-gray-50/60">
                  <span className="min-w-0 truncate font-bold text-gray-700">{r.title || r.pid}</span>
                  {r.status === 'imported' && (
                    <a href={`/products/${r.id}`} target="_blank" rel="noreferrer"
                      className="shrink-0 font-black text-emerald-600 hover:underline">Live #{r.id} ↗</a>
                  )}
                  {r.status === 'skipped' && <span className="shrink-0 font-black text-gray-400">Already imported</span>}
                  {r.status === 'gated' && (
                    <span className="shrink-0 font-black text-amber-600">{GATE_REASON_LABEL[r.reason || ''] || r.reason}</span>
                  )}
                  {r.status === 'failed' && <span className="shrink-0 font-black text-red-500 truncate max-w-48">{r.error}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* feed */}
      {feedError && (
        <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-xs text-red-600 font-bold">
          {feedError} —{' '}
          <button onClick={refreshCurrent} className="underline cursor-pointer">retry</button>
        </div>
      )}
      {loading ? (
        <div className="bg-white rounded-2xl p-10 border border-temu-gray-border-light text-center text-xs text-gray-400 font-bold">
          Loading the CJ feed…
        </div>
      ) : !feedError && items.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 border border-temu-gray-border-light text-center text-xs text-gray-400 font-bold">
          No products match these filters — widen the filters or switch the feed tab.
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
          {items.map((it) => {
            const imported = it.importedId !== null;
            return (
              <div key={it.pid}
                className={`relative bg-white rounded-2xl border overflow-hidden flex flex-col ${
                  imported ? 'border-emerald-200' : 'border-temu-gray-border-light'
                }`}>
                <label className="absolute top-2 left-2 z-10 w-6 h-6 bg-white/90 rounded-lg border border-gray-200 flex items-center justify-center cursor-pointer">
                  <input type="checkbox" checked={checked.has(it.pid)} disabled={imported || running}
                    onChange={() => toggleCheck(it.pid)} className="w-4 h-4 accent-[#5F8271]" />
                </label>
                {imported && (
                  <span className="absolute top-2 right-2 z-10 px-2 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-black">
                    In catalog
                  </span>
                )}
                <a href={imported ? `/products/${it.importedId}` : `https://www.cjdropshipping.com/product/${it.pid}`}
                  target="_blank" rel="noreferrer" className="block aspect-square bg-gray-100 overflow-hidden">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.image || '/placeholder.jpg'} alt={it.title} loading="lazy"
                    className="w-full h-full object-cover"
                    onError={(e) => { (e.target as HTMLImageElement).src = '/placeholder.jpg'; }} />
                </a>
                <div className="p-3 flex-1 flex flex-col gap-1.5">
                  <p className="text-[11px] font-bold text-temu-black leading-snug line-clamp-2" title={it.title}>{it.title}</p>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-[10px] text-gray-400">cost</span>
                    <span className="text-xs font-black text-temu-black">${it.cost.toFixed(2)}</span>
                    <span className="text-[10px] text-gray-400">→ sell ≈</span>
                    <span className="text-xs font-black text-[#5F8271]">${it.estPrice.toFixed(2)}</span>
                  </div>
                  <div className="flex flex-wrap gap-1 text-[9px] font-black">
                    <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">{it.listedNum.toLocaleString()} listings</span>
                    {it.inventory > 0 && <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">stock {it.inventory.toLocaleString()}</span>}
                    {it.isVideo && <span className="px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-600">video</span>}
                    {it.verified && <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-600">verified</span>}
                  </div>
                  {it.supplierName && <p className="text-[9px] text-gray-400 truncate">{it.supplierName}</p>}
                  <button onClick={() => void runImport([it.pid])} disabled={imported || running}
                    className={`mt-auto w-full py-2 rounded-xl text-[11px] font-black transition cursor-pointer active:scale-95 ${
                      imported
                        ? 'bg-emerald-50 text-emerald-600 border border-emerald-200 cursor-default'
                        : 'bg-[#5F8271] text-white shadow-sm hover:shadow-md disabled:opacity-40 disabled:cursor-not-allowed'
                    }`}>
                    {imported ? `Imported — view #${it.importedId}` : 'Import'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* pagination */}
      {!loading && !feedError && items.length > 0 && (
        <div className="flex items-center justify-center gap-3 pb-4">
          <button onClick={() => refetchPage(Math.max(1, page - 1))} disabled={page <= 1 || running}
            className="px-4 py-2 rounded-xl text-xs font-black bg-white border border-temu-gray-border-light text-gray-600 transition cursor-pointer disabled:opacity-40">
            ← Previous
          </button>
          <span className="text-xs font-bold text-gray-500">Page {page}</span>
          <button onClick={() => refetchPage(page + 1)} disabled={!hasMore || running}
            className="px-4 py-2 rounded-xl text-xs font-black bg-white border border-temu-gray-border-light text-gray-600 transition cursor-pointer disabled:opacity-40">
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

export default function TrendingRadarPage() {
  return (
    <AdminShell title="CJ Trending Radar" subtitle="Official CJ trending / new / video feed — one-click import into your catalog">
      <TrendingContent />
    </AdminShell>
  );
}
