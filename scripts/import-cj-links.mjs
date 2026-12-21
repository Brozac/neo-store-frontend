#!/usr/bin/env node
// scripts/import-cj-links.mjs — استيراد منتوجات CJ من روابط → الموقع مباشرة (من الـ PC الماستر)
// ═══════════════════════════════════════════════════════════════════════════════
// المسار الرسمي (نفس معمارية 2026-12-01):
//   روابط CJ → CJ API /product/query → mapping نفس عقد sync-single-product القديم
//   + pricing v3.1 (calculateSellingPrice) → INSERT فالـ PG الماستر (المصدر تاع الحقيقة)
//   → trigger pg_notify('d1_sync_channel') → realtime-d1-watcher → الموقع
//   + دفع مباشر احتياطي (نفس endpoint الـ watcher) → المنتوج حي فثواني حتى إلا الـ
//     watcher طافي. Upsert idempotent — الدفع المزدوج بلا ضرر.
//
// الاستعمال:
//   node scripts/import-cj-links.mjs cj-links.txt              # PG + دفع حي (المعتاد)
//   node scripts/import-cj-links.mjs cj-links.txt --dry        # معاينة برك — بلا كتابة فين
//   node scripts/import-cj-links.mjs cj-links.txt --no-push    # PG برك (الـ watcher كيغطي)
//   node scripts/import-cj-links.mjs cj-links.txt --push-only  # ⚠️ استثناء: موقع بلا PG
//   node scripts/import-cj-links.mjs --drain [--dry]           # مصالحة الماستر: منتوجات
//      استيرادة من لوحة التحكم /admin/import (نطاق id 1.9e9 محجوز) كيسحبهم من
//      GET /api/admin/import-cj?list=band ويزرعهم فالـ PG بمعرفاتهم الحرفية
//      (ON CONFLICT DO NOTHING + setval للـ sequence إلا كاين). --dry = لستة برك.
//   خيارات: --cat=electronics · --delay=1500 · --max=500
//
// ملف الروابط (سطر لكل منتوج):
//   https://cjdropshipping.com/product/xxx-p-2100351.html?vid=xxxxxxxx
//   2100351
//   2100351 | 19.99        # السعر اليدوي يغلب معادلة التسعير
//
// المتغيرات (من البيئة ولا .env فجذر الريبو):
//   CJ_API_KEY          إجباري
//   ADMIN_PASSWORD      إجباري (ما عادش فـ --dry)
//   LOCAL_DATABASE_URL  إجباري (ما عادش فـ --dry ولا --push-only)
//   LACLARC_SYNC_URL    اختياري (default https://laclarc.com/api/admin/d1-realtime-sync)
//   SYNC_TARGET_MARGIN 0.35 · SYNC_PRICE_FLOOR 9.99 · SYNC_SHIP_BASE_USD 5.0 · SYNC_SHIP_PER_KG_USD 4.0
// ═══════════════════════════════════════════════════════════════════════════════
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

