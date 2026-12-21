// lib/import-cj.ts — محرك استيراد CJ من روابط (server-only) — قلب قسم /admin/import
// ═══════════════════════════════════════════════════════════════════════════════
// نفس عقد scripts/import-cj-links.mjs (3c55296) منقول للحافة حرفياً:
//   · parseLine: رابط CJ / pid رقمي / UUID / "pid | سعر يدوي" / # تعليق
//   · mapping: نفس عقد sync-single-product القديم (e7aa44a ← 74de5a5) على سكيما D1
//   · pricing v3.1: calculateSellingPrice من lib/cf-cj (نفس المعادلة حرفياً)
//   · facets/swatch: shapeProductRow (lib/d1.ts) كيحسبهم أوتوماتيك من variants
//
// 🎯 نطاق المعرفات المحجوز (BAND) — الدرس الموثق فـ sync-categories (501):
//   الاستيراد من الـ Worker بلا ما يمس الماستر كيولّد معرفات مستقلة → تصادم عند
//   السينك. الحل هنا: id من 1,900,000,000–1,999,999,999 — الماستر (~54k) ما
//   كيوصلش ليه أبداً، والحدود المعتمدة كلها كتزق:
//     · delete-product/[id] كيقبل id ≤ 2,000,000,000 ✓ (الحذف من الأدمين خدام)
//     · d1-realtime-sync / shapeProductRow كيقبلو id ≤ 2,147,483,647 ✓
//   المصالحة مع الماستر: GET /api/admin/import-cj?list=band (x-admin-password)
//   → الـ PC كيسحب الصفوف ويزرعهم فالـ PG بمعرفاتهم الحرفية (--drain فالـ CLI).
// ═══════════════════════════════════════════════════════════════════════════════
import 'server-only';
import {
  asRec,
  asArr,
  asStr,
  parseMaxNumber,
  parseJsonArray,
  normalizeUrl,
  sanitizeDescription,
  calculateSellingPrice,
  parseImageList,
  cjFetch,
  fetchCjReviews,
} from './cf-cj';
import { applyVariantRetails } from './variant-pricing';

export const BAND_BASE = 1_900_000_000;
export const BAND_MAX = 1_999_999_999;
/** سقف المنتوجات فالطلب الواحد — الجبهة كتصيفط بالدفعات (CJ query = 1 subrequest/منتوج) */
export const MAX_PER_REQUEST = 40;
export const DEFAULT_CATEGORY = 'other';

export interface ImportJob {
  pid: string;
  vid: string | null;
  priceOverride: number | null;
}

export interface ParsedLinks {
  jobs: ImportJob[];
  rejected: string[];
}

/**
 * سطر واحد → job. نفس عقد import-cj-links.mjs حرفياً:
 *   https://cjdropshipping.com/product/xxx-p-2100351.html?vid=xxxxxxxx
 *   2100351 · UUID · "2100351 | 19.99" (سعر يدوي يغلب معادلة التسعير)
 *   # تعليق / سطر خاوي → null
 */
export function parseLine(lineRaw: string): ImportJob | { error: string } | null {
  const line = String(lineRaw ?? '').trim();
  const [leftRaw, ...rest] = line.split('|');
  const priceOverride = rest.length ? Number(rest.join('|').trim()) : null;
  const left = leftRaw.trim();
  if (!left || left.startsWith('#')) return null;
  let pid: string | null = null;
  let vid: string | null = null;
  const bare = left.match(/^(\d{6,25})$/);
  const uuid = left.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (bare) pid = bare[1];
  else if (uuid) pid = uuid[1];
  else {
    const m = left.match(/p-(\d{6,25})/i);
    if (m) pid = m[1];
  }
  if (!bare && !uuid) {
    const v = left.match(/[?&]vid=([A-Za-z0-9_-]+)/);
    if (v) vid = v[1];
  }
  if (!pid) return { error: `Unrecognized line: ${left.slice(0, 80)}` };
  if (priceOverride !== null && (!Number.isFinite(priceOverride) || priceOverride <= 0)) {
    return { error: `Invalid price in line: ${left.slice(0, 60)}` };
  }
  return {
    pid,
    vid,
    priceOverride: Number.isFinite(priceOverride) ? priceOverride : null,
  };
}

