'use client';

// app/admin/import/page.tsx — Import Products (CJ → live catalog) — English-only admin
// ═══════════════════════════════════════════════════════════════════════════════
// Two flows, one endpoint (POST /api/admin/import-cj — mode: preview | commit):
//   A) Browse CJ — pick a source category from the site's own tree (578 CJ leaves),
//      filter, select products, review with quality gates, import. No links needed.
//   B) Paste links — same contract as scripts/import-cj-links.mjs (link / pid /
//      UUID / "pid | price").
//   · duplicates skipped by cj_product_id — double import is harmless
//   · ids come from the reserved band 1.9e9 — zero collision with PG master (~54k)
//   · master reconciliation: node scripts/import-cj-links.mjs --drain (from PC)
// ═══════════════════════════════════════════════════════════════════════════════

import { useState, useEffect, useMemo, useCallback } from 'react';
import adminApi from '../../utils/adminApi';
import AdminShell from '../_shell/AdminShell';
import { uiConfirm, uiAlert } from '../../../lib/ui-dialog';

// ─── types ──────────────────────────────────────────────────────────────────────

interface CategoryNode {
  id: number;
  name: string;
  slug: string;
  image_url?: string | null;
  children?: CategoryNode[];
}

interface SelectedCategory {
  slug: string;
  path: string; // "Parent / Child" display path — the slug is what gets sent
}

interface CjLeaf {
  id: number;
  name: string;
  slug: string;
  level: number;
  parentId: number | null;
  cjCategoryId: string;
  parentName: string | null;
  parentSlug: string | null;
  gpName: string | null;
}

interface BrowseItem {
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
}

interface ItemResult {
  pid: string;
  status: 'preview' | 'imported' | 'skipped' | 'failed' | 'gated';
  id?: number;
  title?: string;
  price?: number;
  image?: string;
  imagesCount?: number;
  variantsCount?: number;
  colors?: string[];
  sizes?: string[];
  video?: boolean;
  weightGrams?: number;
  cjSellPrice?: number;
  error?: string;
  reason?: string;
  /** Auto placement — where this product lands and by which signal. path = full slug path stored in products.category (catpath-fix). */
  target?: { slug: string; name: string; method: 'cj-map' | 'keyword' | 'fallback'; confidence: number; path?: string };
}

interface RunSummary {
  parsed: number;
  rejected: string[];
  imported: number;
  skipped: number;
  gated: number;
  failed: number;
  purged: number | null;
}

type GatePreset = 'none' | 'standard' | 'premium';

const BATCH = 8; // CJ calls are paced server-side (~1.05s apart) — 8 products × 2 calls ≈ 17s/batch, far under the 60s axios timeout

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

const TARGET_METHOD_LABEL: Record<string, string> = {
  'cj-map': 'CJ category map',
  keyword: 'Title match',
  fallback: 'No match — Other',
};

