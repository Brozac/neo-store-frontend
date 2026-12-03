// POST /api/admin/import-cj — استيراد منتوجات CJ من روابط — قسم /admin/import
// ═══════════════════════════════════════════════════════════════════════════════
// نفس عقود import-cj-links.mjs (3c55296) — نقلت للحافة باش المالك يستورد من
// لوحة التحكم مباشرة (بلا PC):
//   POST { mode: 'preview' | 'commit', lines: string[], category?: string, max?: number }
//     · preview → CJ query + mapping — بلا كتابة (بطاقات المعاينة للأدمين)
//     · commit  → + upsert D1 (d1UpsertProduct — نفس whitelist الـ watcher)
//                 · id من النطاق المحجوز 1.9e9 (صفر تصادم مع الماستر — شوف lib/import-cj.ts)
//                 · المكرر بـ cj_product_id كيتخطّى — الاستيراد المزدوج بلا ضرر
//                 · purge فوري + system_event — نفس سلوك d1-realtime-sync
//     · الجبهة كتصيفط بالدفعات (≤40/طلب) — CJ query = 1 subrequest/منتوج
//
// GET ?list=band — مسار machine-to-machine للـ PC (نفس auth الـ d1-realtime-sync:
// x-admin-password timing-safe) — الـ CLI --drain كيسحب صفوف النطاق كاملة
// باش يزرعهم فالـ PG الماستر بمعرفاتهم الحرفية (المصالحة الرسمية).
// ═══════════════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { timingSafeEqual, createHash } from 'node:crypto';
import { adminGuard } from '@/lib/admin-auth';
import { getD1, d1UpsertProduct, d1LogEvent, D1_PRODUCT_COLUMNS } from '@/lib/d1';
import { purgeEdgeCache } from '@/lib/edge-cache';
import { d1All } from '@/lib/admin-d1';
import {
  parseLinkLines,
  fetchCjProduct,
  mapProduct,
  isValidCategorySlug,
  DEFAULT_CATEGORY,
  BAND_BASE,
  BAND_MAX,
  MAX_PER_REQUEST,
  fetchCjBrowse,
  BROWSE_MAX_CATS,
  BROWSE_MAX_SIZE,
  GATE_PRESETS,
  isGatePreset,
  applyQualityGates,
  fetchCjCommentsTotal,
  buildAutoIndex,
  resolveAutoTarget,
  type AutoIndex,
  type AutoTarget,
  type CatLeafRow,
} from '@/lib/import-cj';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs'; // نفس cj-live — fetch بأمان مع timeouts

const bad = (msg: string, status = 400) => NextResponse.json({ ok: false, error: msg }, { status });