/** قائمة سطور → jobs (dedup بـ pid) + سطور المرفوضة — سقف max (dedup قبل السقف) */
export function parseLinkLines(rawLines: string[], max: number = MAX_PER_REQUEST): ParsedLinks {
  const seen = new Set<string>();
  const jobs: ImportJob[] = [];
  const rejected: string[] = [];
  for (const raw of rawLines ?? []) {
    const parsed = parseLine(String(raw ?? ''));
    if (!parsed) continue;
    if ('error' in parsed) {
      rejected.push(parsed.error);
      continue;
    }
    if (seen.has(parsed.pid)) continue;
    seen.add(parsed.pid);
    if (jobs.length >= Math.max(1, Math.trunc(max))) {
      rejected.push(`Request cap (${max}) reached — line deferred: ${parsed.pid}`);
      continue;
    }
    jobs.push(parsed);
  }
  return { jobs, rejected };
}

// ─── variants slim — نفس VARIANT_KEEP_KEYS تاع الـ CLI (5 مفاتيح، سقف 100) ───
// [F107] retailPrice (رقم) كيتزاد وقت mapping — ما كيتقراش من CJ
type SlimVariant = Record<string, string | number>;

const VARIANT_KEEP_KEYS = ['vid', 'variantKey', 'variantImage', 'variantNameEn', 'variantSellPrice'] as const;

function slimVariants(raw: unknown, max = 100): SlimVariant[] {
  const out: SlimVariant[] = [];
  for (const item of asArr(raw).slice(0, max)) {
    const rec = asRec(item);
    const slim: Record<string, string | number> = {};
    let kept = 0;
    for (const key of VARIANT_KEEP_KEYS) {
      const v = rec[key];
      if (v !== undefined && v !== null && v !== '') {
        slim[key] = String(v);
        kept++;
      }
    }
    if (kept === 0) continue;
    if (slim.vid === undefined && slim.variantKey === undefined) continue;
    out.push(slim);
  }
  return out;
}