function splitLines(raw: string): string[] {
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function pidOfLine(line: string): string | null {
  const bare = line.match(/^(\d{6,25})$/);
  const uuid = line.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const m = line.match(/p-(\d{6,25})/i);
  if (bare) return bare[1];
  if (uuid) return uuid[1];
  if (m) return m[1];
  return null;
}

// ─── target category tree ───────────────────────────────────────────────────────

function TreeNode({
  node,
  depth,
  selectedSlug,
  onSelect,
}: {
  node: CategoryNode;
  depth: number;
  selectedSlug: string | null;
  onSelect: (c: SelectedCategory) => void;
}) {
  const [open, setOpen] = useState(depth < 1); // roots open, rest on click
  const children = node.children ?? [];
  const selected = selectedSlug === node.slug;
  return (
    <div>
      <div
        className={`flex items-center gap-1.5 py-1.5 px-2 rounded-lg cursor-pointer transition ${
          selected ? 'bg-temu-orange text-white font-bold' : 'hover:bg-orange-50'
        }`}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        onClick={() => onSelect({ slug: node.slug, path: node.name })}
      >
        {children.length > 0 ? (
          <button
            type="button"
            className={`w-5 h-5 shrink-0 rounded text-xs font-bold flex items-center justify-center ${
              selected ? 'bg-white/20 text-white' : 'bg-orange-100 text-temu-orange'
            }`}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
            aria-label={open ? 'Collapse' : 'Expand'}
          >
            {open ? '−' : '+'}
          </button>
        ) : (
          <span className="w-5 shrink-0 text-center text-xs opacity-50">•</span>
        )}
        <span className="truncate" title={node.slug}>{node.name}</span>
        {children.length > 0 && (
          <span className={`text-[10px] px-1.5 rounded-full shrink-0 ${selected ? 'bg-white/20' : 'bg-orange-100 text-orange-700'}`}>
            {children.length}
          </span>
        )}
      </div>
      {open &&
        children.map((c) => (
          <TreeNode key={c.id} node={c} depth={depth + 1} selectedSlug={selectedSlug} onSelect={onSelect} />
        ))}
    </div>
  );
}

function flattenTree(nodes: CategoryNode[], parentPath: string, out: SelectedCategory[]) {
  for (const n of nodes) {
    const path = parentPath ? `${parentPath} / ${n.name}` : n.name;
    out.push({ slug: n.slug, path });
    if (n.children?.length) flattenTree(n.children, path, out);
  }
}

// ─── page ───────────────────────────────────────────────────────────────────────

type Phase = 'idle' | 'previewing' | 'previewed' | 'importing' | 'done';

function ImportContent() {
  const [tab, setTab] = useState<'browse' | 'links'>('browse');

  // target category (shared by both tabs) — auto mode is the default: each product
  // lands in its own category (CJ category map → title match → fallback), no picking.
  const [targetMode, setTargetMode] = useState<'auto' | 'manual'>('auto');
  const [tree, setTree] = useState<CategoryNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeSearch, setTreeSearch] = useState('');
  const [selected, setSelected] = useState<SelectedCategory | null>(null);

  // quality gates (shared)
  const [gates, setGates] = useState<GatePreset>('standard');

  // browse state
  const [leaves, setLeaves] = useState<CjLeaf[]>([]);
  const [leavesLoading, setLeavesLoading] = useState(true);
  const [l1, setL1] = useState('');
  const [l2, setL2] = useState('');
  const [leafSlug, setLeafSlug] = useState('');
  const [wholeBranch, setWholeBranch] = useState(false);
  const [bFilters, setBFilters] = useState({ verified: true, minListed: '', minStock: '', maxDays: '', minPrice: '', maxPrice: '', orderBy: '1' });
  const [bItems, setBItems] = useState<BrowseItem[]>([]);
  const [bPage, setBPage] = useState(1);
  const [bTotal, setBTotal] = useState(0);
  const [bHasMore, setBHasMore] = useState(false);
  const [bLoading, setBLoading] = useState(false);
  const [bError, setBError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  // run state (shared by both flows)
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [previews, setPreviews] = useState<ItemResult[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);

  // links state
  const [linksRaw, setLinksRaw] = useState('');

  useEffect(() => {
    let alive = true;
    adminApi
      .get('/categories')
      .then((res) => {
        if (!alive) return;
        const data = res.data;
        setTree(Array.isArray(data) ? data : []);
        setTreeLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setTreeError(e?.response?.data?.error || 'Category tree failed to load — retry');
        setTreeLoading(false);
      });
    adminApi
      .get('/admin/import-cj', { params: { list: 'cjcats' } })
      .then((res) => {
        if (!alive) return;
        const cats: CjLeaf[] = Array.isArray(res.data?.categories) ? res.data.categories : [];
        setLeaves(cats);
        setLeavesLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setLeavesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const busy = phase === 'previewing' || phase === 'importing';

  const flatForSearch = useMemo(() => {
    const out: SelectedCategory[] = [];
    flattenTree(tree, '', out);
    return out;
  }, [tree]);

  const searchResults = useMemo(() => {
    const q = treeSearch.trim().toLowerCase();
    if (!q) return null;
    return flatForSearch.filter((c) => c.path.toLowerCase().includes(q) || c.slug.includes(q)).slice(0, 60);
  }, [treeSearch, flatForSearch]);

  // browse cascades
  const l1Options = useMemo(() => {
    const m = new Map<string, string>();
    for (const lf of leaves) if (lf.gpName) m.set(lf.gpName, lf.gpName);
    return [...m.keys()].sort();
  }, [leaves]);
  const l2Options = useMemo(() => {
    const m = new Map<string, string>();
    for (const lf of leaves) if (lf.gpName === l1 && lf.parentName) m.set(lf.parentName, lf.parentName);
    return [...m.keys()].sort();
  }, [leaves, l1]);
  const leafOptions = useMemo(
    () => leaves.filter((lf) => lf.gpName === l1 && (!l2 || lf.parentName === l2)),
    [leaves, l1, l2],
  );
  const wholeBranchAllowed = leafOptions.length > 0 && leafOptions.length <= 10;

  // active source ids: one leaf, or the whole branch (≤10 leaves, 1 CJ request)
  const sourceIds = useMemo(() => {
    if (wholeBranch && wholeBranchAllowed) return leafOptions.map((lf) => lf.cjCategoryId);
    const lf = leafOptions.find((x) => x.slug === leafSlug);
    return lf ? [lf.cjCategoryId] : [];
  }, [wholeBranch, wholeBranchAllowed, leafOptions, leafSlug]);

  // Auto scope: when importing from a browsed source, placements stay inside it —
  // whole branch → distribute over its leaves · single leaf → that leaf.
  const autoScope = useMemo(() => {
    if (targetMode !== 'auto' || tab !== 'browse') return undefined;
    if (wholeBranch && wholeBranchAllowed) {
      return {
        autoCandidates: leafOptions.map((lf) => lf.slug).join(','),
        autoFallback: leafOptions[0]?.parentSlug || '',
      };
    }
    if (leafSlug) return { autoCandidates: leafSlug, autoFallback: leafSlug };
    return undefined;
  }, [targetMode, tab, wholeBranch, wholeBranchAllowed, leafOptions, leafSlug]);

  const loadPage = useCallback(
    async (page: number) => {
      if (!sourceIds.length) {
        void uiAlert('Pick a source category first.');
        return;
      }
      setBLoading(true);
      setBError(null);
      try {
        const res = await adminApi.get('/admin/import-cj', {
          params: {
            list: 'page',
            cats: sourceIds.join(','),
            page,
            size: 24,
            verified: bFilters.verified ? '1' : undefined,
            minListed: bFilters.minListed || undefined,
            minStock: bFilters.minStock || undefined,
            maxDays: bFilters.maxDays || undefined,
            minPrice: bFilters.minPrice || undefined,
            maxPrice: bFilters.maxPrice || undefined,
            orderBy: bFilters.orderBy,
          },
        });
        setBItems(res.data?.items || []);
        setBTotal(res.data?.total || 0);
        setBHasMore(Boolean(res.data?.hasMore));
        setBPage(page);
        setChecked(new Set());
      } catch (e) {
        const err = e as { response?: { data?: { error?: string } }; message?: string };
        setBError(err?.response?.data?.error || err?.message || 'CJ browse failed');
        setBItems([]);
      } finally {
        setBLoading(false);
      }
    },
    [sourceIds, bFilters],
  );

  const toggleCheck = (pid: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const toggleCheckAll = () => {
    setChecked((prev) => {
      const allOnPage = bItems.every((it) => prev.has(it.pid));
      const next = new Set(prev);
      for (const it of bItems) {
        if (allOnPage) next.delete(it.pid);
        else next.add(it.pid);
      }
      return next;
    });
  };

  const runBatches = useCallback(
    async (mode: 'preview' | 'commit', runLines: string[]) => {
      setProgress({ done: 0, total: runLines.length });
      const all: ItemResult[] = [];
      const rej: string[] = [];
      let purged: number | null = null;
      for (let i = 0; i < runLines.length; i += BATCH) {
        const batch = runLines.slice(i, i + BATCH);
        try {
          const res = await adminApi.post('/admin/import-cj', {
            mode,
            lines: batch,
            category: targetMode === 'auto' ? 'auto' : selected?.slug || '',
            gates,
            ...(targetMode === 'auto' && autoScope ? autoScope : {}),
          });
          const d = res.data || {};
          for (const r of d.results || []) all.push(r);
          if (Array.isArray(d.rejected)) rej.push(...d.rejected);
          if (typeof d.purged === 'number') purged = (purged ?? 0) + d.purged;
        } catch (e) {
          const err = e as { response?: { data?: { error?: string } }; message?: string };
          const msg = err?.response?.data?.error || err?.message || 'Request failed';
          for (const l of batch) {
            const pid = pidOfLine(l) || l.slice(0, 30);
            all.push({ pid, status: 'failed', error: msg });
          }
        }
        setProgress({ done: Math.min(i + BATCH, runLines.length), total: runLines.length });
        setPreviews([...all]);
      }
      const s: RunSummary = {
        parsed: runLines.length,
        rejected: rej,
        imported: all.filter((x) => x.status === 'imported').length,
        skipped: all.filter((x) => x.status === 'skipped').length,
        gated: all.filter((x) => x.status === 'gated').length,
        failed: all.filter((x) => x.status === 'failed').length,
        purged,
      };
      setSummary(s);
      return all;
    },
    [selected, gates, targetMode, autoScope],
  );

  const lines = useMemo(() => splitLines(linksRaw), [linksRaw]);
  const failedItems = useMemo(() => previews.filter((r) => r.status === 'failed'), [previews]);
  const autoCounts = useMemo(() => {
    const c = { 'cj-map': 0, keyword: 0, fallback: 0 };
    for (const r of previews) if (r.target) c[r.target.method]++;
    return c;
  }, [previews]);

  const doPreview = useCallback(async () => {
    if (!lines.length) {
      void uiAlert('Paste links first — one product per line.');
      return;
    }
    setTab('links');
    setPhase('previewing');
    setPreviews([]);
    setSummary(null);
    await runBatches('preview', lines);
    setPhase('previewed');
  }, [lines, runBatches]);

  const doImport = useCallback(
    async (runLines: string[]) => {
      if (!runLines.length) {
        void uiAlert('Nothing selected.');
        return;
      }
      const isAuto = targetMode === 'auto';
      const ok = await uiConfirm(
        isAuto
          ? `Import ${runLines.length} products with automatic category placement?\nEach product lands in its own category (CJ category map → title match → Other).`
          : `Import ${runLines.length} products into "${selected ? selected.path : 'other (no category)'}"?\nDuplicates are skipped automatically.`,
      );
      if (!ok) return;
      setPhase('importing');
      setPreviews([]);
      setSummary(null);
      await runBatches('commit', runLines);
      setPhase('done');
    },
    [selected, runBatches, targetMode],
  );

  const importLinks = useCallback(() => doImport(lines), [doImport, lines]);

  // Browse flow: review selected pids (preview with gates), then import what passed.
  const reviewSelected = useCallback(async () => {
    if (!checked.size) {
      void uiAlert('Select at least one product first.');
      return;
    }
    const pids = [...checked];
    setPhase('previewing');
    setPreviews([]);
    setSummary(null);
    await runBatches('preview', pids);
    setPhase('previewed');
  }, [checked, runBatches]);

  const importPassed = useCallback(() => {
    const passed = previews.filter((r) => r.status === 'preview').map((r) => r.pid);
    if (!passed.length) {
      void uiAlert('No reviewed product passed the gates.');
      return;
    }
    void doImport(passed);
  }, [previews, doImport]);

  const importAllSelected = useCallback(() => {
    void doImport([...checked]);
  }, [checked, doImport]);

  return (
    <div className="space-y-5 max-w-6xl">
      {/* header */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold text-gray-800">Import Products from CJ</h1>
            <p className="text-sm text-gray-500 mt-1">
              Browse CJ by category or paste links — preview with quality gates — categories placed automatically — import live.
            </p>
          </div>
          <div
            className={`text-sm rounded-xl px-3 py-2 border ${
              targetMode === 'auto'
                ? 'bg-green-50 border-green-200 text-green-800'
                : 'bg-orange-50 border-orange-200 text-orange-800'
            }`}
          >
            Target:{' '}
            <b>
              {targetMode === 'auto'
                ? 'Auto — each product in its own category'
                : selected
                  ? `${selected.path} (${selected.slug})`
                  : 'other — no category'}
            </b>
          </div>
        </div>
      </div>

      {/* tabs + gates */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('browse')}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition cursor-pointer ${
              tab === 'browse' ? 'bg-temu-orange text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            🔎 Browse CJ by category
          </button>
          <button
            type="button"
            onClick={() => setTab('links')}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition cursor-pointer ${
              tab === 'links' ? 'bg-temu-orange text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            🔗 Paste links
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Quality gates:</span>
          {(['none', 'standard', 'premium'] as GatePreset[]).map((g) => (
            <button
              key={g}
              type="button"
              title={GATE_INFO[g]}
              onClick={() => setGates(g)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition cursor-pointer ${
                gates === g ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {g}
            </button>
          ))}
          <span className="text-[11px] text-gray-400">{GATE_INFO[gates]}</span>
        </div>
      </div>

      <div className="grid md:grid-cols-5 gap-5">
        {/* target tree — auto mode is the default, manual is the override */}
        <div className={`md:col-span-2 bg-white rounded-2xl shadow-sm border border-gray-100 p-4 ${targetMode === 'auto' ? 'opacity-60' : ''}`}>
          <h2 className="font-bold text-gray-700 mb-2 flex items-center justify-between">
            <span>Target category</span>
            {targetMode === 'manual' && (
              <button
                type="button"
                className="text-xs font-normal text-gray-400 hover:text-gray-600 underline"
                onClick={() => setSelected(null)}
              >
                none → other
              </button>
            )}
          </h2>
          <div className="flex gap-1.5 mb-2">
            <button
              type="button"
              onClick={() => setTargetMode('auto')}
              className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                targetMode === 'auto' ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              Auto (recommended)
            </button>
            <button
              type="button"
              onClick={() => setTargetMode('manual')}
              className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                targetMode === 'manual' ? 'bg-temu-orange text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              Manual
            </button>
          </div>
          {targetMode === 'auto' && (
            <p className="text-[11px] text-green-700 bg-green-50 rounded-lg px-2 py-1.5 mb-2">
              No picking needed — every product lands in its own category automatically: exact CJ category map → title match → Other.
              {autoScope ? ' Restricted to the browsed branch.' : ''}
            </p>
          )}
          <input
            value={treeSearch}
            onChange={(e) => setTreeSearch(e.target.value)}
            disabled={targetMode === 'auto'}
            placeholder={targetMode === 'auto' ? 'Automatic — switch to Manual to pick' : 'Search branches (name or slug)…'}
            className="w-full text-sm border rounded-lg px-3 py-2 mb-3 focus:outline-none focus:ring-2 focus:ring-temu-orange/40 disabled:opacity-50"
          />
          <div className="max-h-[420px] overflow-y-auto">
            {treeLoading ? (
              <div className="py-10 text-center text-gray-400 text-sm">Loading tree…</div>
            ) : treeError ? (
              <div className="py-6 text-center text-temu-error text-sm">{treeError}</div>
            ) : searchResults ? (
              searchResults.length ? (
                searchResults.map((c) => (
                  <div
                    key={c.slug}
                    className={`py-1.5 px-2 rounded-lg cursor-pointer text-sm truncate ${
                      selected?.slug === c.slug ? 'bg-temu-orange text-white font-bold' : 'hover:bg-orange-50'
                    }`}
                    onClick={() => setSelected(c)}
                    title={c.slug}
                  >
                    {c.path}
                  </div>
                ))
              ) : (
                <div className="py-6 text-center text-gray-400 text-sm">No results</div>
              )
            ) : (
              tree.map((n) => (
                <TreeNode key={n.id} node={n} depth={0} selectedSlug={selected?.slug ?? null} onSelect={setSelected} />
              ))
            )}
          </div>
        </div>

        {/* right column */}
        <div className="md:col-span-3 space-y-5">
          {tab === 'browse' ? (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
              <h2 className="font-bold text-gray-700">🔎 Source — browse CJ catalog</h2>
              {leavesLoading ? (
                <div className="py-6 text-center text-gray-400 text-sm">Loading CJ categories…</div>
              ) : (
                <div className="grid sm:grid-cols-3 gap-2">
                  <select
                    value={l1}
                    onChange={(e) => {
                      setL1(e.target.value);
                      setL2('');
                      setLeafSlug('');
                      setWholeBranch(false);
                      setBItems([]);
                      setChecked(new Set());
                    }}
                    className="text-sm border rounded-lg px-2 py-2 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                  >
                    <option value="">Department…</option>
                    {l1Options.map((x) => (
                      <option key={x} value={x}>{x}</option>
                    ))}
                  </select>
                  <select
                    value={l2}
                    onChange={(e) => {
                      setL2(e.target.value);
                      setLeafSlug('');
                      setWholeBranch(false);
                      setBItems([]);
                      setChecked(new Set());
                    }}
                    disabled={!l1}
                    className="text-sm border rounded-lg px-2 py-2 disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                  >
                    <option value="">Branch…</option>
                    {l2Options.map((x) => (
                      <option key={x} value={x}>{x}</option>
                    ))}
                  </select>
                  <select
                    value={wholeBranch ? '__branch__' : leafSlug}
                    onChange={(e) => {
                      const v = e.target.value;
                      setWholeBranch(v === '__branch__');
                      setLeafSlug(v === '__branch__' ? '' : v);
                      setBItems([]);
                      setChecked(new Set());
                    }}
                    disabled={!l1}
                    className="text-sm border rounded-lg px-2 py-2 disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                  >
                    <option value="">Leaf category…</option>
                    {wholeBranchAllowed && (
                      <option value="__branch__">Whole branch ({leafOptions.length} leaves)</option>
                    )}
                    {leafOptions.map((lf) => (
                      <option key={lf.slug} value={lf.slug}>{lf.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <label className="flex items-center gap-1.5 font-bold text-gray-600">
                  <input
                    type="checkbox"
                    checked={bFilters.verified}
                    onChange={(e) => setBFilters({ ...bFilters, verified: e.target.checked })}
                  />
                  Verified stock
                </label>
                <input
                  value={bFilters.minListed}
                  onChange={(e) => setBFilters({ ...bFilters, minListed: e.target.value })}
                  placeholder="Min orders"
                  inputMode="numeric"
                  className="border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                />
                <input
                  value={bFilters.maxDays}
                  onChange={(e) => setBFilters({ ...bFilters, maxDays: e.target.value })}
                  placeholder="Max delivery days"
                  inputMode="numeric"
                  className="border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                />
                <select
                  value={bFilters.orderBy}
                  onChange={(e) => setBFilters({ ...bFilters, orderBy: e.target.value })}
                  className="border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                >
                  <option value="1">Most popular</option>
                  <option value="0">Best match</option>
                  <option value="2">Cheapest cost</option>
                  <option value="3">Newest</option>
                  <option value="4">Most stock</option>
                </select>
                <input
                  value={bFilters.minPrice}
                  onChange={(e) => setBFilters({ ...bFilters, minPrice: e.target.value })}
                  placeholder="CJ cost min $"
                  inputMode="decimal"
                  className="border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                />
                <input
                  value={bFilters.maxPrice}
                  onChange={(e) => setBFilters({ ...bFilters, maxPrice: e.target.value })}
                  placeholder="CJ cost max $"
                  inputMode="decimal"
                  className="border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                />
                <button
                  type="button"
                  disabled={bLoading || !sourceIds.length}
                  onClick={() => void loadPage(1)}
                  className="col-span-2 sm:col-span-2 px-4 py-2 rounded-xl bg-gray-800 text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-gray-700 transition"
                >
                  {bLoading ? 'Loading…' : 'Load products (1 CJ request ≈ 50 pts)'}
                </button>
              </div>
              {bError && <p className="text-xs text-temu-error">{bError}</p>}
            </div>
          ) : (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="flex items-center justify-between mb-2">
                <h2 className="font-bold text-gray-700">Product links</h2>
                <span className="text-xs text-gray-400">{lines.length} lines</span>
              </div>
              <textarea
                value={linksRaw}
                onChange={(e) => setLinksRaw(e.target.value)}
                rows={8}
                spellCheck={false}
                placeholder={
                  'https://cjdropshipping.com/product/xxx-p-2100351.html?vid=xxxxxxxx\n2100351\n2100351 | 19.99   ← manual price overrides the formula\n# comment — rejected without reading'
                }
                className="w-full text-sm font-mono border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
                dir="ltr"
              />
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  type="button"
                  disabled={busy || !lines.length}
                  onClick={doPreview}
                  className="px-4 py-2 rounded-xl bg-gray-800 text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-gray-700 transition"
                >
                  Preview
                </button>
                <button
                  type="button"
                  disabled={busy || !lines.length}
                  onClick={importLinks}
                  className="px-4 py-2 rounded-xl bg-temu-orange text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:brightness-110 transition"
                >
                  Import {lines.length ? `(${lines.length})` : ''}
                </button>
                {failedItems.length > 0 && !busy && (
                  <button
                    type="button"
                    onClick={() => void doImport(failedItems.map((f) => f.pid))}
                    className="px-4 py-2 rounded-xl bg-temu-error text-white text-sm font-bold cursor-pointer hover:brightness-110 transition"
                  >
                    Retry failed ({failedItems.length})
                  </button>
                )}
              </div>
            </div>
          )}

          {/* browse results */}
          {tab === 'browse' && bItems.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-bold text-gray-700">
                  Results — page {bPage} · {bTotal.toLocaleString('en')} products in CJ
                </h2>
                <label className="flex items-center gap-1.5 text-xs font-bold text-gray-600">
                  <input
                    type="checkbox"
                    checked={bItems.length > 0 && bItems.every((it) => checked.has(it.pid))}
                    onChange={toggleCheckAll}
                  />
                  Select page
                </label>
              </div>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[520px] overflow-y-auto">
                {bItems.map((it) => (
                  <label
                    key={it.pid}
                    className={`border rounded-xl p-3 text-sm relative block cursor-pointer transition ${
                      checked.has(it.pid) ? 'border-temu-orange ring-2 ring-temu-orange/30 bg-orange-50/40' : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="absolute top-2 right-2 w-4 h-4 cursor-pointer"
                      checked={checked.has(it.pid)}
                      onChange={() => toggleCheck(it.pid)}
                    />
                    {it.image && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={it.image} alt={it.title} loading="lazy" className="w-full h-28 object-contain rounded-lg bg-gray-50 mb-2" />
                    )}
                    <p className="font-bold text-xs line-clamp-2 pr-5" title={it.title}>{it.title}</p>
                    <p className="mt-1">
                      <span className="text-temu-orange font-extrabold">${it.estPrice}</span>
                      <span className="text-[10px] text-gray-400"> est · CJ ${it.cost || '—'}</span>
                    </p>
                    <div className="text-[11px] text-gray-500 mt-1 flex flex-wrap gap-x-2">
                      <span>📦 {it.listedNum || '—'} orders</span>
                      {it.deliveryCycle && <span>🚚 {it.deliveryCycle}d</span>}
                      <span>🏷️ {it.inventory || '—'} stock</span>
                      {it.isVideo && <span title="Has video">🎬</span>}
                      {it.verified && <span title="CJ verified warehouse">✅</span>}
                    </div>
                    {it.supplierName && <p className="text-[10px] text-gray-400 mt-0.5 truncate">{it.supplierName}</p>}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={bLoading || bPage <= 1 || !sourceIds.length}
                    onClick={() => void loadPage(bPage - 1)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-bold text-gray-600 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-gray-50 transition"
                  >
                    ← Prev
                  </button>
                  <button
                    type="button"
                    disabled={bLoading || !bHasMore || !sourceIds.length}
                    onClick={() => void loadPage(bPage + 1)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-bold text-gray-600 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-gray-50 transition"
                  >
                    Next →
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || !checked.size}
                    onClick={reviewSelected}
                    className="px-4 py-2 rounded-xl bg-gray-800 text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-gray-700 transition"
                  >
                    Review selected ({checked.size})
                  </button>
                  <button
                    type="button"
                    disabled={busy || !checked.size}
                    onClick={importAllSelected}
                    className="px-4 py-2 rounded-xl bg-temu-orange text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:brightness-110 transition"
                  >
                    Import selected ({checked.size}) — no review
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* progress */}
          {busy && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-temu-orange transition-all"
                  style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
                />
              </div>
              <p className="text-xs text-gray-500 mt-1">
                {phase === 'previewing' ? 'Reviewing' : 'Importing'}… {progress.done}/{progress.total}
              </p>
            </div>
          )}

          {/* run summary */}
          {summary && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <h2 className="font-bold text-gray-700 mb-2">Summary</h2>
              <div className="grid grid-cols-5 gap-2 text-center text-sm">
                <div className="bg-green-50 text-green-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.imported}</b>Imported
                </div>
                <div className="bg-blue-50 text-blue-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.skipped}</b>Duplicate
                </div>
                <div className="bg-amber-50 text-amber-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.gated}</b>Filtered
                </div>
                <div className="bg-red-50 text-red-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.failed}</b>Failed
                </div>
                <div className="bg-gray-50 text-gray-600 rounded-xl py-2">
                  <b className="block text-lg">{summary.rejected.length}</b>Bad lines
                </div>
              </div>
              {summary.rejected.length > 0 && (
                <details className="mt-2 text-xs text-gray-500">
                  <summary className="cursor-pointer">Rejected lines</summary>
                  <ul className="mt-1 space-y-0.5 list-disc list-inside">
                    {summary.rejected.slice(0, 10).map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </details>
              )}
              {autoCounts['cj-map'] + autoCounts.keyword + autoCounts.fallback > 0 && (
                <p className="text-xs text-gray-500 mt-2">
                  Auto placement: {autoCounts['cj-map']} by CJ category map · {autoCounts.keyword} by title match ·{' '}
                  {autoCounts.fallback} → Other
                </p>
              )}
              {phase === 'done' && summary.imported > 0 && (
                <p className="text-xs text-green-700 mt-2">
                  ✓ Products are live (cache purged — {summary.purged ?? 'debounced'}).
                  Master reconciliation from PC: <code className="bg-gray-100 px-1 rounded">node scripts/import-cj-links.mjs --drain</code>
                </p>
              )}
            </div>
          )}

          {/* review / result cards */}
          {previews.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-bold text-gray-700">
                  {phase === 'previewing' || phase === 'previewed' ? 'Review' : 'Results'} — {previews.length} products
                </h2>
                {phase === 'previewed' && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={importPassed}
                      className="px-4 py-2 rounded-xl bg-temu-orange text-white text-sm font-bold cursor-pointer hover:brightness-110 transition"
                    >
                      Import passed ({previews.filter((r) => r.status === 'preview').length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPhase('idle');
                        setPreviews([]);
                        setSummary(null);
                      }}
                      className="px-3 py-2 rounded-xl border text-xs font-bold text-gray-500 cursor-pointer hover:bg-gray-50 transition"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[520px] overflow-y-auto">
                {previews.map((r) => (
                  <div
                    key={r.pid}
                    className={`border rounded-xl p-3 text-sm relative ${
                      r.status === 'failed'
                        ? 'border-red-200 bg-red-50'
                        : r.status === 'gated'
                          ? 'border-amber-200 bg-amber-50'
                          : r.status === 'skipped'
                            ? 'border-blue-200 bg-blue-50'
                            : r.status === 'imported'
                              ? 'border-green-200 bg-green-50'
                              : 'border-gray-200 bg-white'
                    }`}
                  >
                    {r.image && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.image} alt={r.title || r.pid} className="w-full h-28 object-contain rounded-lg bg-gray-50 mb-2" />
                    )}
                    <p className="font-bold text-xs line-clamp-2" title={r.title}>{r.title || r.pid}</p>
                    {r.price !== undefined && <p className="text-temu-orange font-extrabold mt-1">${r.price}</p>}
                    {r.target && (
                      <div className="mt-1 text-[11px] flex flex-wrap items-center gap-1">
                        <a
                          href={`/category/${r.target.path || r.target.slug}`}
                          className={`rounded-full px-2 py-0.5 font-bold hover:underline ${
                            r.target.method === 'fallback'
                              ? 'bg-gray-100 text-gray-600'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                          title="Open this category on the storefront"
                        >
                          → {r.target.name}
                        </a>
                        <span className="text-gray-400">{TARGET_METHOD_LABEL[r.target.method]}</span>
                      </div>
                    )}
                    <div className="text-[11px] text-gray-500 mt-1 space-y-0.5">
                      {r.imagesCount !== undefined && <div>{r.imagesCount} images · {r.variantsCount} variants</div>}
                      {r.status === 'imported' && <div className="text-green-700 font-bold">✓ Live — id {r.id}</div>}
                      {r.status === 'skipped' && <div className="text-blue-700">Duplicate — id {r.id}</div>}
                      {r.status === 'gated' && (
                        <div className="text-amber-700 font-bold">Filtered — {GATE_REASON_LABEL[r.reason || ''] || r.reason}</div>
                      )}
                      {r.status === 'failed' && <div className="text-red-600">✗ {r.error}</div>}
                      {r.status === 'preview' && r.cjSellPrice !== undefined && (
                        <div>CJ: ${r.cjSellPrice} · {(Number(r.weightGrams) / 1000).toFixed(2)}kg{r.video ? ' · video' : ''}</div>
                      )}
                    </div>
                    {r.colors && r.colors.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        {r.colors.slice(0, 4).map((c) => (
                          <span key={c} className="text-[10px] bg-gray-100 text-gray-600 rounded-full px-1.5 py-0.5">{c}</span>
                        ))}
                        {r.colors.length > 4 && (
                          <span className="text-[10px] text-gray-400">+{r.colors.length - 4}</span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* architecture note */}
          <details className="text-xs text-gray-400 px-2">
            <summary className="cursor-pointer">How imports stay safe (for the record)</summary>
            <ul className="mt-2 list-disc list-inside space-y-1">
              <li>Ids come from the reserved band 1,900,000,000+ — they never collide with PG master ids.</li>
              <li>Writes use the same column whitelist as d1-realtime-sync; facets/swatches are computed at write time.</li>
              <li>The CJ sync (every 6 hours) covers band products — prices and stock update automatically.</li>
              <li>Master reconciliation from PC: <code>node scripts/import-cj-links.mjs --drain</code> — plants rows into PG with their literal ids.</li>
              <li>Browse costs ≈ 50 CJ points per page (listV2); review/import costs 10 points per product (product/query); reviews precheck is free.</li>
            </ul>
          </details>
        </div>
      </div>
    </div>
  );
}

export default function AdminImportPage() {
  return (
    <AdminShell title="Import Products" subtitle="Browse CJ by category or paste links — preview with gates — import live">
      <ImportContent />
    </AdminShell>
  );
}
