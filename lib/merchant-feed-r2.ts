// lib/merchant-feed-r2.ts — phase-abc: توليد merchant feeds ورفعها إلى R2 (البند 6)
// ═══════════════════════════════════════════════════════════════════════
// 🚨 CURRENCY-UNIT FIX (2026-12-13 — الجذر الحقيقي ديال Google 0 approved /
//    107K limited): أثمنة الـ DB هي USD (بروف حي: laclarc.com/products/97030
//    = $9.99 = نفس الثمن فالـ FB ads)، والكود القديم كان كيعتبرها DZD وكيقسم
//    على سعر الصرف → 91% ديال الأثمنة فالـ feed كانت < $1 (49,643 من 54,578)
//    → تناقض قاتل مع صفحات الهبوط → Google كيحدد كلشي.
//    الإصلاح: الـ USD feed مباشر بلا أي تحويل، والـ DZD feed = USD × rate
//    (الضرب المعكوس) — نفس منطق PaymentModal (totalAmountDZD = total × rate).
//    زيادة: فلاتر جودة (سقف الأثمنة الشاذة 0.5–2000)، تنظيف HTML من الوصف
//    (داخل الـ worker — SQLite ما عندوش regexp_replace)، +
//    g:identifier_exists=no للمنتجات غير الموسومة (CJ generic).
//
// 🚨 D1-NATIVE FIX (2026-12-13 — السبب الفعلي ديال توقف البناء من 2026-12-02):
//    بعد Phase III (Postgres→D1) الـ pageSql بقا فيه PG-isms ما كيفهمهمش D1:
//    `images[1]` (فهرسة مصفوفة PG) → D1_ERROR: syntax error كل ليلة 03:00 →
//    FEEDS_ERROR صامت فـ D1 system_events (ما كانش كنشوفوه فSupabase).
//    الإصلاح: SQL مينيمال 100% SQLite (بلا string_agg / left() / images[1] /
//    regexp_replace) — بناء الـ XML كامل داخل الـ worker (escape + strip HTML
//    فـ JS). Keyset: id < MIN(id) ديال الصفحة السابقة — صفر overlap.
//    شواهد D1 (live): 60,410 in-stock · 60,372 بثمن سليم · صفر بلا صورة ·
//    D1.price = USD (مطابق للموقع).
// ═══════════════════════════════════════════════════════════════════════
// 🚨 GOOGLE-TRUST FIX (2026-12-22 — جذر Misrepresentation فـ Merchant Center
//    acc 5901114827): الفيد كان بلا g:brand وبلا g:google_product_category —
//    مع identifier_exists=no، Google كيحسب "Missing brand" على الكتالوج كامل
//    + منتجات مجهولة الهوية = إشارة Misrepresentation. الإصلاح:
//    · g:brand = "Generic" — القيمة الرسمية ديال Google للمنتجات غير الموسومة
//      (الإدعاء بالاسم ديال المتجر كان غادي يبان كـ misleading بنفسو).
//    · g:google_product_category = مسارات رسمية من taxonomy ديال Google
//      (prefix matching على الفئة الأولى + حالات خاصة) — ناقص؟ كيتفوت خاوي
//      (الخاصية اختيارية — بلا قيمة خاطئة أحسن من قيمة خاطئة).
//    · تنظيف العناوين الترويجية (hot selling / sale / wholesale / سنوات /
//      % OFF / emoji) — Google كيحسب "unsupported promises & promotional text"
//      فالعناوين إشارة Misrepresentation مباشرة. الفحص الحي: hot×777،
//      sale×451، wholesale×253، سنوات×329 فالعناوين.
//
// 🚨 ops-fix (2026-11-25) — الجذر الحقيقي توصلنا بيه بعد forensics:
//    1) KEYSET OVERLAP BUG: continuation = MIN(id) ماشي MAX (99.98% overlap).
//    2) exceededCpu → limits.cpu_ms=300000 (wrangler.jsonc).
//    3) openRwSql مباشر + fallback، ميزانية wall 11min + abort عند الفشل.
//    4) MAX_PAGES=30 egress guard.
//    5) UNIFORM PART SIZE: R2 كيفرض نفس طول كل part إلا الأخير —
//       drainUploadBuffer كيقص حرفي PART_TARGET_BYTES من قدام الـ FIFO.
// ═══════════════════════════════════════════════════════════════════════
import { openRoSql, openRwSql, logSystemEvent, type CronSql } from './cron-db';
import { getUsdPerDzdRate } from './fx';
import type { KvLike } from './kv-store';

