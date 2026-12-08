// ═══════════════════════════════════════════════════════════════════════
// cpu-diet v2 (2026-12-08) — HTML cache layer فدخلة الـ Worker
// ═══════════════════════════════════════════════════════════════════════
// المشكل الموثق بالأرقام (workersInvocationsAdaptive، دورة 16/11→8/12):
//   laclarc = 100.19M CPU-ms على 1,256,627 invocation (وسط 79.7ms) —
//   الأيام السخونة (22/11=244k req · 29/11=200k · 7/12=9.44M ms) = كراول
//   بكليكات إعلانية ببارامترات مختلفة (fbclid/utm_*) → مفتاح الكاش ديال
//   الـ zone كيضم query كامل → كل variant = MISS = SSR كامل 140-150ms.
//   حتى 404 (منتجات محيّة/URLs وهمية) = 142ms للطلب (9k/يومين).
//
// ليش ما درناهش فالـ zone؟ Cache Rules custom cache key = "not entitled"
// (تحقق حي 8/12: invalid field + entitlement error) — الحل الوحيد الممكن
// هو هنا فالأوريجين: Cache API (caches.default) بمفتاح normalized.
//
// العقد (نفس روح edge-cache.ts — fail-open كامل):
//   · GET فقط · غير مسارات الكاتالوگ العامة (اللي مثبت بلا قراءة سيرفرية
//     لأي باراميتر/كوكي) · الرد الأصلي كيرجع كما هو (صفر تغيير headers
//     للزائر) · أي خطأ فالطبقة = السلوك القديم حرفياً.
//   · المفتاح = URL بعد strip ديال tracking params + __cv (نسخة الكاتالوگ
//     من KV — نفس مفتاح edge-cache.ts 'edgecache:catalog_version') →
//     أي كتابة كاتالوگ (purgeEdgeCache) كيبدل المفاتيح فوراً.
//   · serving من الكاش غير لطلبات بلا كوكي (الكراول/أول كليك — ما كاينش
//     state سيرفري فالصفحات هادو، ولكن الحذر حزام إضافي).
//   · RSC/prefetch (header RSC · next-router-prefetch · ?_rsc) = passthrough
//     حرفياً — payload مختلف على نفس المسار، ما يكاشاش أبداً.
//   · 404 كيتكاشا 10 دقايق (farm ديال URLs وهمية كانت 142ms/طلب) —
//     و __cv كيقلبها فوراً عند إضافة المنتج.
//   · stale-if-error: نسخة إنقاذ 7 أيام بلا __cv — عند 5xx/throw كترجع
//     بعلامة STALE (نفس نمط TANK v3 ديال edge-cache.ts).
// ═══════════════════════════════════════════════════════════════════════

type KVLike = { get?: (key: string) => Promise<string | null> };
type EnvLike = Record<string, unknown>;
type FetchFn = () => Promise<Response>;
type CacheStoreLike = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, res: Response): Promise<void>;
};

const EDGE_HTML_HEADER = 'x-html-cache';

// مسارات الكاتالوگ العامة — كلها تّأكدت بلا searchParams سيرفري (8/12:
// grep على page.tsx ديالهم = صفر) والباراميترات اللي كيتقراو client-side
// من window.location (UtmTracker · success fbclid) ما كيتأثرش بحال
// المفتاح (URL ديال المتصفح ما كيتبدلش).
const EXACT_PATHS = new Set(['/', '/all-products', '/categories', '/favorites', '/cart']);
const PREFIX_PATHS = ['/products/', '/category/'];

// tracking params — strip من مفتاح الكاش (الباراميتر كيبقى فالـ URL
// الحقيقي — الأوريجين كيشوفو، غير المفتاح كيتقاسم).
const STRIP_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid',
  'twclid', 'ttclid', 'li_fat_id', 'mc_cid', 'mc_eid', '_ga', 'epik',
  'msdtpid', 'irclickid', 'affiliate_id',
]);

