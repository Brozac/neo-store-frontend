'use client';

// app/admin/import/page.tsx — قسم استيراد المنتجات (CJ روابط → الكاطالوگ حي)
// ═══════════════════════════════════════════════════════════════════════════════
// التدفق: شجرة الأقسام كاملة (D1 categories) → لصق الروابط → معاينة بالبطاقات
// → استيراد بالدفعات (15/طلب) → نتائج مفصلة (مستورد/مكرر/فاشل).
//   · المعاينة والاستيراد نفس الـ endpoint — mode: preview | commit
//   · المكررون بـ cj_product_id كيتخطّاو — الاستيراد المزدوج بلا ضرر
//   · المعرفات من النطاق المحجوز 1.9e9 — صفر تصادم مع الماستر PG (~54k)
//   · المصالحة مع الماستر: node scripts/import-cj-links.mjs --drain (من الـ PC)
// ═══════════════════════════════════════════════════════════════════════════════

import { useState, useEffect, useMemo, useCallback } from 'react';
import adminApi from '../../utils/adminApi';
import AdminShell from '../_shell/AdminShell';
import { uiConfirm, uiAlert } from '../../../lib/ui-dialog';

interface CategoryNode {
  id: number;
  name: string;
  slug: string;
  image_url?: string | null;
  children?: CategoryNode[];
}

interface SelectedCategory {
  slug: string;
  path: string; // "أب / ابن" للعرض — اللي كيتصيفط هو الـ slug (ورقة)
}

interface ItemResult {
  pid: string;
  status: 'preview' | 'imported' | 'skipped' | 'failed';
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
}

interface RunSummary {
  parsed: number;
  rejected: string[];
  imported: number;
  skipped: number;
  failed: number;
  purged: number | null;
}

const BATCH = 15; // CJ query = 1 subrequest/منتوج — 15 كيبقى بعيد على كل الحدود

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

// ─── شجرة الأقسام ──────────────────────────────────────────────────────────────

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
  const [open, setOpen] = useState(depth < 1); // الجذور مفتوحة، الباقي بالضغط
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
            aria-label={open ? 'طوي' : 'وسّع'}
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

// ─── الصفحة ────────────────────────────────────────────────────────────────────

type Phase = 'idle' | 'previewing' | 'previewed' | 'importing' | 'done';