/** sha256 + timingSafeEqual — نسخة authOk من d1-realtime-sync (بلا تسريب طول/محتوى) */
function passwordAuthOk(req: Request): boolean {
  const expected = (process.env.ADMIN_PASSWORD || '').trim();
  const got = (req.headers.get('x-admin-password') || '').trim();
  if (!expected || !got) return false;
  try {
    const a = createHash('sha256').update(expected).digest();
    const b = createHash('sha256').update(got).digest();
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

interface ImportResultItem {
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
  /** Auto placement (category:'auto') — where the product lands and why. */
  target?: AutoTarget;
}

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const db = await getD1();
  if (!db) return bad('D1 binding missing', 503);

  const body = (await request.json().catch(() => null)) as
    | {
        mode?: string;
        lines?: unknown;
        category?: unknown;
        max?: unknown;
        gates?: unknown;
        autoCandidates?: unknown;
        autoFallback?: unknown;
      }
    | null;
  if (!body) return bad('invalid json body');

  const mode = String(body.mode || '').toLowerCase();
  if (mode !== 'preview' && mode !== 'commit') return bad('mode must be preview or commit');

  // Quality gates (massSync v5 layers) — 'none' keeps the legacy contract intact.
  if (!isGatePreset(body.gates ?? 'none')) return bad('gates must be premium | standard | none');
  const gates = GATE_PRESETS[(body.gates ?? 'none') as keyof typeof GATE_PRESETS];

  // الفئة: explicit slug → كتتحقق (نفس قاعدة update-category) · 'auto' → كل منتوج
  // كيمشي لبلاصتو وحدو (cj-map → keyword → fallback) · خاوية → 'other' (عقد قديم
  // باقي كيفما كان — الـ CLI والاختبارات القديمة ما كيتحركوش).
  const rawCategory = String(body.category ?? '').toLowerCase().trim();
  const autoMode = rawCategory === 'auto';
  const category = autoMode ? DEFAULT_CATEGORY : rawCategory || DEFAULT_CATEGORY;
  if (!autoMode && category !== DEFAULT_CATEGORY) {
    if (!isValidCategorySlug(category)) return bad('bad_category');
    const cat = await db.prepare('SELECT id FROM categories WHERE slug = ? LIMIT 1').bind(category).first();
    if (!cat) return bad('bad_category');
  }

  // ── catpath-fix (2026-12-03): products.category كيتكتب بالمسار الكامل ═══
  // نفس فورما الماستر (53,795 صف full-path): 'l1/l2/l3' — ماشي غير leaf.
  // الفهرس: كل الفئات (681) فسؤال واحد + ميموايزاشن — السير كيمشي فوق السلسلة
  // لحد الجذر (حرس 6 مستويات ضد الحلقات). المطابقة فالقراءة كتقبل زوج
  // الفورمات (d1-catalog categoryMatchFrag) — هاد التوحيد = نظافة بيانات.
  const catRows = await d1All(db, 'SELECT id, slug, parent_id FROM categories');
  const catIdBySlug = new Map<string, number>();
  const catSlugById = new Map<number, string>();
  const catParentById = new Map<number, number>();
  for (const r of catRows) {
    const id = Number(r.id);
    const slug = String(r.slug);
    catIdBySlug.set(slug, id);
    catSlugById.set(id, slug);
    catParentById.set(id, Number(r.parent_id ?? 0) || 0);
  }
  const pathBySlug = new Map<string, string>();
  const pathForSlug = (slug: string): string => {
    const hit = pathBySlug.get(slug);
    if (hit !== undefined) return hit;
    const chain: string[] = [];
    let cur = catIdBySlug.get(slug);
    for (let i = 0; i < 6 && cur; i++) { // الشجرة 3 مستويات — الحرس ضد الحلقات
      chain.push(catSlugById.get(cur) as string);
      cur = catParentById.get(cur);
    }
    const path = chain.reverse().join('/') || slug;
    pathBySlug.set(slug, path);
    return path;
  };

  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 400).map((l) => String(l ?? '')) : [];
  const maxReq = Math.min(Math.max(Math.trunc(Number(body.max) || MAX_PER_REQUEST), 1), MAX_PER_REQUEST);
  const { jobs, rejected } = parseLinkLines(lines, maxReq);
  if (!jobs.length) {
    return NextResponse.json({
      ok: true, mode, category: autoMode ? 'auto' : category, parsed: 0, rejected,
      results: [] as ImportResultItem[],
      note: 'No valid lines — format: CJ link / pid / UUID / "pid | price"',
    });
  }

  // ── auto-target setup (category:'auto') — index once per request ──
  // candidates: CSV slugs خياريين — كيحصرو القرار فمجموعة معروفة (تصفح فرع كامل
  // كيصيفط أوراق الفرع — كل منتوج يمشي فورقته داخل الفرع) · fallback: slug مضمون
  // (ورقة/فرع التصفح، ولا 'other' للروابط). الجميع كيتحقق من categories فسؤال واحد.
  let autoIndex: AutoIndex | null = null;
  let autoCandidates: Set<string> | null = null;
  let autoFallback = '';
  let autoFallbackName = '';
  if (autoMode) {
    const cands = String(body.autoCandidates ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && isValidCategorySlug(s));
    const fb = String(body.autoFallback ?? '').toLowerCase().trim();
    if (fb && !isValidCategorySlug(fb)) return bad('bad_category');
    const slugs = [...new Set([...cands, ...(fb ? [fb] : [])])].slice(0, 41);
    if (slugs.length) {
      const found = await d1All(
        db,
        `SELECT slug, name FROM categories WHERE slug IN (${slugs.map(() => '?').join(',')})`,
        slugs,
      );
      const nameBySlug = new Map(found.map((r) => [String(r.slug), String(r.name)]));
      const missing = slugs.filter((s) => !nameBySlug.has(s));
      if (missing.length) return bad('bad_category');
      if (cands.length) {
        autoCandidates = new Set(cands);
        autoFallback = fb;
        autoFallbackName = fb ? (nameBySlug.get(fb) ?? 'Other') : '';
      } else if (fb) {
        // fallback وحدو — يبقى slug مضمون بلا تقييد القرار
        autoFallback = fb;
        autoFallbackName = nameBySlug.get(fb) ?? 'Other';
      }
    }
    const leafRows = (await d1All(
      db,
      `SELECT c.slug AS slug, c.name AS name, c.cj_category_id AS cjCategoryId,
              p.name AS parentName, p.slug AS parentSlug, gp.name AS gpName
         FROM categories c
         LEFT JOIN categories p ON c.parent_id = p.id
         LEFT JOIN categories gp ON p.parent_id = gp.id
        WHERE c.cj_category_id IS NOT NULL`,
    )) as unknown as CatLeafRow[];
    autoIndex = buildAutoIndex(leafRows);
  }

  // المكررون بالـ cj_product_id — سؤال واحد على الدفعة كاملة (سقف 40 < حد D1 params)
  const pids = jobs.map((j) => j.pid);
  const existingRows = await d1All(
    db,
    `SELECT id, cj_product_id FROM products WHERE cj_product_id IN (${pids.map(() => '?').join(',')})`,
    pids,
  );
  const existingByPid = new Map<string, number>();
  for (const r of existingRows) {
    if (r.cj_product_id != null) existingByPid.set(String(r.cj_product_id), Number(r.id));
  }

  // تخصيص النطاق المحجوز — سؤال واحد للطلب (الاستيراد فردي/بالجلسة — التزامن نادر،
  // والتصادم كيفشل بـ UNIQUE واضح — بلا حاجة لقفل).
  const bandRow = await db
    .prepare(`SELECT COALESCE(MAX(id), ${BAND_BASE - 1}) + 1 AS n FROM products WHERE id >= ? AND id <= ?`)
    .bind(BAND_BASE, BAND_MAX)
    .first<{ n: number }>();
  let nextId = Math.trunc(Number(bandRow?.n ?? BAND_BASE)) || BAND_BASE;
  if (nextId < BAND_BASE || nextId > BAND_MAX) nextId = BAND_BASE;

  const results: ImportResultItem[] = [];
  const insertedIds: number[] = [];
  const autoMethods = { cjMap: 0, keyword: 0, fallback: 0 };
  let failed = 0;

  for (const job of jobs) {
    const existing = existingByPid.get(job.pid);
    if (existing !== undefined) {
      results.push({ pid: job.pid, status: 'skipped', id: existing, reason: 'already imported (cj_product_id)' });
      continue;
    }
    const fetched = await fetchCjProduct(job.pid);
    if (!fetched.ok) {
      failed++;
      results.push({ pid: job.pid, status: 'failed', error: fetched.error });
      continue;
    }
    // Quality gates first — rejected products never reach mapping/writing.
    // Reviews precheck is a free CJ call (0 points); unverifiable → fail-open.
    if (gates.minComments > 0) {
      const total = await fetchCjCommentsTotal(job.pid);
      if (total !== null && total < gates.minComments) {
        results.push({ pid: job.pid, status: 'gated', reason: 'no_reviews' });
        continue;
      }
    }
    const gateReason = applyQualityGates(fetched.product, gates);
    if (gateReason) {
      results.push({ pid: job.pid, status: 'gated', reason: gateReason });
      continue;
    }
    let mapped;
    let target: AutoTarget | null = null;
    try {
      if (autoMode && autoIndex) {
        target = resolveAutoTarget(fetched.product, autoIndex, {
          candidates: autoCandidates ?? undefined,
          fallback: autoFallback || undefined,
          fallbackName: autoFallbackName || undefined,
        });
        if (target.method === 'cj-map') autoMethods.cjMap++;
        else if (target.method === 'keyword') autoMethods.keyword++;
        else autoMethods.fallback++;
      }
      // catpath-fix: الكتابة بالمسار الكامل — الـ target كيشيل path باش الـ UI
      // والاختبارات يتأكدو على القيمة المخزونة بالضبط
      const targetPath = target ? pathForSlug(target.slug) : '';
      if (target) target = { ...target, path: targetPath || target.slug };
      mapped = mapProduct(fetched.product, {
        vid: job.vid,
        priceOverride: job.priceOverride,
        category: autoMode
          ? (target ? (pathForSlug(target.slug) || target.slug) : DEFAULT_CATEGORY)
          : (pathForSlug(category) || category),
      });
    } catch (e) {
      failed++;
      results.push({ pid: job.pid, status: 'failed', error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (mode === 'preview') {
      results.push({ pid: job.pid, status: 'preview', ...(target ? { target } : {}), ...mapped.preview });
      continue;
    }
    try {
      const id = nextId++;
      await d1UpsertProduct(db, { ...mapped.row, id });
      insertedIds.push(id);
      results.push({
        pid: job.pid, status: 'imported', id,
        ...(target ? { target } : {}),
        title: mapped.preview.title, price: mapped.preview.price, image: mapped.preview.image,
        imagesCount: mapped.preview.imagesCount, variantsCount: mapped.preview.variantsCount,
      });
    } catch (e) {
      failed++;
      results.push({
        pid: job.pid, status: 'failed',
        error: `Write failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  // purge + سجل النظام — نفس سلوك d1-realtime-sync (fail-open)
  let purged: number | null = null;
  if (mode === 'commit' && insertedIds.length) {
    try {
      const p = await purgeEdgeCache(insertedIds);
      purged = p.purged;
    } catch {
      purged = null; // TTL (60-600s) هو شبكة الأمان
    }
    await d1LogEvent(db, 'ADMIN_IMPORT_CJ', {
      count: insertedIds.length,
      ids: insertedIds.slice(0, 25),
      category: autoMode ? 'auto' : category,
      ...(autoMode ? { autoMethods } : {}),
      band: BAND_BASE,
    });
  }

  return NextResponse.json({
    ok: true,
    mode,
    category: autoMode ? 'auto' : category,
    categoryMode: autoMode ? 'auto' : 'manual',
    ...(autoMode ? { autoMethods } : {}),
    parsed: jobs.length,
    rejected,
    inserted: insertedIds.length,
    failed,
    purged,
    results,
  });
}

/** GET ?list=cjcats | ?list=page — admin browse (session cookie) · ?list=band | ?count=band — PC CLI (x-admin-password) */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const wantList = url.searchParams.get('list');
  const wantCount = url.searchParams.get('count');

  // ── machine-to-machine band contract (unchanged) — PC CLI drain ──
  if (wantList === 'band' || wantCount === 'band') {
    if (!passwordAuthOk(request)) return bad('Unauthorized', 401);

    const db = await getD1();
    if (!db) return bad('D1 binding missing', 503);

    if (wantCount === 'band') {
      const r = await db
        .prepare('SELECT COUNT(*) AS n FROM products WHERE id >= ? AND id <= ?')
        .bind(BAND_BASE, BAND_MAX)
        .first<{ n: number }>();
      return NextResponse.json({ ok: true, band: [BAND_BASE, BAND_MAX], count: Number(r?.n ?? 0) });
    }

    const rows = await d1All(
      db,
      `SELECT ${D1_PRODUCT_COLUMNS.join(', ')} FROM products WHERE id >= ? AND id <= ? ORDER BY id ASC LIMIT 500`,
      [BAND_BASE, BAND_MAX],
    );
    return NextResponse.json({ ok: true, band: [BAND_BASE, BAND_MAX], count: rows.length, rows });
  }

  // ── admin browse (session guard, same as search-products) ──
  const denied = await adminGuard(request);
  if (denied) return denied;

  const db = await getD1();
  if (!db) return bad('D1 binding missing', 503);

  // Source tree: every category leaf that carries a CJ id (578 today) + parent chain names.
  if (wantList === 'cjcats') {
    const rows = await d1All(
      db,
      `SELECT c.id, c.name, c.slug, c.level, c.parent_id AS parentId, c.cj_category_id AS cjCategoryId,
              p.name AS parentName, p.slug AS parentSlug, gp.name AS gpName
         FROM categories c
         LEFT JOIN categories p ON c.parent_id = p.id
         LEFT JOIN categories gp ON p.parent_id = gp.id
        WHERE c.cj_category_id IS NOT NULL
        ORDER BY gp.name, p.name, c.name`,
    );
    return NextResponse.json({ ok: true, categories: rows, count: rows.length });
  }

  // Browse one page of CJ products for up to 10 leaf categories (listV2 = 50pt/request).
  if (wantList === 'page') {
    const cats = (url.searchParams.get('cats') || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9A-Za-z-]{6,40}$/.test(s))
      .slice(0, BROWSE_MAX_CATS);
    if (!cats.length) return bad('cats required — at least one CJ leaf category id (max 10)');

    const clamp = (raw: string | null, lo: number, hi: number, dflt: number) => {
      const n = Math.trunc(Number(raw));
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
    };
    const numF = (raw: string | null, hi: number) => {
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.min(hi, n) : 0;
    };
    const rawOrder = Math.trunc(Number(url.searchParams.get('orderBy')));
    const orderBy = rawOrder >= 0 && rawOrder <= 4 ? rawOrder : 1; // default: listing count desc

    try {
      const r = await fetchCjBrowse({
        cats,
        page: clamp(url.searchParams.get('page'), 1, 300, 1),
        size: clamp(url.searchParams.get('size'), 5, BROWSE_MAX_SIZE, 24),
        verified: url.searchParams.get('verified') === '1',
        minListed: clamp(url.searchParams.get('minListed'), 0, 1_000_000, 0),
        minStock: clamp(url.searchParams.get('minStock'), 0, 1_000_000, 0),
        maxDays: clamp(url.searchParams.get('maxDays'), 0, 90, 0),
        minPrice: numF(url.searchParams.get('minPrice'), 10_000),
        maxPrice: numF(url.searchParams.get('maxPrice'), 10_000),
        orderBy,
      });
      return NextResponse.json({ ok: true, ...r });
    } catch (e) {
      return bad(`CJ browse failed: ${e instanceof Error ? e.message : String(e)}`, 502);
    }
  }

  return bad('use ?list=cjcats | ?list=page (session) or ?list=band | ?count=band (password)');
}