const PAGE = 5000;
// ≥ 5MiB إجباري uploadPart — نستهدف 8MiB؛ وهادا الحجم بالضبط لكل part غير الأخير
// (R2 uniform part size — درس 2026-11-26: (10048) All non-trailing parts must have
// the same length)
const PART_TARGET_BYTES = 8 * 1024 * 1024;
const SITE = 'https://laclarc.com';
const FEED_DZD_KEY = 'feeds/merchant-feed.xml';
const FEED_USD_KEY = 'feeds/merchant-feed-usd.xml';
// درس exceededWallTime: السقف الصلب ديال scheduled handler هو 15:00 — من بعد
// 11 دقيقة كنوقفو وننصحّحو (abort) باش الـ feeds القديمة تبقى هي لي خدّامة.
const WALL_BUDGET_MS = 11 * 60 * 1000;
// 🛡️ egress guard إضافي (belt-and-braces): سقف الصفحات — 30 × 5000 = 150k منتج
//    (≈ 2.5× الكتالوج الحالي 60k). الحارس الأساسي هو wall budget (كيشمل حتى
//    بطء DB)؛ هادا كيوقف أي انحلال مستقبلي فالـ pagination بخطأ واضح فـ FEEDS_ERROR.
const MAX_PAGES = 30;

export interface FeedResult {
  ok: boolean;
  file: string;
  items: number;
  bytes: number;
  ms: number;
  skipped?: 'no_rate' | 'no_db' | 'no_bucket';
}

export interface FeedsResult {
  ok: boolean;
  dzd: FeedResult;
  usd: FeedResult;
  rate: number | null;
  totalMs: number;
}

// ─── الصفحة الواحدة — SELECT مينيمال 100% SQLite-native (D1) ───
// لا string_agg ولا left() ولا images[1] ولا regexp_replace — كل توليد XML
// والتنظيف كيتم فالـ worker (buildItem/stripHtml). Keyset: (? IS NULL OR id < ?)
// → نمرر [lastId, lastId] (placeholder واحد مكرر جوج مرات — D1 bind بالعدد).
function pageSql(): string {
  return `
    SELECT id, title,
           COALESCE(NULLIF(description, ''), title) AS description,
           price,
           COALESCE(NULLIF(image_url, ''), '${SITE}/placeholder.jpg') AS image_link,
           COALESCE(NULLIF(category, ''), 'other') AS category
    FROM products
    WHERE stock_status = 1
      AND price BETWEEN 0.5 AND 2000
      AND (? IS NULL OR id < ?)
    ORDER BY id DESC
    LIMIT ${PAGE}`;
}