function ImportContent() {
  const [tree, setTree] = useState<CategoryNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeSearch, setTreeSearch] = useState('');

  const [selected, setSelected] = useState<SelectedCategory | null>(null);
  const [linksRaw, setLinksRaw] = useState('');

  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [previews, setPreviews] = useState<ItemResult[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);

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
        setTreeError(e?.response?.data?.error || 'شجرة الأقسام ما جاتش — عاود الحمولة');
        setTreeLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const lines = useMemo(() => splitLines(linksRaw), [linksRaw]);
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
            category: selected?.slug || '',
          });
          const d = res.data || {};
          for (const r of d.results || []) all.push(r);
          if (Array.isArray(d.rejected)) rej.push(...d.rejected);
          if (typeof d.purged === 'number') purged = (purged ?? 0) + d.purged;
        } catch (e) {
          const err = e as { response?: { data?: { error?: string } }; message?: string };
          const msg = err?.response?.data?.error || err?.message || 'فشل الطلب';
          for (const l of batch) {
            const pid = pidOfLine(l) || l.slice(0, 30);
            all.push({ pid, status: 'failed', error: msg });
          }
        }
        setProgress({ done: Math.min(i + BATCH, runLines.length), total: runLines.length });
        setPreviews([...all]);
      }
      const summary = {
        parsed: runLines.length,
        rejected: rej,
        imported: all.filter((x) => x.status === 'imported').length,
        skipped: all.filter((x) => x.status === 'skipped').length,
        failed: all.filter((x) => x.status === 'failed').length,
        purged,
      };
      setSummary(summary);
    },
    [selected],
  );

  const doPreview = useCallback(async () => {
    if (!lines.length) {
      void uiAlert('لصق الروابط أولاً — سطر لكل منتوج');
      return;
    }
    setPhase('previewing');
    setPreviews([]);
    setSummary(null);
    await runBatches('preview', lines);
    setPhase('previewed');
  }, [lines, runBatches]);

  const doImport = useCallback(
    async (onlyPids?: Set<string>) => {
      const runLines = onlyPids
        ? lines.filter((l) => {
            const pid = pidOfLine(l);
            return pid && onlyPids.has(pid);
          })
        : lines;
      if (!runLines.length) {
        void uiAlert('ما كاين حتى سطر مناسب');
        return;
      }
      const catLabel = selected ? selected.path : 'other (بلا فئة)';
      const ok = await uiConfirm(
        `استيراد ${runLines.length} منتوج فـ «${catLabel}»؟\nالمكررون كيتخطّاو أوتوماتيك.`,
      );
      if (!ok) return;
      setPhase('importing');
      setPreviews([]);
      setSummary(null);
      await runBatches('commit', runLines);
      setPhase('done');
    },
    [lines, selected, runBatches],
  );

  const failedItems = useMemo(() => previews.filter((r) => r.status === 'failed'), [previews]);

  return (
    <div className="space-y-5 max-w-6xl">
      {/* رأس القسم */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold text-gray-800">📥 استيراد المنتجات من CJ</h1>
            <p className="text-sm text-gray-500 mt-1">
              لصق روابط CJ (ولا pid · UUID · <code className="bg-gray-100 px-1 rounded">pid | السعر</code>) — سطر لكل منتوج — اختار الفئة من الشجرة — عاين — استورد.
            </p>
          </div>
          <div className="text-sm bg-orange-50 border border-orange-200 text-orange-800 rounded-xl px-3 py-2">
            الفئة المختارة: <b>{selected ? `${selected.path} (${selected.slug})` : 'other — بلا فئة'}</b>
          </div>
        </div>
      </div>

      <div className="grid md:grid-cols-5 gap-5">
        {/* شجرة الأقسام */}
        <div className="md:col-span-2 bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
          <h2 className="font-bold text-gray-700 mb-2 flex items-center justify-between">
            <span>🗂️ شجرة الأقسام</span>
            <button
              type="button"
              className="text-xs font-normal text-gray-400 hover:text-gray-600 underline"
              onClick={() => setSelected(null)}
            >
              بلا فئة → other
            </button>
          </h2>
          <input
            value={treeSearch}
            onChange={(e) => setTreeSearch(e.target.value)}
            placeholder="قلب فالفروع (اسم ولا slug)…"
            className="w-full text-sm border rounded-lg px-3 py-2 mb-3 focus:outline-none focus:ring-2 focus:ring-temu-orange/40"
          />
          <div className="max-h-[420px] overflow-y-auto">
            {treeLoading ? (
              <div className="py-10 text-center text-gray-400 text-sm">جاري تحميل الشجرة…</div>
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
                <div className="py-6 text-center text-gray-400 text-sm">ما كاين حتى نتيجة</div>
              )
            ) : (
              tree.map((n) => (
                <TreeNode key={n.id} node={n} depth={0} selectedSlug={selected?.slug ?? null} onSelect={setSelected} />
              ))
            )}
          </div>
        </div>

        {/* الروابط + الأزرار */}
        <div className="md:col-span-3 space-y-5">
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-bold text-gray-700">🔗 روابط المنتوجات</h2>
              <span className="text-xs text-gray-400">{lines.length} سطر</span>
            </div>
            <textarea
              value={linksRaw}
              onChange={(e) => setLinksRaw(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder={
                'https://cjdropshipping.com/product/xxx-p-2100351.html?vid=xxxxxxxx\n2100351\n2100351 | 19.99   ← سعر يدوي يغلب معادلة التسعير\n# تعليق — سطر مرفوض بلا قراءة'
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
                🔍 معاينة
              </button>
              <button
                type="button"
                disabled={busy || !lines.length}
                onClick={() => doImport()}
                className="px-4 py-2 rounded-xl bg-temu-orange text-white text-sm font-bold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:brightness-110 transition"
              >
                🚀 استيراد {lines.length ? `(${lines.length})` : ''}
              </button>
              {failedItems.length > 0 && !busy && (
                <button
                  type="button"
                  onClick={() => doImport(new Set(failedItems.map((f) => f.pid)))}
                  className="px-4 py-2 rounded-xl bg-temu-error text-white text-sm font-bold cursor-pointer hover:brightness-110 transition"
                >
                  ♻️ عاود الفاشلين ({failedItems.length})
                </button>
              )}
            </div>
            {busy && (
              <div className="mt-3">
                <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-temu-orange transition-all"
                    style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  {phase === 'previewing' ? 'معاينة' : 'استيراد'}… {progress.done}/{progress.total}
                </p>
              </div>
            )}
          </div>

          {/* ملخص الجولة */}
          {summary && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <h2 className="font-bold text-gray-700 mb-2">📊 ملخص</h2>
              <div className="grid grid-cols-4 gap-2 text-center text-sm">
                <div className="bg-green-50 text-green-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.imported}</b>مستورد
                </div>
                <div className="bg-blue-50 text-blue-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.skipped}</b>مكرر
                </div>
                <div className="bg-red-50 text-red-700 rounded-xl py-2">
                  <b className="block text-lg">{summary.failed}</b>فاشل
                </div>
                <div className="bg-gray-50 text-gray-600 rounded-xl py-2">
                  <b className="block text-lg">{summary.rejected.length}</b>سطر مرفوض
                </div>
              </div>
              {summary.rejected.length > 0 && (
                <details className="mt-2 text-xs text-gray-500">
                  <summary className="cursor-pointer">السطور المرفوضة</summary>
                  <ul className="mt-1 space-y-0.5 list-disc list-inside">
                    {summary.rejected.slice(0, 10).map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </details>
              )}
              {phase === 'done' && summary.imported > 0 && (
                <p className="text-xs text-green-700 mt-2">
                  ✓ المنتوجات حية فالموقع (الكاش تطهّر — {summary.purged ?? 'debounced'}).
                  للمصالحة مع الماستر PG من الـ PC: <code className="bg-gray-100 px-1 rounded">node scripts/import-cj-links.mjs --drain</code>
                </p>
              )}
            </div>
          )}

          {/* البطاقات */}
          {previews.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <h2 className="font-bold text-gray-700 mb-3">
                {phase === 'previewing' || phase === 'previewed' ? '🔍 المعاينة' : '🚀 النتائج'} — {previews.length} منتوج
              </h2>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[520px] overflow-y-auto">
                {previews.map((r) => (
                  <div
                    key={r.pid}
                    className={`border rounded-xl p-3 text-sm relative ${
                      r.status === 'failed'
                        ? 'border-red-200 bg-red-50'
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
                    <div className="text-[11px] text-gray-500 mt-1 space-y-0.5">
                      {r.imagesCount !== undefined && <div>🖼️ {r.imagesCount} صور · 🎨 {r.variantsCount} variant</div>}
                      {r.status === 'imported' && <div className="text-green-700 font-bold">✓ حي — id {r.id}</div>}
                      {r.status === 'skipped' && <div className="text-blue-700">مكرر — id {r.id}</div>}
                      {r.status === 'failed' && <div className="text-red-600">✗ {r.error}</div>}
                      {r.status === 'preview' && r.cjSellPrice !== undefined && (
                        <div>CJ: ${r.cjSellPrice} · {(Number(r.weightGrams) / 1000).toFixed(2)}kg{r.video ? ' · 🎬' : ''}</div>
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

          {/* ملاحظة معمارية صغيرة */}
          <details className="text-xs text-gray-400 px-2">
            <summary className="cursor-pointer">ℹ️ كيفاش كيتنظم الاستيراد (للمهتمين)</summary>
            <ul className="mt-2 list-disc list-inside space-y-1">
              <li>المعرفات من نطاق محجوز 1,900,000,000+ — ما كيصادموش أبداً معرفات الماستر PG.</li>
              <li>الكتابة بنفس whitelist تاع d1-realtime-sync + facets/swatch محسوبة وقت الكتابة.</li>
              <li>المزامنة CJ (كل 6 ساعات) كتكمل على منتوجات النطاق — الأسعار والستوك كيتحدثو بوحدو.</li>
              <li>المصالحة مع الماستر: من الـ PC — <code>node scripts/import-cj-links.mjs --drain</code> — كيزرع الصفوف فـ PG بمعرفاتهم الحرفية.</li>
            </ul>
          </details>
        </div>
      </div>
    </div>
  );
}

export default function AdminImportPage() {
  return (
    <AdminShell title="استيراد المنتجات" subtitle="CJ روابط → الكاطالوگ حي — شجرة الأقسام + معاينة + استيراد بالدفعات">
      <ImportContent />
    </AdminShell>
  );
}