// ─── args ───
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const numFlag = (name, dflt) => {
  const a = argv.find((x) => x.startsWith(`--${name}=`));
  const n = a ? Number(a.split('=')[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : dflt;
};
const strFlag = (name) => {
  const a = argv.find((x) => x.startsWith(`--${name}=`));
  return a ? String(a.split('=').slice(1).join('=')).trim() : null;
};
const file = argv.find((a) => !a.startsWith('--'));
const DRY = flags.has('--dry');
const NO_PUSH = flags.has('--no-push');
const PUSH_ONLY = flags.has('--push-only');
const DRAIN = flags.has('--drain');
const DELAY_MS = numFlag('delay', 1200);
const MAX_RUN = numFlag('max', 500);
const CATEGORY = strFlag('cat') || 'other';

if (DRAIN) {
  // وضع المصالحة — بلا ملف روابط، ولا خيارات الاستيراد العادية
  if (file) {
    console.error('[import] FATAL: --drain ما كياخذش ملف روابط — غير: node scripts/import-cj-links.mjs --drain [--dry]');
    process.exit(1);
  }
  if (NO_PUSH || PUSH_ONLY) {
    console.error('[import] FATAL: --drain ما كيتجمعش مع --no-push ولا --push-only');
    process.exit(1);
  }
} else if (!file || !existsSync(file)) {
  console.error('[import] FATAL: ملف الروابط ناقص ولا ما كاينش — مثال: node scripts/import-cj-links.mjs cj-links.txt');
  process.exit(1);
}
if (DRY && (NO_PUSH || PUSH_ONLY)) {
  console.error('[import] FATAL: --dry ما كيتجمعش مع --no-push ولا --push-only');
  process.exit(1);
}

// ─── .env loader (بلا مكتبات — ما كيغطيش متغير موجود) ───
for (const envFile of ['.env', '../.env']) {
  const p = path.resolve(process.cwd(), envFile);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  break;
}

const CJ_BASE = 'https://developers.cjdropshipping.com/api2.0/v1';
const SYNC_URL = (process.env.LACLARC_SYNC_URL || 'https://laclarc.com/api/admin/d1-realtime-sync').trim();
const CJ_API_KEY = (process.env.CJ_API_KEY || '').trim();
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const PG_URL = (process.env.LOCAL_DATABASE_URL || '').trim();
const MARGIN = Number(process.env.SYNC_TARGET_MARGIN ?? 0.35) || 0.35;
const FLOOR = Number(process.env.SYNC_PRICE_FLOOR ?? 9.99) || 9.99;
const SHIP_BASE = Number(process.env.SYNC_SHIP_BASE_USD ?? 5.0) || 5.0;
const SHIP_PER_KG = Number(process.env.SYNC_SHIP_PER_KG_USD ?? 4.0) || 4.0;

const NEED = [];
if (!DRAIN && !CJ_API_KEY) NEED.push('CJ_API_KEY');
if ((!DRY && !PUSH_ONLY && !PG_URL) || (DRAIN && !DRY && !PG_URL)) NEED.push('LOCAL_DATABASE_URL');
if ((!DRY && !ADMIN_PASSWORD) || (DRAIN && !ADMIN_PASSWORD)) NEED.push('ADMIN_PASSWORD');
if (NEED.length) {
  console.error(`[import] FATAL: ناقصين من البيئة: ${NEED.join(' · ')} — عمّر .env فجذر الريبو ولا export قبل الجري`);
  process.exit(1);
}

// ─── نفس عقد cf-cj.ts (v3.1) ───
const clean = (s) => String(s ?? '').replace(/\x00/g, '');
function sanitizeDescription(html) {
  return clean(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(iframe|object|embed|form|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(iframe|object|embed|form|svg)\b[^>]*>/gi, '')
    .replace(/(^|[\s\/"'`])on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1')
    .replace(/javascript:/gi, '');
}
/** نفس parseMaxNumber (lib/cf-cj.ts) — ranges "1.42-18.66" → 18.66 */
function parseMaxNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const matches = String(value).replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
  if (!matches) return 0;
  const nums = matches.map(Number).filter(Number.isFinite);
  return nums.length ? Math.max(...nums) : 0;
}
function calculateSellingPrice(cjPrice, weightGrams) {
  const cost = parseMaxNumber(cjPrice);
  if (cost <= 0) return FLOOR;
  const kg = Math.max(Number(weightGrams) || 0, 50) / 1000;
  const landed = cost + (SHIP_BASE + kg * SHIP_PER_KG);
  const fees = landed * 0.05 + 0.45;
  let price = (landed + fees) / (1 - MARGIN);
  price = Math.max(FLOOR, Math.floor(price) - 0.01);
  return parseFloat(price.toFixed(2));
}
const VARIANT_KEEP_KEYS = ['vid', 'variantKey', 'variantImage', 'variantNameEn', 'variantSellPrice'];
function slimVariants(raw, max = 100) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, max)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const slim = {};
    let kept = 0;
    for (const key of VARIANT_KEEP_KEYS) {
      if (item[key] !== undefined && item[key] !== null && item[key] !== '') { slim[key] = item[key]; kept++; }
    }
    if (kept === 0) continue;
    if (slim.vid === undefined && slim.variantKey === undefined) continue;
    out.push(slim);
  }
  return out;
}
/** facets + swatch — مرآة buildFacets (push-local-to-d1.mjs) ونفس دلالات lib/catalog-shared */
function buildFacets(slimArr) {
  const colours = []; const sizes = [];
  const seenC = new Set(); const seenS = new Set();
  const swatch = []; const seenSw = new Set();
  for (const v of slimArr) {
    if (!v || typeof v !== 'object') continue;
    const vk = v.variantKey;
    if (!vk || typeof vk !== 'string') continue;
    const dash = vk.lastIndexOf('-');
    const colour = (dash === -1 ? vk : vk.slice(0, dash)).replace(/\|/g, '');
    const size = (dash === -1 ? '' : vk.slice(dash + 1)).replace(/\|/g, '');
    if (colour && !seenC.has(colour.toLowerCase())) { seenC.add(colour.toLowerCase()); colours.push(colour); }
    if (size && !seenS.has(size.toLowerCase())) { seenS.add(size.toLowerCase()); sizes.push(size); }
    const img = v.variantImage;
    if (img && typeof img === 'string' && colour && !seenSw.has(colour)) {
      seenSw.add(colour);
      const sw = { c: colour, i: img };
      if (typeof v.vid === 'string') sw.v = v.vid;
      swatch.push(sw);
    }
  }
  return {
    facetColors: colours.length ? '|' + colours.join('|') + '|' : '',
    facetSizes: sizes.length ? '|' + sizes.join('|') + '|' : '',
    swatchRaw: JSON.stringify(swatch),
  };
}

// ─── CJ auth (نفس تدفق getCjAccessToken — apiKey برك، بلا KV هنا) ───
let cjToken = null;
async function cjAuth() {
  const res = await fetch(`${CJ_BASE}/authentication/getAccessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: CJ_API_KEY }),
  });
  const j = await res.json().catch(() => null);
  const token = j?.data?.accessToken;
  if (j?.code !== 200 || !token) {
    throw new Error(`CJ auth فشل (code=${j?.code ?? res.status}) — تحقق من CJ_API_KEY`);
  }
  cjToken = token;
  return token;
}
async function cjFetch(pathname, { query = {}, tries = 2 } = {}) {
  if (!cjToken) await cjAuth();
  const url = new URL(`${CJ_BASE}${pathname}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  for (let t = 1; t <= tries; t++) {
    const res = await fetch(url, { headers: { 'CJ-Access-Token': cjToken } });
    if (res.status === 401 && t < tries) { await cjAuth(); continue; }
    if (!res.ok) throw new Error(`CJ ${pathname} → HTTP ${res.status}`);
    const j = await res.json();
    return j;
  }
}
// ─── parsing الروابط ───
function parseLine(line) {
  const [leftRaw, ...rest] = line.split('|');
  const priceOverride = rest.length ? Number(rest.join('|').trim()) : null;
  const left = leftRaw.trim();
  if (!left || left.startsWith('#')) return null;
  let pid = null; let vid = null;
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
  return { pid, vid, priceOverride: Number.isFinite(priceOverride) ? priceOverride : null };
}

// ─── mapping — نفس عقد sync-single-product القديم (74de5a5←e7aa44a) على السكيما الحالية ───
function mapProduct(p, { vid, priceOverride }) {
  const variants = slimVariants(p.variants);
  const sel = (vid && variants.find((v) => String(v.vid) === vid)) || variants.find((v) => Number(v.variantSellPrice) > 0) || null;
  // 💰 [F108 margin-guard] نفس الإصلاح ديال lib/import-cj.ts — anchor = أكبر كلفة
  const selCost = sel ? Number(sel.variantSellPrice) : 0;
  const maxVariantCost = variants.reduce(
    (m, v) => Math.max(m, Number(v.variantSellPrice) || 0),
    0,
  );
  const basePrice = Math.max(parseMaxNumber(p.sellPrice), maxVariantCost, selCost);
  const price = priceOverride ?? calculateSellingPrice(basePrice, parseMaxNumber(p.productWeight));
  // الصور — productImage كيجي أحياناً JSON-array string من CJ (درس حي 2026-12-02:
  // image_url كيتبوظ بلا normalize + parse) — productImage أولاً ثم productImageSet
  const asUrl = (u) => {
    if (typeof u !== 'string') return null;
    let s = u.trim();
    if (s.startsWith('//')) s = 'https:' + s;
    return /^https?:\/\//i.test(s) ? s : null;
  };
  const parseArr = (raw) => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== 'string') return [];
    const t = raw.trim();
    if (t.startsWith('[')) { try { return JSON.parse(t) || []; } catch { return []; } }
    return [];
  };
  const seenImg = new Set();
  const images = [asUrl(p.productImage), ...parseArr(p.productImageSet).map(asUrl)]
    .filter((u) => u && !seenImg.has(u) && (seenImg.add(u), true))
    .slice(0, 10);
  const imageUrl = images[0] || '';
  // الألوان/المقاسات من variantKey ("Color-Size" قبل آخر dash) — نفس دلالات buildFacets
  const colors = Array.from(new Set(variants.map((v) => {
    const vk = String(v.variantKey ?? ''); const dash = vk.lastIndexOf('-');
    return (dash === -1 ? vk : vk.slice(0, dash)).replace(/\|/g, '').trim();
  }).filter(Boolean))).slice(0, 30);
  const sizes = Array.from(new Set(variants.map((v) => {
    const vk = String(v.variantKey ?? ''); const dash = vk.lastIndexOf('-');
    return (dash === -1 ? '' : vk.slice(dash + 1)).replace(/\|/g, '').trim();
  }).filter(Boolean))).slice(0, 30);
  const f = buildFacets(variants);
  const now = new Date().toISOString();
  if (!clean(p.productNameEn ?? p.productName).trim()) throw new Error('المنتوج بلا عنوان');
  if (!imageUrl) throw new Error('المنتوج بلا صورة');
  if (!Number.isFinite(price) || price <= 0) throw new Error('السعر ما ت حسابش');
  return {
    title: clean(p.productNameEn ?? p.productName ?? 'Product').slice(0, 300),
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
    category: CATEGORY,
    video_url: p.productVideo ? clean(p.productVideo).slice(0, 600) : null,
    material: clean(p.materialNameEn ?? '').slice(0, 200),
    stock_status: 1,
    sort_order: 0,
    sales_count: 0,
    cj_product_id: String(p.pid),
    is_sourced: 1,
    seo_title: null,
    seo_meta_description: null,
    created_at: now,
    updated_at: now,
    facet_colors: f.facetColors,
    facet_sizes: f.facetSizes,
    swatch_raw: f.swatchRaw,
  };
}

// ─── كتابة: PG الماستر + دفع حي ───
const PG_COLS_ORDER = ['id', 'title', 'description', 'price', 'original_price', 'image_url', 'images', 'variants',
  'colors', 'sizes', 'patterns', 'colour_names', 'size_names', 'pattern', 'origin', 'composition', 'category',
  'video_url', 'material', 'stock_status', 'sort_order', 'sales_count', 'cj_product_id', 'is_sourced',
  'seo_title', 'seo_meta_description', 'created_at', 'updated_at'];
const JSON_KEYS = ['images', 'variants', 'colors', 'sizes', 'patterns', 'colour_names', 'size_names'];

let sql = null;
async function pgConnect() {
  // import ديناميكي — DRY/--push-only يخدمو بلا حزمة postgres أصلاً
  const { default: postgres } = await import('postgres');
  sql = postgres(PG_URL, { max: 1, prepare: false, connect_timeout: 15, onnotice: () => {} });
  await sql`SELECT 1`;
}
async function pgExistingByPid(pid) {
  const r = await sql`SELECT id FROM products WHERE cj_product_id = ${pid} LIMIT 1`;
  return r.length ? Number(r[0].id) : null;
}
async function pgInsert(row) {
  const cols = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'products'`;
  const have = new Set(cols.map((c) => c.column_name));
  const use = PG_COLS_ORDER.filter((c) => have.has(c));
  const next = await sql`SELECT COALESCE(MAX(id), 0) + 1 AS n FROM products`;
  const id = Math.trunc(Number(next[0]?.n ?? 1));
  const values = use.map((c) => {
    const v = row[c];
    if (v === undefined) return c === 'id' ? id : null;
    if (JSON_KEYS.includes(c) && typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
    return v;
  });
  const ph = use.map((_, i) => `$${i + 1}`).join(', ');
  const inserted = await sql(
    `INSERT INTO products (${use.join(', ')}) VALUES (${ph}) RETURNING id`,
    values,
  );
  return Math.trunc(Number(inserted[0].id));
}
async function pushLive(id, row) {
  const res = await fetch(SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-password': ADMIN_PASSWORD },
    body: JSON.stringify({ op: 'INSERT', id, row }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) {
    throw new Error(`الدفع الحي فشل (HTTP ${res.status} — ${j?.error ?? 'بلا تفاصيل'})`);
  }
}

// ─── --drain: مصالحة الماستر — منتوجات الحافة (نطاق 1.9e9) → PG بمعرفاتهم الحرفية ───
const BAND_BASE = 1900000000;
const BAND_MAX = 1999999999;
async function drainBand() {
  const listUrl = new URL('/api/admin/import-cj?list=band', new URL(SYNC_URL).origin).toString();
  const res = await fetch(listUrl, { headers: { 'x-admin-password': ADMIN_PASSWORD } });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) {
    throw new Error(`سحب النطاق فشل (HTTP ${res.status} — ${j?.error ?? 'بلا تفاصيل'})`);
  }
  const rows = Array.isArray(j.rows) ? j.rows : [];
  console.log(`[drain] النطاق المحجوز ${j.band?.[0] ?? BAND_BASE}–${j.band?.[1] ?? BAND_MAX}: ${j.count ?? rows.length} منتوج${rows.length >= 500 ? ' (سقف 500 — جري مرة أخرى بعد هاد الدفعة)' : ''}`);
  if (!rows.length) {
    console.log('[drain] ما كاين حتى منتوج حافة — الماستر و الموقع متطابقين');
    return;
  }
  if (DRY) {
    for (const r of rows) {
      console.log(`  · id=${r.id} · "${String(r.title ?? '').slice(0, 50)}" · $${r.price} · فئة=${r.category ?? '-'} · cj=${r.cj_product_id ?? '-'}`);
    }
    console.log(`[drain] DRY — ${rows.length} صف كيتسحب ويلزمو يزرعو فالـ PG (جري بلا --dry باش تزرع)`);
    return;
  }
  await pgConnect();
  let drained = 0, skipped = 0, failed = 0;
  const cols = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'products'`;
  const have = new Set(cols.map((c) => c.column_name));
  for (const r of rows) {
    const tag = `[drain] id=${r.id}`;
    try {
      const pid = String(r.cj_product_id ?? '').trim();
      const dup = pid
        ? await sql`SELECT id FROM products WHERE cj_product_id = ${pid} OR id = ${Math.trunc(Number(r.id))} LIMIT 1`
        : await sql`SELECT id FROM products WHERE id = ${Math.trunc(Number(r.id))} LIMIT 1`;
      if (dup.length) {
        console.log(`${tag} ← مكيّن فالـ PG من قبل (id=${dup[0].id}) — تخطّيت`);
        skipped++;
        continue;
      }
      const use = PG_COLS_ORDER.filter((c) => have.has(c) && r[c] !== undefined);
      const values = use.map((c) => {
        const v = r[c];
        if (JSON_KEYS.includes(c) && typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
        return v;
      });
      const ph = use.map((_, i) => `$${i + 1}`).join(', ');
      const ins = await sql(
        `INSERT INTO products (${use.join(', ')}) VALUES (${ph}) ON CONFLICT (id) DO NOTHING RETURNING id`,
        values,
      );
      if (ins.length) {
        drained++;
        console.log(`${tag} ← "${String(r.title ?? '').slice(0, 50)}" · $${r.price} → PG ✓ (المعرف الحرفي ${ins[0].id})`);
      } else {
        skipped++;
        console.log(`${tag} ← ON CONFLICT — تخطّيت`);
      }
    } catch (e) {
      failed++;
      console.error(`${tag} ← فشل: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // حماية الـ sequence — إلا كان products عندو serial/identity، نرفعو فوق أعلى معرف
  // باش أي INSERT مستقبل بـ nextval ما يصادمش المعرفات المزروعة
  try {
    await sql(
      `SELECT setval(pg_get_serial_sequence('products', 'id'), (SELECT MAX(id) FROM products))`,
    );
    console.log('[drain] sequence كيغطي أعلى معرف ✓');
  } catch {
    // بلا sequence — عادي (الـ CLI كيخصص المعرفات بـ MAX+1 يدوياً)
  }
  console.log(`\n[drain] النتيجة: تزرعو ${drained} · تخطّاو ${skipped} · فشلو ${failed}`);
  console.log('[drain] الماستر و الموقع ولاو متطابقين بذول المعرفات — السينك كيكمّل عادي (NOTIFY → watcher → upsert نفس الصف)');
}

// ─── main ───
if (DRAIN) {
  try {
    await drainBand();
  } catch (e) {
    console.error(`[drain] FATAL: ${e instanceof Error ? e.message : String(e)}`);
    if (sql) await sql.end({ timeout: 5 }).catch(() => {});
    process.exit(1);
  }
  if (sql) await sql.end({ timeout: 5 });
  process.exit(0);
}
const lines = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const seen = new Set();
const jobs = [];
let parseErrors = 0;
for (const line of lines) {
  const parsed = parseLine(line);
  if (!parsed) continue;
  if (parsed.error) { console.error(`[parse] ⚠ ${parsed.error}`); parseErrors++; continue; }
  if (seen.has(parsed.pid)) continue;
  seen.add(parsed.pid);
  jobs.push(parsed);
  if (jobs.length >= MAX_RUN) break;
}
if (!jobs.length) {
  console.error('[import] ما كاين حتى رابط صالح فالملف — صيغة: رابط CJ / pid / "pid | سعر"');
  process.exit(1);
}
console.log(`[import] ${jobs.length} منتوج فالطابور${parseErrors ? ` · ${parseErrors} سطر مرفوض` : ''} · وضع: ${DRY ? 'DRY (معاينة برك)' : PUSH_ONLY ? 'PUSH-ONLY (بلا PG ⚠️)' : NO_PUSH ? 'PG برك' : 'PG + دفع حي'} · فئة: ${CATEGORY}`);
if (!DRY && !PUSH_ONLY) await pgConnect();

let ok = 0, skipped = 0, failed = 0;
const t0 = Date.now();
for (let i = 0; i < jobs.length; i++) {
  const job = jobs[i];
  const tag = `[${i + 1}/${jobs.length}] pid=${job.pid}${job.vid ? ` vid=${job.vid}` : ''}`;
  try {
    const env = await cjFetch('/product/query', { query: { pid: job.pid } });
    const p = env?.code === 200 ? env?.data ?? null : null;
    if (!p || !p.pid) throw new Error(`ما لقيناهش فCJ (code=${env?.code ?? '?'})`);
    const row = mapProduct(p, job);
    if (!DRY && !PUSH_ONLY) {
      const existing = await pgExistingByPid(job.pid);
      if (existing) { console.log(`${tag} ← مسكي من قبل فالـ PG (id=${existing}) — تخطّيت`); skipped++; continue; }
    }
    if (DRY) {
      console.log(`${tag} ← DRY: "${row.title.slice(0, 60)}" · $${row.price} · ${JSON.parse(row.images).length} صور · ${JSON.parse(row.variants).length} variant · facet_colors=${row.facet_colors || '-'} · video=${row.video_url ? 'oui' : 'non'}`);
      ok++;
    } else if (PUSH_ONLY) {
      await pushLive(Math.trunc(Number(Date.now() % 2000000000)), row);
      console.log(`${tag} ← دفع حي ⚠️ بلا تسجيل فالـ PG (استثناء موثق)`);
      ok++;
    } else {
      const id = await pgInsert(row);
      await pushLive(id, { ...row, id });
      console.log(`${tag} ← "${row.title.slice(0, 50)}" · $${row.price} → PG id=${id} + حي فالموقع ✓`);
      ok++;
    }
  } catch (e) {
    failed++;
    console.error(`${tag} ← فشل: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (i < jobs.length - 1) await new Promise((r) => setTimeout(r, DELAY_MS));
}
const secs = ((Date.now() - t0) / 1000).toFixed(0);
console.log(`\n[import] النتيجة: نجح ${ok} · تخطّى ${skipped} · فشل ${failed} · ${secs}s`);
if (!DRY) console.log('[import] الكاش: d1-realtime-sync كيدير purge أوتوماتيكي (debounced) — المنتوجات حي فثواني');
if (sql) await sql.end({ timeout: 5 });
process.exit(failed && !ok ? 1 : 0);