// ─── أدوات النص (worker-side) ───
function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** حيّد وسوم HTML (CJ descriptions كتجي بـ <p>/<br>/<span>) + نجّع المسافات */
function stripHtml(s: string): string {
  return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

interface FeedRow {
  id: number;
  title: string;
  description: string;
  price: number;
  image_link: string;
  category: string;
}

// ─── GOOGLE-TRUST: مسارات رسمية من taxonomy ديال Google (text form) ───
// كيتطابق على أول segment ديال category (CJ path: l1/l2/l3) — محافظ:
// إلا الفئة ما معروفةش → يرجع null وكيتفوت الوسم (أحسن من قيمة خاطئة).
const GPC_BY_TOP: Record<string, string> = {
  'sports-and-outdoors': 'Sporting Goods',
  'home-garden-and-furniture': 'Home & Garden',
  'home-improvement': 'Home & Garden',
  'automobiles-and-motorcycles': 'Vehicles & Parts',
  'consumer-electronics': 'Electronics',
  'computer-and-office': 'Electronics',
  'phones-and-accessories': 'Electronics',
  'health-beauty-and-hair': 'Health & Beauty',
  'women-s-clothing': 'Apparel & Accessories > Clothing',
  'men-s-clothing': 'Apparel & Accessories > Clothing',
  'jewelry-and-watches': 'Apparel & Accessories > Jewelry',
  'pet-supplies': 'Animals & Pet Supplies',
  'toys-kids-and-babies': 'Toys & Games',
  'bags-and-shoes': 'Apparel & Accessories > Shoes',
};

function googleCategory(category: string): string | null {
  const segs = String(category ?? '').split('/').filter(Boolean);
  if (segs.length === 0) return null;
  const top = segs[0];
  const second = segs[1] || '';
  // حالات خاصة على المستوى الثاني (أدق من الافتراضي)
  if (top === 'bags-and-shoes' && /bags|luggage/.test(second)) return 'Luggage & Bags';
  if (top === 'sports-and-outdoors' && /sneakers|shoes/.test(second)) return 'Apparel & Accessories > Shoes';
  if (top === 'toys-kids-and-babies' && /clothing/.test(second)) return 'Apparel & Accessories > Clothing';
  if (top === 'home-garden-and-furniture' && /musical/.test(second)) return 'Musical Instruments';
  return GPC_BY_TOP[top] ?? null;
}

// ─── GOOGLE-TRUST: تنظيف العناوين الترويجية (Misrepresentation signal) ───
// كنحيّد غير الكلمات الترويجية المستقلة — "Hot Air Blower" كيبقى (غير
// hot selling/hot sale كيمشيو)، و"for women" واصفة مشروعة كتبقى.
// [-\s]* بدل \s+ فالعبارة المركبة: كيعقل حتى "New-arrival" و"Sweaternew
// Arrival" (لصق/بشرطة — شواهد حية: ×3 من 60,421). بلا \b يسار فالعبارة
// المركبة باش يدخل للّصق؛ \b يسار محافظ فالكلمات المستقلة (wholesaler
// ما كيتفسخش).
function cleanTitle(raw: string): string {
  return String(raw ?? '')
    .replace(/hot[-\s]*sell(ing|er)?s?/gi, ' ')
    .replace(/hot[-\s]*sales?/gi, ' ')
    .replace(/best[-\s]*sell(ing|er)?s?/gi, ' ')
    .replace(/new[-\s]*arrivals?/gi, ' ')
    .replace(/\b(clearance|wholesale)\b/gi, ' ')
    .replace(/\bsales?\b/gi, ' ')
    .replace(/\bdeals?\b/gi, ' ')
    .replace(/\bdiscount(ed|s)?\b/gi, ' ')
    .replace(/\b20(1[2-9]|2[0-9])\b/g, ' ')
    .replace(/\d+\s*%\s*off/gi, ' ')
    .replace(/[\p{Extended_Pictographic}\u2190-\u2BFF\uFE0F]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*[-–—|,;:]+\s*$/, '')
    .replace(/^\s*[-–—|,;:]+/, '')
    .trim();
}

function buildItem(r: FeedRow): string {
  // GOOGLE-TRUST: العنوان نقي أولاً — fallback للخام إلا التنظيف خوى
  const rawTitle = String(r.title ?? '');
  const title = (cleanTitle(rawTitle) || rawTitle).slice(0, 150);
  const desc = stripHtml(String(r.description ?? '')).slice(0, 5000) || title;
  const price = Number(r.price);
  const id = String(r.id);
  const gpc = googleCategory(String(r.category ?? ''));
  return (
    '<item>' +
    '<g:id>' + id + '</g:id>' +
    '<title>' + xmlEsc(title) + '</title>' +
    '<description>' + xmlEsc(desc) + '</description>' +
    '<link>' + SITE + '/products/' + id + '</link>' +
    '<g:image_link>' + xmlEsc(String(r.image_link ?? SITE + '/placeholder.jpg')) + '</g:image_link>' +
    '<g:price>' + price.toFixed(2) + ' USD</g:price>' +
    '<g:condition>new</g:condition>' +
    '<g:availability>in stock</g:availability>' +
    // GOOGLE-TRUST: "Generic" = القيمة الرسمية ديال Google للمنتجات بلا علامة
    // تجارية (مع identifier_exists=no). إدعاء براند آخر = misleading بنفسو.
    '<g:brand>Generic</g:brand>' +
    '<g:identifier_exists>no</g:identifier_exists>' +
    '<g:product_type>' + xmlEsc(String(r.category ?? 'other')) + '</g:product_type>' +
    (gpc ? '<g:google_product_category>' + xmlEsc(gpc) + '</g:google_product_category>' : '') +
    '<g:item_group_id>' + id + '</g:item_group_id>' +
    '</item>'
  );
}

// ─── التحويل USD → DZD داخل الـ worker (الضرب المعكوس — علاش: DB = USD) ───
// آمن: '<' فالأوصاف/العناوين/الفئات مفرّغ فـ buildItem (xmlEsc) → <g:price>
// كيبان غير فسطر الثمن. نفس rounding تاع round(price*rate, 2).
function dzdItemsFromUsd(usdXml: string, rate: number): string {
  return usdXml.replace(/<g:price>(\d+(?:\.\d+)?) USD<\/g:price>/g, (_m, p: string) => {
    const dzd = Math.round((parseFloat(p) * rate) * 100) / 100;
    return `<g:price>${dzd.toFixed(2)} DZD</g:price>`;
  });
}

function buildHeader(currency: 'DZD' | 'USD'): string {
  const currencyNote =
    currency === 'DZD'
      ? 'Prices converted from USD to DZD with live exchange rate'
      : 'Prices in US Dollar (USD)';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    '<channel>',
    `<title>Laclarc — Google Merchant Feed (${currency})</title>`,
    `<link>${SITE}</link>`,
    '<description>Laclarc product catalog feed for Google Merchant Center</description>',
    `<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>`,
    `<!-- ${currencyNote} -->`,
  ].join('\n');
}