/** CJ /product/query → المنتوج الخام (الخطأ برسالة إنجليزية — المالك كيشوفها فالأدمين) */
export async function fetchCjProduct(
  pid: string,
): Promise<{ ok: true; product: Record<string, unknown> } | { ok: false; error: string }> {
  let env: { code?: number; data?: unknown } | null = null;
  try {
    const r = await cjFetch('/product/query', { query: { pid }, timeoutMs: 20000 });
    env = (r.data as { code?: number; data?: unknown } | null) ?? null;
  } catch (e) {
    return { ok: false, error: `CJ call failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!env || env.code !== 200) {
    return { ok: false, error: `Not found in CJ (code=${env?.code ?? '?'})` };
  }
  const p = asRec(env.data);
  if (!asStr(p.pid)) return { ok: false, error: 'CJ returned a product without pid' };
  return { ok: true, product: p };
}

export interface MappedProduct {
  row: Record<string, unknown>;
  preview: {
    title: string;
    price: number;
    image: string;
    imagesCount: number;
    variantsCount: number;
    colors: string[];
    sizes: string[];
    video: boolean;
    weightGrams: number;
    cjSellPrice: number;
    material: string;
  };
}

/**
 * mapping — نفس عقد sync-single-product القديم على السكيما الحالية.
 * الكاتب (shapeProductRow) كيحسب facets/swatch من variants أوتوماتيك — ما كنصيفطش هنا.
 * كيرمي Error برسالة دارجة كيتعرض فالأدمين (منتوج بلا عنوان/صورة · سعر ما تحسبش).
 */
export function mapProduct(
  p: Record<string, unknown>,
  opts: { vid: string | null; priceOverride: number | null; category: string },
): MappedProduct {
  const clean = (s: unknown) => asStr(s).replace(/\x00/g, '');
  const variants = slimVariants(p.variants);
  const sel =
    (opts.vid && variants.find((v) => String(v.vid) === opts.vid)) ||
    variants.find((v) => Number(v.variantSellPrice) > 0) ||
    null;
  // 💰 [F108 margin-guard] anchor التسعير = أكبر كلفة (نفس anchor price-sync وCJ
  // sellPrice range). قبل هاد الإصلاح الاستيراد كان كيحسب السعر من الفاريانت
  // المختار (غالباً الأرخص) — الفاريانت الأغلى كان يطلع retail = سعر المنتج
  // أقل من كلفته (خسارة مضمونة عند بيعه — 250 حالة حية، أسوأها كلفة $408 بسعر
  // $9.99). Math.max هنا كيضمن الهامش على كل الفاريانتات.
  const selCost = sel ? Number(sel.variantSellPrice) : 0;
  const maxVariantCost = variants.reduce(
    (m, v) => Math.max(m, Number(v.variantSellPrice) || 0),
    0,
  );
  const basePrice = Math.max(parseMaxNumber(p.sellPrice), maxVariantCost, selCost);
  const weightGrams = parseMaxNumber(p.productWeight);
  const price = opts.priceOverride ?? calculateSellingPrice(basePrice, weightGrams).safePrice;
  // الصور — normalizeUrl (http فقط) + parseJsonArray (productImage كيجي أحياناً
  // JSON-array string من CJ — درس حي من الاختبار: image_url كيتبوظ بلا هاد التطهير)
  const seenImg = new Set<string>();
  const images = [normalizeUrl(p.productImage), ...parseJsonArray(p.productImageSet).map((u) => normalizeUrl(u))]
    .filter((u): u is string => !!u)
    .filter((u) => (seenImg.has(u) ? false : (seenImg.add(u), true)))
    .slice(0, 10);
  const imageUrl = images[0] || '';
  // الألوان/المقاسات من variantKey ("Color-Size" — قبل آخر dash) — نفس دلالات buildFacets
  const colors = Array.from(
    new Set(
      variants
        .map((v) => {
          const vk = String(v.variantKey ?? '');
          const dash = vk.lastIndexOf('-');
          return (dash === -1 ? vk : vk.slice(0, dash)).replace(/\|/g, '').trim();
        })
        .filter(Boolean),
    ),
  ).slice(0, 30);
  const sizes = Array.from(
    new Set(
      variants
        .map((v) => {
          const vk = String(v.variantKey ?? '');
          const dash = vk.lastIndexOf('-');
          return (dash === -1 ? '' : vk.slice(dash + 1)).replace(/\|/g, '').trim();
        })
        .filter(Boolean),
    ),
  ).slice(0, 30);

  const title = clean(p.productNameEn ?? p.productName ?? 'Product').slice(0, 300);
  if (!title.trim()) throw new Error('Product has no title');
  if (!imageUrl) throw new Error('Product has no image');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price could not be computed');

  // 💰 [F107] سعر لكل فاريانت — retailPrice كيتكتب وقت الاستيراد (نفس سياسة
  // backfill 2026-12-20 حرفياً: k = price/max_cost · ceil99 بأعداد صحيحة ·
  // أرضية 9.99 · الفاريانت الأغلى = سعر المنتج بالضبط). حارس النقطة العمياء:
  // إلا خرج حتى فاريانت بلا retailPrice > 0 الاستيراد كيرفض — ما كاين ما كيتزل.
  applyVariantRetails(variants, price);
  if (variants.length && variants.some((v) => !(Number(v.retailPrice) > 0))) {
    throw new Error('Variant retail price could not be computed');
  }

  const row: Record<string, unknown> = {
    title,
    description: sanitizeDescription(p.description ?? ''),
    price,
    original_price: null,
    image_url: imageUrl.slice(0, 1000),
    images: JSON.stringify(images),
    variants: JSON.stringify(variants),
    colors: JSON.stringify(colors),
    sizes: JSON.stringify(sizes),
    patterns: JSON.stringify([]),
    colour_names: JSON.stringify(colors),
    size_names: JSON.stringify(sizes),
    pattern: null,
    origin: null,
    composition: null,
    category: opts.category,
    video_url: p.productVideo ? clean(p.productVideo).slice(0, 600) : null,
    material: clean(p.materialNameEn ?? '').slice(0, 200),
    stock_status: 1,
    sort_order: 0,
    sales_count: 0,
    cj_product_id: String(p.pid),
    is_sourced: 1,
    seo_title: null,
    seo_meta_description: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  return {
    row,
    preview: {
      title,
      price,
      image: imageUrl,
      imagesCount: images.length,
      variantsCount: variants.length,
      colors,
      sizes,
      video: Boolean(p.productVideo),
      weightGrams,
      cjSellPrice: basePrice,
      material: clean(p.materialNameEn ?? '').slice(0, 80),
    },
  };
}

/** slug صالح للكتابة فـ products.category — نفس قاعدة adminSetProductCategory */
export function isValidCategorySlug(slug: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(slug);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Browse CJ by category (no links) — direct sourcing like the massSync engine.
// Source of category ids: the site's own D1 tree (categories.cj_category_id on the
// 578 leaves) — same tree the owner manages, zero extra CJ points for the tree.
// listV2 = 50pt/request — owner-triggered only, ≤10 leaves per request (live-tested:
// comma-join + orderBy/sort/verifiedWarehouse/startSellPrice/endSellPrice/
// startWarehouseInventory all accepted, code 200).
// ═══════════════════════════════════════════════════════════════════════════════

export const BROWSE_MAX_CATS = 10;
export const BROWSE_MAX_SIZE = 40;

export interface BrowseParams {
  cats: string[];
  page: number;
  size: number;
  verified: boolean;
  minListed: number;
  minStock: number;
  maxDays: number;
  minPrice: number;
  maxPrice: number;
  orderBy: number; // listV2: 0 best match · 1 listing count · 2 sell price · 3 create · 4 inventory
  /** 🆕 2026-12-14 — listV2 productFlag (official CJ docs): 0 trending · 1 new ·
   *  2 video · 3 slow-moving. Omit for the legacy unfiltered browse. Live-tested
   *  2026-12-14 (code 200, 6000 records) — trending radar backbone. */
  flag?: number;
}

export interface BrowseItem {
  pid: string;
  title: string;
  image: string;
  cost: number; // CJ cost (max of the range string) — owner-facing, never customer-facing
  estPrice: number; // v3.1 estimate @500g (real freight lands at review/commit)
  listedNum: number;
  deliveryCycle: string;
  isVideo: boolean;
  inventory: number;
  supplierName: string;
  verified: boolean;
  categoryId: string;
}

export async function fetchCjBrowse(prm: BrowseParams): Promise<{
  items: BrowseItem[];
  total: number;
  page: number;
  size: number;
  hasMore: boolean;
}> {
  const query: Record<string, string | number | undefined> = {
    page: prm.page,
    size: prm.size,
    orderBy: prm.orderBy,
    sort: 'desc',
  };
  // Trending radar: no category filter → global feed (lv3categoryList omitted).
  if (prm.cats.length) query.lv3categoryList = prm.cats.join(',');
  if (prm.flag !== undefined) query.productFlag = prm.flag;
  if (prm.verified) query.verifiedWarehouse = 1;
  if (prm.minStock > 0) query.startWarehouseInventory = prm.minStock;
  if (prm.minPrice > 0) query.startSellPrice = prm.minPrice;
  if (prm.maxPrice > 0) query.endSellPrice = prm.maxPrice;

  let env: { code?: number; message?: string; data?: unknown } | null = null;
  try {
    const r = await cjFetch('/product/listV2', { query, timeoutMs: 20000 });
    env = (r.data as { code?: number; message?: string; data?: unknown } | null) ?? null;
  } catch (e) {
    throw new Error(`CJ browse call failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!env || (env.code !== 200 && env.code !== 0)) {
    throw new Error(`CJ rejected the browse (code=${env?.code ?? '?'})`);
  }
  const d = asRec(env.data);
  const groups = asArr(d.content);
  // Same shape as the public bridge: content[i] = { productList, ... } (flat-shape tolerated)
  const raw = groups.flatMap((g) => {
    const gr = asRec(g);
    if (Array.isArray(gr.productList)) return gr.productList;
    return gr.id || gr.pid || gr.nameEn ? [g] : [];
  });
  const total = parseInt(String(d.totalRecords ?? ''), 10) || 0;

  const items: BrowseItem[] = raw
    .map((r0) => {
      const p = asRec(r0);
      const cost = parseMaxNumber(p.sellPrice);
      return {
        pid: String(p.id || p.pid || ''),
        title: asStr(p.nameEn || p.productNameEn || '').slice(0, 200),
        image: normalizeUrl(p.bigImage) || normalizeUrl(p.productImage) || '',
        cost,
        estPrice: calculateSellingPrice(cost, 500).safePrice,
        listedNum: parseInt(String(p.listedNum ?? ''), 10) || 0,
        deliveryCycle: asStr(p.deliveryCycle || ''),
        isVideo: Boolean(p.isVideo),
        inventory:
          parseInt(String(p.totalVerifiedInventory ?? p.warehouseInventoryNum ?? ''), 10) || 0,
        supplierName: asStr(p.supplierName || '').slice(0, 80),
        verified: parseInt(String(p.verifiedWarehouse ?? ''), 10) === 1,
        categoryId: asStr(p.categoryId || ''),
      };
    })
    .filter((it) => it.pid)
    // Free post-filters (listV2 has no minListedNum / maxDelivery server params) —
    // fail-open on unknown values, same philosophy as massSync v2 post-filters.
    .filter((it) => (prm.minListed > 0 && it.listedNum > 0 ? it.listedNum >= prm.minListed : true))
    .filter((it) => {
      if (prm.maxDays <= 0 || !it.deliveryCycle) return true;
      const days = it.deliveryCycle
        .split('-')
        .map((x) => parseFloat(x))
        .filter(Number.isFinite);
      return !(days.length && Math.max(...days) > prm.maxDays);
    });

  return {
    items,
    total,
    page: prm.page,
    size: prm.size,
    hasMore: prm.page * prm.size < Math.min(total, 6000) && raw.length >= prm.size,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// Quality gates — massSync v5 layers (L1 supplier / L3 premium / reviews) ported
// to the edge, applied on /product/query detail fields at preview & commit time.
// Unknown values fail-open (manual owner flow — every card is reviewed by a human).
// ═══════════════════════════════════════════════════════════════════════════════

export interface GateChecks {
  minCost: number; // CJ cost floor ($)
  minDescLen: number; // sanitized description length
  minImages: number; // gallery images (no variant images)
  rejectUnsold: boolean; // CJ "isUnsold" = slow-mover flag
  maxDisputeRate: number; // supplier quality dispute rate (0.02 = 2%)
  minLogisticScore: number;
  minServiceScore: number;
  excludeMajorMarkets: boolean; // supplier excludes US/GB/FR
  minComments: number; // reviews precheck (free endpoint) — 0 = off
}

export const GATE_PRESETS = {
  premium: {
    minCost: 2.5,
    minDescLen: 300,
    minImages: 3,
    rejectUnsold: true,
    maxDisputeRate: 0.02,
    minLogisticScore: 4.0,
    minServiceScore: 4.0,
    excludeMajorMarkets: true,
    minComments: 1,
  },
  standard: {
    minCost: 1.0,
    minDescLen: 100,
    minImages: 2,
    rejectUnsold: true,
    maxDisputeRate: 0,
    minLogisticScore: 0,
    minServiceScore: 0,
    excludeMajorMarkets: false,
    minComments: 0,
  },
  none: {
    minCost: 0,
    minDescLen: 0,
    minImages: 0,
    rejectUnsold: false,
    maxDisputeRate: 0,
    minLogisticScore: 0,
    minServiceScore: 0,
    excludeMajorMarkets: false,
    minComments: 0,
  },
} as const satisfies Record<string, GateChecks>;

export type GatePresetName = keyof typeof GATE_PRESETS;

export function isGatePreset(v: unknown): v is GatePresetName {
  return v === 'premium' || v === 'standard' || v === 'none';
}

/** Detail-level gates — returns a machine rejection reason, or null when the product passes. */
export function applyQualityGates(p: Record<string, unknown>, g: GateChecks): string | null {
  if (g.minCost > 0) {
    const cost = parseMaxNumber(p.sellPrice);
    if (cost > 0 && cost < g.minCost) return 'cost_below_floor';
  }
  if (g.rejectUnsold && (String(p.isUnsold ?? '') === '1' || String(p.isUnsoldVariant ?? '') === '1')) {
    return 'unsold_product';
  }
  if (g.minDescLen > 0 && sanitizeDescription(p.description).length < g.minDescLen) {
    return 'description_thin';
  }
  if (g.minImages > 0 && parseImageList(p, { includeVariantImages: false }).length < g.minImages) {
    return 'too_few_images';
  }
  if (g.maxDisputeRate > 0) {
    const dr = parseFloat(String(p.qualityDisputeRate ?? ''));
    if (Number.isFinite(dr) && dr > g.maxDisputeRate) return 'supplier_dispute_high';
  }
  if (g.minLogisticScore > 0) {
    const ls = parseFloat(String(p.logisticScore ?? ''));
    if (Number.isFinite(ls) && ls > 0 && ls < g.minLogisticScore) return 'supplier_logistic_low';
  }
  if (g.minServiceScore > 0) {
    const ss = parseFloat(String(p.serviceScore ?? ''));
    if (Number.isFinite(ss) && ss > 0 && ss < g.minServiceScore) return 'supplier_service_low';
  }
  if (g.excludeMajorMarkets) {
    const ex = asArr(p.excludeCountries).map((x) => String(x).toUpperCase());
    if (ex.includes('US') || ex.includes('GB') || ex.includes('FR')) return 'excluded_major_market';
  }
  return null;
}

/** Free reviews precheck (/product/productComments = 0 points) — null = unverifiable → fail-open. */
export async function fetchCjCommentsTotal(pid: string): Promise<number | null> {
  try {
    const r = await fetchCjReviews(pid, { page: 1, size: 1 });
    const t = parseInt(String((r as { total?: unknown }).total ?? ''), 10);
    return Number.isFinite(t) && t >= 0 ? t : null;
  } catch {
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Auto target category — owner directive 3 Dec: imported products land in their
// own place with zero manual picking ("Target category ديرها اوتومتيكيا").
// Three deterministic signals, best-first, all measured — nothing guessed:
//   1. cj-map   — CJ /product/query detail carries categoryId (live-probed 3 Dec:
//                 "0DC4DF6F-4EC5-47DF-B20D-863ADF69319F" — the SAME UUID space as
//                 categories.cj_category_id) → exact join to the site leaf.
//                 Confidence 1 — this is the authoritative signal.
//   2. keyword  — title + CJ categoryName chain ("Women's Clothing > Accessories >
//                 Scarves & Wraps", live-probed same day) scored against the site
//                 tree: leaf token ×3 · parent ×2 · grandparent ×1 · full-name
//                 phrase bonus +4 · tiny alias map. Conservative acceptance: best
//                 ≥ 4 pts AND strictly above the runner-up — a misfiled product
//                 looks worse on the storefront than Other.
//   3. fallback — an explicit slug (browse: the browsed leaf/branch; links flow:
//                 'other'). Always a validated slug, never a guess.
// The index is built once per request from the same D1 tree the owner manages
// (578 leaves with cj_category_id) — zero extra CJ points for categorization.
// ═══════════════════════════════════════════════════════════════════════════════

export interface CatLeafRow {
  slug: string;
  name: string;
  cjCategoryId: string | null;
  parentName: string | null;
  parentSlug: string | null;
  gpName: string | null;
}

export type AutoMethod = 'cj-map' | 'keyword' | 'fallback';

export interface AutoTarget {
  slug: string;
  name: string;
  method: AutoMethod;
  confidence: number; // 0..1 — display-only (placement decision is method + slug)
  /** catpath-fix — المسار الكامل المخزون ف products.category ('l1/l2/l3') — كيتزاد من الـ route */
  path?: string;
}

export interface AutoIndex {
  byCjId: Map<string, CatLeafRow>;
  leaves: Array<{ row: CatLeafRow; weights: Map<string, number>; phrase: string }>;
}

const AUTO_STOP_TOKENS = new Set(['the', 'and', 'for', 'with', 'new', 'set', 'pack', 'of', 'or', 'in', 'on']);
/** Tiny, safe alias map — product-token → leaf-token (stemmed). Never invents categories. */
const AUTO_ALIAS: Record<string, string> = {
  cover: 'case',
  covers: 'case',
  jewellery: 'jewelry',
  television: 'tv',
  tvs: 'tv',
};

/** Light deterministic stem: possessive + plural endings. Same function both sides of the match. */
function autoStem(t: string): string {
  let s = t.toLowerCase().replace(/'s$/, '');
  if (s.length > 4 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}

function autoTokens(text: string): string[] {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !AUTO_STOP_TOKENS.has(t))
    .map((t) => AUTO_ALIAS[autoStem(t)] ?? autoStem(t));
}

export function buildAutoIndex(rows: CatLeafRow[]): AutoIndex {
  const byCjId = new Map<string, CatLeafRow>();
  const leaves: AutoIndex['leaves'] = [];
  for (const row of rows) {
    if (row.cjCategoryId) byCjId.set(row.cjCategoryId.trim().toUpperCase(), row);
    const weights = new Map<string, number>();
    const bump = (text: string | null, w: number) => {
      if (!text) return;
      for (const t of autoTokens(text)) weights.set(t, Math.max(weights.get(t) ?? 0, w));
    };
    bump(row.name, 3);
    bump(row.parentName, 2);
    bump(row.gpName, 1);
    // Full leaf-name phrase ("scarves wraps") — strong containment signal.
    const nameTokens = autoTokens(row.name);
    const phrase = nameTokens.length >= 2 ? nameTokens.join(' ') : '';
    leaves.push({ row, weights, phrase });
  }
  return { byCjId, leaves };
}

/** Resolve where one CJ product belongs on the site — see the section header for the pipeline. */
export function resolveAutoTarget(
  p: Record<string, unknown>,
  idx: AutoIndex,
  opts: { candidates?: Set<string>; fallback?: string; fallbackName?: string } = {},
): AutoTarget {
  // 1) cj-map — exact join on the CJ leaf UUID (both sides live-probed 3 Dec).
  const cjId = asStr(p.categoryId).trim().toUpperCase();
  const hit = cjId ? idx.byCjId.get(cjId) : undefined;
  if (hit && (!opts.candidates || opts.candidates.has(hit.slug))) {
    return { slug: hit.slug, name: hit.name, method: 'cj-map', confidence: 1 };
  }

  // 2) keyword — title + CJ category chain vs the site tree.
  const title = asStr(p.productNameEn ?? p.productName ?? '');
  const cjChain = asStr(p.categoryName ?? '').replace(/>/g, ' ');
  const text = autoTokens(`${title} ${cjChain}`);
  const textWithBounds = ` ${text.join(' ')} `;
  let bestScore = 0;
  let secondScore = 0;
  let bestRow: CatLeafRow | null = null;
  for (const leaf of idx.leaves) {
    if (opts.candidates && !opts.candidates.has(leaf.row.slug)) continue;
    let score = 0;
    for (const t of text) score += leaf.weights.get(t) ?? 0;
    if (leaf.phrase && textWithBounds.includes(` ${leaf.phrase} `)) score += 4;
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestRow = leaf.row;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  if (bestRow && bestScore >= 4 && bestScore > secondScore) {
    return {
      slug: bestRow.slug,
      name: bestRow.name,
      method: 'keyword',
      confidence: Math.min(1, Math.round((bestScore / 12) * 100) / 100),
    };
  }

  // 3) fallback — validated slug from the caller (browse leaf/branch, or 'other').
  return {
    slug: opts.fallback || DEFAULT_CATEGORY,
    name: opts.fallbackName || 'Other',
    method: 'fallback',
    confidence: 0,
  };
}