const VERSION_KV_KEY = 'edgecache:catalog_version';
const VERSION_MICROCACHE_MS = 5_000;
const TTL_CAP_S = 86_400; // سقف يومي — ديبلوى جديد = صفحات محاينة ف≤24h حتى بلا purge
const STALE_TTL_S = 604_800; // pool الإنقاذ — 7 أيام
const NOT_FOUND_TTL_S = 600; // farm ديال 404 — 10 دقايق و __cv كيقلبها فوراً
const CATEGORY_TTL_S = 1_800; // /category/* كيصيفط no-store — TTL مقصوص (تعديل أدمن ≤30د)

let versionCache: { v: string; at: number } = { v: '', at: 0 };

function isCatalogHtmlPath(pathname: string): boolean {
  if (EXACT_PATHS.has(pathname)) return true;
  for (const p of PREFIX_PATHS) {
    if (pathname.startsWith(p)) return true;
  }
  return false;
}

function isTrackingParam(k: string): boolean {
  return STRIP_PARAMS.has(k) || k.startsWith('utm_');
}

function normalizeKey(rawUrl: string, ver: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.searchParams.has('_rsc')) return null; // payload RSC — ماشي HTML
    for (const k of [...u.searchParams.keys()]) {
      if (isTrackingParam(k)) u.searchParams.delete(k);
    }
    if (ver) u.searchParams.set('__cv', ver);
    return u.toString();
  } catch {
    return null;
  }
}

async function getVersion(env: EnvLike): Promise<string> {
  const now = Date.now();
  if (now - versionCache.at < VERSION_MICROCACHE_MS) return versionCache.v;
  try {
    const kv = env?.NEXT_INC_CACHE_KV as KVLike | undefined;
    const v =
      kv && typeof kv.get === 'function' ? await kv.get(VERSION_KV_KEY) : null;
    versionCache = { v: typeof v === 'string' ? v.slice(0, 64) : '', at: now };
  } catch {
    versionCache = { v: '', at: now }; // fail-open — TTL هو شبكة الأمان
  }
  return versionCache.v;
}

function htmlCache(): CacheStoreLike | null {
  try {
    const c = (globalThis as { caches?: { default?: CacheStoreLike } }).caches;
    return c?.default ?? null;
  } catch {
    return null;
  }
}

function staleKeyOf(normKey: string): string | null {
  try {
    const u = new URL(normKey);
    u.searchParams.delete('__cv');
    u.searchParams.set('__stale', '1');
    return u.toString();
  } catch {
    return null;
  }
}

// 🛡️ stale-if-error — آخر نسخة 200 صالحة (نفس نمط matchStale ديال edge-cache.ts)
async function matchStale(normKey: string): Promise<Response | null> {
  const cache = htmlCache();
  const sk = staleKeyOf(normKey);
  if (!cache || !sk) return null;
  try {
    const hit = await cache.match(new Request(sk, { method: 'GET' }));
    if (!hit) return null;
    const body = await hit.text();
    const h = new Headers(hit.headers);
    h.set('Cache-Control', 'public, s-maxage=60');
    h.delete('Set-Cookie');
    h.set(EDGE_HTML_HEADER, 'STALE');
    return new Response(body, { status: 200, headers: h });
  } catch {
    return null;
  }
}

function storeTtl(res: Response, pathname: string): number | null {
  if (res.status === 404) return NOT_FOUND_TTL_S;
  if (res.status !== 200) return null;
  if (res.headers.has('Set-Cookie')) return null; // per-user state — ما كنخزنوش
  const cc = res.headers.get('Cache-Control') || '';
  if (/no-store|private/i.test(cc)) {
    // /category/* كيصيفط no-store اليوم — الصفحة عامة بلا حالة (مثبت:
    // صفر cookies()/headers()/searchParams فالسلسلة) → TTL مقصوص آمن
    return pathname.startsWith('/category/') ? CATEGORY_TTL_S : null;
  }
  const sm = cc.match(/s-maxage\s*=\s*(\d+)/i);
  if (sm) return Math.min(parseInt(sm[1], 10), TTL_CAP_S);
  const ma = cc.match(/max-age\s*=\s*(\d+)/i);
  if (ma) return Math.min(parseInt(ma[1], 10), TTL_CAP_S);
  return null;
}