const FOOTER = '\n</channel>\n</rss>\n';

// ─── حالة رافع multipart واحد (buffer + progress) ───
interface UploadState {
  parts: R2UploadedPartLike[];
  bufParts: Uint8Array[];
  bufBytes: number;
  partNo: number;
  bytes: number;
}

function newUploadState(): UploadState {
  return { parts: [], bufParts: [], bufBytes: 0, partNo: 1, bytes: 0 };
}

// 🐛 FIX (2026-11-26): R2 كيفرض UNIFORM PART SIZE على كل الأجزاء إلا الأخيرة
//   ((10048) "All non-trailing parts must have the same length"). القص هنا
//   حرفي من قدام الـ FIFO: كل part غير الأخير كيخرج بالضبط PART_TARGET_BYTES،
//   والأخير فقط يمكن يكون أصغر.
async function emitPart(
  mp: R2MultipartUploadLike,
  st: UploadState,
  len: number,
): Promise<void> {
  const joined = new Uint8Array(len);
  let filled = 0;
  while (filled < len) {
    const head = st.bufParts[0];
    const take = Math.min(head.length, len - filled);
    joined.set(head.subarray(0, take), filled);
    filled += take;
    if (take === head.length) st.bufParts.shift();
    else st.bufParts[0] = head.subarray(take);
  }
  st.bufBytes -= filled;
  const part = await mp.uploadPart(st.partNo, joined);
  st.parts.push({ partNumber: part.partNumber, etag: part.etag });
  st.partNo++;
}

// كيصرف الأجزاء الكاملة (بالضبط 8MiB) كلما توفرت؛ فـ final كيصرف حتى البقايا
// (<8MiB — الأخير المسموح وحده). بلا final: البقايا كتبقى فالـ buffer للchunk
// الجاي — نفس عقد الـ callers القديم بالحرف.
async function drainUploadBuffer(
  mp: R2MultipartUploadLike,
  st: UploadState,
  final: boolean,
): Promise<void> {
  for (;;) {
    if (st.bufBytes >= PART_TARGET_BYTES) {
      await emitPart(mp, st, PART_TARGET_BYTES);
    } else if (final && st.bufBytes > 0) {
      await emitPart(mp, st, st.bufBytes);
    } else {
      break;
    }
  }
}

async function pushChunk(
  mp: R2MultipartUploadLike,
  st: UploadState,
  chunk: string,
): Promise<void> {
  const b = new TextEncoder().encode(chunk);
  st.bufParts.push(b);
  st.bufBytes += b.byteLength;
  st.bytes += b.byteLength;
  await drainUploadBuffer(mp, st, false);
}

async function flushTail(mp: R2MultipartUploadLike, st: UploadState): Promise<void> {
  await drainUploadBuffer(mp, st, true);
}

async function abortQuietly(mp: R2MultipartUploadLike | null): Promise<void> {
  if (!mp) return;
  try {
    await mp.abort();
  } catch {
    /* fail-open — الأجزاء اليتيمة كيتنظفو يدوياً إلا تلزم */
  }
}

