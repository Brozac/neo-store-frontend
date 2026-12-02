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
  cjFetch,
} from './cf-cj';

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
  if (!pid) return { error: `ما فهمتش السطر: ${left.slice(0, 80)}` };
  if (priceOverride !== null && (!Number.isFinite(priceOverride) || priceOverride <= 0)) {
    return { error: `سعر غالط فالسطر: ${left.slice(0, 60)}` };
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
      rejected.push(`سقف الطلب (${max}) — السطر تأجّل: ${parsed.pid}`);
      continue;
    }
    jobs.push(parsed);
  }
  return { jobs, rejected };
}

// ─── variants slim — نفس VARIANT_KEEP_KEYS تاع الـ CLI (5 مفاتيح، سقف 100) ───
const VARIANT_KEEP_KEYS = ['vid', 'variantKey', 'variantImage', 'variantNameEn', 'variantSellPrice'] as const;

function slimVariants(raw: unknown, max = 100): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (const item of asArr(raw).slice(0, max)) {
    const rec = asRec(item);
    const slim: Record<string, string> = {};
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

/** CJ /product/query → المنتوج الخام (الخطأ برسالة واضحة بالدارجة) */
export async function fetchCjProduct(
  pid: string,
): Promise<{ ok: true; product: Record<string, unknown> } | { ok: false; error: string }> {
  let env: { code?: number; data?: unknown } | null = null;
  try {
    const r = await cjFetch('/product/query', { query: { pid }, timeoutMs: 20000 });
    env = (r.data as { code?: number; data?: unknown } | null) ?? null;
  } catch (e) {
    return { ok: false, error: `CJ فشل النداء: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!env || env.code !== 200) {
    return { ok: false, error: `ما لقيناهش فCJ (code=${env?.code ?? '?'})` };
  }
  const p = asRec(env.data);
  if (!asStr(p.pid)) return { ok: false, error: 'CJ رجّع منتوج بلا pid' };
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
  const basePrice = sel ? Number(sel.variantSellPrice) : parseMaxNumber(p.sellPrice);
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
  if (!title.trim()) throw new Error('المنتوج بلا عنوان');
  if (!imageUrl) throw new Error('المنتوج بلا صورة');
  if (!Number.isFinite(price) || price <= 0) throw new Error('السعر ما ت حسابش');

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