async function storeBoth(
  normKey: string,
  ttl: number,
  body: string,
  srcHeaders: Headers,
  status: number, // 🔑 الحالة الحقيقية — الـ 404 كيتخزن 404 (ماشي 200 وهمية)
): Promise<void> {
  const cache = htmlCache();
  if (!cache) return;
  const h = new Headers(srcHeaders);
  h.delete('Vary'); // Vary ديال Next (rsc/*) كيمنع التكاش — payload HTML صافي هنا
  h.delete('Set-Cookie');
  h.set('Cache-Control', `public, max-age=${ttl}`);
  await cache.put(
    new Request(normKey, { method: 'GET' }),
    new Response(body, { status, headers: h }),
  );
  const sk = staleKeyOf(normKey);
  // pool الإنقاذ للـ 200 فقط — الـ 404 ما كيحتاجش نسخة إنقاذ
  if (status === 200 && sk) {
    const sh = new Headers(h);
    sh.set('Cache-Control', `public, max-age=${STALE_TTL_S}`);
    await cache.put(
      new Request(sk, { method: 'GET' }),
      new Response(body, { status, headers: sh }),
    );
  }
}

/**
 * كتغلف fetch ديال الـ Worker: كاتالوگ HTML GET = كاش بمفتاح normalized
 * (بلا tracking params). أي حاجة أخرى = next() حرفياً — صفر تغيير سلوك.
 */
export async function htmlCacheFetch(
  request: Request,
  env: EnvLike,
  next: FetchFn,
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return next();
  }
  const cache = htmlCache();
  if (!cache || request.method !== 'GET') return next();
  if (!isCatalogHtmlPath(url.pathname)) return next();
  // RSC / prefetch — payload مختلف على نفس المسار، ما يكاشاش أبداً
  if (
    request.headers.has('rsc') ||
    request.headers.has('next-router-prefetch') ||
    url.searchParams.has('_rsc')
  ) {
    return next();
  }

  const ver = await getVersion(env);
  const normKey = normalizeKey(request.url, ver);
  if (!normKey) return next();

  const hasCookie = (request.headers.get('cookie') || '').length > 0;
  if (!hasCookie) {
    try {
      const hit = await cache.match(new Request(normKey, { method: 'GET' }));
      if (hit) {
        // 🔑 نعاود نبني الـ Response — headers ديال cache.match immutable
        // (الـ .set كان كيرمي بصمت والعلامة ما كتبانش للقياس)
        const body = await hit.arrayBuffer();
        const h = new Headers(hit.headers);
        h.set(EDGE_HTML_HEADER, 'HIT');
        return new Response(body, { status: hit.status, headers: h });
      }
    } catch { /* fail-open */ }
  }

  let res: Response;
  try {
    res = await next();
    if (res.status >= 500) {
      const stale = await matchStale(normKey);
      if (stale) return stale;
    }
  } catch (e) {
    const stale = await matchStale(normKey);
    if (stale) return stale;
    throw e;
  }

  const ttl = storeTtl(res, url.pathname);
  if (ttl) {
    try {
      const body = await res.clone().text();
      await storeBoth(normKey, ttl, body, res.headers, res.status);
      try { res.headers.set(EDGE_HTML_HEADER, 'MISS'); } catch { /* cosmetic */ }
    } catch { /* fail-open — الرد الأصلي كيرجع كيف ما كان */ }
  }
  return res;
}