/**
 * بناء كلا الـ feeds ورفعهما إلى MEDIA_BUCKET — pass وحدة على الصفحات.
 * kvOverride: للكرون (env مباشر) — نمرر NEXT_INC_CACHE_KV/STORE_KV لـ fx.
 */
export async function buildAllFeeds(env: CfCronEnv): Promise<FeedsResult> {
  const t0 = Date.now();
  const kv: KvLike | null =
    (env.STORE_KV as KvLike | undefined) ||
    (env.NEXT_INC_CACHE_KV as KvLike | undefined) ||
    null;

  // سعر الصرف أولاً (كيتخزن في KV — نفس المفتاح اللي كيستعمله المسار في fetch)
  const fx = await getUsdPerDzdRate(kv);
  const rate = fx?.dzdPerUsd ?? null;
  if (rate) console.log(`[feed] FX DZD/USD = ${rate}`);

  const base = (file: string): FeedResult => ({ ok: false, file, items: 0, bytes: 0, ms: 0 });
  const dzd: FeedResult = base(FEED_DZD_KEY);
  const usd: FeedResult = base(FEED_USD_KEY);
  const failBoth = (skipped: FeedResult['skipped']): FeedsResult => {
    dzd.skipped = dzd.skipped ?? skipped;
    usd.skipped = usd.skipped ?? skipped;
    dzd.ms = usd.ms = Date.now() - t0;
    return { ok: false, dzd, usd, rate, totalMs: Date.now() - t0 };
  };

  const bucket = env.MEDIA_BUCKET as R2BucketLike | undefined;
  if (!bucket || typeof bucket.createMultipartUpload !== 'function') {
    console.warn('[feed] MEDIA_BUCKET missing');
    return failBoth('no_bucket');
  }

  // 🩹 المسار المباشر (RW) أولاً — D1 (env.DB) — openRoSql نفس الشي (Phase III)
  const sql: CronSql | null = (await openRwSql(env)) || (await openRoSql(env));
  if (!sql) {
    console.warn('[feed] no SQL client (rw + ro missing) — build skipped');
    return failBoth('no_db');
  }

  let mpUsd: R2MultipartUploadLike | null = null;
  let mpDzd: R2MultipartUploadLike | null = null;
  let stUsd: UploadState = newUploadState();
  let stDzd: UploadState | null = null;
  let pages = 0;
  let buildError: string | null = null;

  try {
    const pageQuery = pageSql();
    const nowIso = new Date().toISOString();
    const httpMetadata = {
      contentType: 'application/xml; charset=utf-8',
      cacheControl: 'public, max-age=21600',
    };

    mpUsd = await bucket.createMultipartUpload(FEED_USD_KEY, {
      httpMetadata,
      customMetadata: { generated_at: nowIso, currency: 'USD', source: 'laclarc-worker-cron' },
    });
    await pushChunk(mpUsd, stUsd, buildHeader('USD'));

    if (rate) {
      // DZD = USD × dzdPerUsd — إلا ما كايناش rate، الـ DZD feed كيتخطى (الـ USD هو الأساسي)
      mpDzd = await bucket.createMultipartUpload(FEED_DZD_KEY, {
        httpMetadata,
        customMetadata: { generated_at: nowIso, currency: 'DZD', source: 'laclarc-worker-cron' },
      });
      stDzd = newUploadState();
      await pushChunk(mpDzd, stDzd, buildHeader('DZD'));
    } else {
      console.warn('[feed] DZD feed skipped — no exchange rate');
      dzd.skipped = 'no_rate';
    }

    let lastId: number | null = Number.MAX_SAFE_INTEGER;
    for (;;) {
      if (Date.now() - t0 > WALL_BUDGET_MS) {
        throw new Error(`wall_budget_exceeded_at_page_${pages}`);
      }
      if (pages >= MAX_PAGES) {
        throw new Error(`feed pagination exceeded ${MAX_PAGES} pages — aborting (egress guard)`);
      }
      const tq = Date.now();
      const rows = (await sql.unsafe(pageQuery, [lastId, lastId])) as Record<string, unknown>[];
      const qMs = Date.now() - tq;
      if (!rows || rows.length === 0) break;

      const items: string[] = [];
      for (const row of rows) {
        items.push(
          buildItem({
            id: Number(row.id),
            title: String(row.title ?? ''),
            description: String(row.description ?? ''),
            price: Number(row.price),
            image_link: String(row.image_link ?? ''),
            category: String(row.category ?? 'other'),
          }),
        );
      }
      const xml = items.join('\n');
      await pushChunk(mpUsd, stUsd, xml);
      await pushChunk(mpUsd, stUsd, '\n');
      usd.items += rows.length;
      if (mpDzd && stDzd && rate) {
        await pushChunk(mpDzd, stDzd, dzdItemsFromUsd(xml, rate));
        await pushChunk(mpDzd, stDzd, '\n');
        dzd.items += rows.length;
      }
      pages++;
      console.log(
        `[feed] page ${pages} rows=${rows.length} q_ms=${qMs} dzd_bytes=${stDzd ? stDzd.bytes : 0} usd_bytes=${stUsd ? stUsd.bytes : 0} elapsed_ms=${Date.now() - t0}`,
      );

      // 🐛 FIX: continuation = MIN(id) تاع الصفحة (id أصغر صف) — صفر overlap
      const minId = Math.min(...rows.map((r) => Number(r.id)));
      if (!Number.isFinite(minId) || minId <= 0 || rows.length < PAGE) break;
      // 🛡️ المؤشر خاصو ينقص صرامة — إنذار صلب إلا تخرق الفرضية (حلقة صامتة ممنوعة)
      if (lastId !== null && minId >= lastId) {
        throw new Error(`feed keyset not advancing (minId=${minId} >= lastId=${lastId}) — aborting`);
      }
      lastId = minId;
    }

    await pushChunk(mpUsd, stUsd, FOOTER);
    await flushTail(mpUsd, stUsd);
    await mpUsd.complete(stUsd.parts);
    usd.ok = true;
    usd.bytes = stUsd.bytes;
    console.log(`[feed] USD done — items=${usd.items} bytes=${usd.bytes} parts=${stUsd.parts.length}`);

    if (mpDzd && stDzd) {
      await pushChunk(mpDzd, stDzd, FOOTER);
      await flushTail(mpDzd, stDzd);
      await mpDzd.complete(stDzd.parts);
      dzd.ok = true;
      dzd.bytes = stDzd.bytes;
      console.log(`[feed] DZD done — items=${dzd.items} bytes=${dzd.bytes} parts=${stDzd.parts.length}`);
    }
  } catch (e) {
    buildError = e instanceof Error ? e.message : String(e);
    console.warn(`[feed] build failed after ${pages} pages:`, buildError);
    await abortQuietly(mpDzd);
    await abortQuietly(mpUsd);
    mpDzd = null;
    mpUsd = null;
  }

  // شاهد DB — FEEDS_DONE/FEEDS_ERROR فـ system_events (D1) — مثل SWEEPER_DONE
  try {
    if (buildError) {
      await logSystemEvent(
        sql,
        'FEEDS_ERROR',
        { error: buildError.slice(0, 300), pages, dzd_items: dzd.items, usd_items: usd.items, ms: Date.now() - t0 },
        'error',
      );
    } else if (usd.ok || dzd.ok) {
      await logSystemEvent(
        sql,
        'FEEDS_DONE',
        {
          pages,
          dzd_items: dzd.items,
          dzd_bytes: dzd.bytes,
          usd_items: usd.items,
          usd_bytes: usd.bytes,
          rate,
          ms: Date.now() - t0,
        },
        'info',
      );
    }
  } catch {
    /* fail-open — اللوجات هي الشاهد الاحتياطي */
  }

  try {
    await sql.end({ timeout: 3 });
  } catch {
    /* backstop */
  }

  const totalMs = Date.now() - t0;
  dzd.ms = totalMs;
  usd.ms = totalMs;
  const result: FeedsResult = { ok: usd.ok, dzd, usd, rate, totalMs };

  // بيانات آخر بناء في KV — للمراقبة (البند 5)
  try {
    if (kv && typeof kv.put === 'function') {
      await kv.put(
        'feeds:last_build',
        JSON.stringify({
          at: Date.now(),
          dzd: dzd.items,
          usd: usd.items,
          bytes: dzd.bytes + usd.bytes,
          totalMs,
        }),
      );
    }
  } catch {
    /* fail-open */
  }
  return result;
}
