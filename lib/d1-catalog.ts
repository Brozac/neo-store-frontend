// lib/d1-catalog.ts — phase-2 100% D1 (2026-11-28) — قراءات الكاتالوگ من env.DB (laclarc-catalog)
// ═══════════════════════════════════════════════════════════════════════
// مرايا db-reads.ts بنفس الأشكال حرفياً — المصدر: D1 (SQLite dialect).
// العقد tri-state نفسو: undefined = D1 غير متوفرة/فشل → المنادي كيرجع
// للمسار البديل (undefined → 500/fallback تاع المنادي) — صفر regression على السلوك الحالي.
//
// الفرق عن Postgres (موثق):
//   · ILIKE   → LIKE (SQLite ASCII case-insensitive — نفس السلوك للسلاگات)
//   · md5(category||id::text) → hash رقمي deterministic (mosaic = تنويع فقط)
//   · jsonb_array_elements/regexp_replace → facets محسوبة مسبقاً
//     (facet_colors/facet_sizes/swatch_raw — عمّرتها backfill_facets.py
//     54,367/54,367 — الكتابة الجديدة كتحسبهم فshapeProductRow)
//   · information_schema → سكيما ثابتة (migrations/d1_schema.sql)
//   · text[] → JSON strings ولا ';'-joined — نرمالايزرز catalog-shared
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import { getD1, type D1DatabaseLike } from './d1';
import {
  withSwatches, escapeLikeSafe, parsePriceParam, parseNamesParam,
  CATALOG_SORTS, PUBLIC_SETTING_KEYS, PUBLIC_LIST_KEYS,
  PDP_COLS_GUARANTEED, PDP_COLS_OPTIONAL,
  parseJsonArrayCol, parseSemiArrayCol, parseJsonColKeepRaw,
  MINIMAL_CHUNK, CATALOG_PER,
} from './catalog-shared';

type Row = Record<string, unknown>;

// ═══ catpath-fix (2026-12-03): مطابقة الفئة بلا LIKE ═══
// D1 عندها حد صارم 50 بايت على طول الـ LIKE pattern (الخطأ الحرفي حي:
// "LIKE or GLOB pattern too complex: SQLITE_ERROR") — مسارات الفئات (a/b/c)
// كيوصلو 55+ حرف → COUNT/Page/Search بالفئة كانو كيرميو 500 → صفحة الفئة
// كتبان «No products found» و الكاطالوگ كامل ماكيبانش فبلاصتو.
// الحل: مقارنات سلاسل صافية (= + substr) — بلا حد طول وبلا escaping —
// وكيلحقو زوج الفورمات المخلوطين فالبيانات:
//   · full-path rows (53,795 من الماستر): category = 'a/b/c'
//   · leaf rows (الاستيراد القديم المباشر فD1): category = 'c'
// للـ URL path p وآخر سگمنت L:
//   category = p                        (الورقة نفسها — full-path rows)
//   category >= p+'/' AND category < p+'0' (كل الأبناء — range بادئة صافية)
//   category = L                        (الصفوف القديمة leaf-only)
// idx-range-fix (2026-12-03): substr(category,1,?) = ? كان كيقتل الـ OR-optimization
// تاع SQLite (الـ EXPLAIN كان كيوقف على idx_products_stock + TEMP B-TREE فوق الجدول
// كامل ~54K صف/نداء). الـ range: '/' (0x2F) و '0' (0x30) متجاورين فالـ ASCII —
// "category >= p/' AND < p+'0'" = startsWith(p+'/') بالضبط، بلا ما بينهم حرف.
// EXPLAIN بعد ANALYZE: MULTI-INDEX OR فوق idx_products_browse (covering) ✓
// وحدة إضافية: substr ما كانش فيهاش prefix-collision تاع LIKE 'p%' — الـ range
// نفس الضمانة ('p-x' كيطلع برا الـ range حيت '-' < '/').
export function categoryMatchFrag(catParam: string): { frag: string; params: unknown[] } {
  const p = String(catParam || '').trim();
  const leaf = p.includes('/') ? (p.split('/').pop() as string) : p;
  const ps = `${p}/`;
  return {
    frag: '(category = ? OR category = ? OR (category >= ? AND category < ?))',
    params: [p, leaf, ps, `${p}0`],
  };
}

// ═══ DEADLINE GUARD (2026-12-07) — جذر الـ 504s المتقطعة (~300/يوم) ═══
// العلق الموثق: استعلام D1 كيقدر يعلق (بلا resolve بلا reject) — withRetry
// تاع الروت ما كيشوف حتى فشل (حيت ما كاين حتى throw) → الطلب كيبقى معلق
// حتى للـ wall-clock → 504 من الحافة. الحل هنا فالـ choke point الوحيد:
// deadline صارم 8s (القياسات الحية: القراءة العادية 50-300ms — الهامش ×25).
// Timeout → undefined = نفس العقد tri-state الموثق فوق (فشل D1) → withRetry
// كيعاود مرة وحدة → إلا بقى → المنادي كيرجع للمسار البديل الموثق (500) →
// withEdgeCache v3 كيخدم stale-if-error → الزبون كيشوف آخر نسخة صالحة بدل
// 504. الموقيت كيتصفى فكل الحالات (resolve/reject/timeout — حماية CPU-diet).
const D1_DEADLINE_MS = 8_000;

function withDeadline<T>(p: Promise<T>): Promise<T | undefined> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<undefined>((resolve) => {
      t = setTimeout(() => resolve(undefined), D1_DEADLINE_MS);
    }),
  ]).finally(() => {
    if (t !== undefined) clearTimeout(t);
  });
}

async function d1All(db: D1DatabaseLike, sql: string, params: unknown[] = []): Promise<Row[]> {
  const res = (await withDeadline(
    db.prepare(sql).bind(...params).all<Row>(),
  )) as { results?: Row[] } | undefined;
  return res?.results ?? [];
}

/** swatch_raw → swatches + withSwatches — كيمسح swatch_raw (shape drift حرس) */
function applySwatches(rows: Row[]): Row[] {
  for (const r of rows) {
    r.swatches = parseJsonArrayCol(r.swatch_raw as unknown);
    delete r.swatch_raw;
  }
  return withSwatches(rows);
}

/** PDP row → نفس شكل الباك: arrays JSON-parsed، booleans، ';'-arrays */
function shapePdp(row: Row): Row {
  const p: Row = { ...row };
  p.images = parseJsonColKeepRaw(p.images);
  p.variants = parseJsonColKeepRaw(p.variants);
  p.colors = parseJsonArrayCol(p.colors);
  p.sizes = parseJsonArrayCol(p.sizes);
  p.patterns = parseSemiArrayCol(p.patterns);
  p.colour_names = parseSemiArrayCol(p.colour_names);
  p.size_names = parseSemiArrayCol(p.size_names);
  p.stock_status = Boolean(p.stock_status);
  p.is_sourced = Boolean(p.is_sourced);
  return p;
}

/** فلاتر الكاتالوگ — مرآة buildCatalogFilters (facets بدل jsonb EXISTS) */
function buildCatalogFilters(q: URLSearchParams, params: unknown[]): string[] {
  const frags: string[] = [];
  const minP = parsePriceParam(q.get('minPrice'));
  const maxP = parsePriceParam(q.get('maxPrice'));
  if (minP !== null || maxP !== null) frags.push('price > 0'); // FIX-ZERO
  if (minP !== null) { params.push(minP); frags.push('price >= ?'); }
  if (maxP !== null) { params.push(maxP); frags.push('price <= ?'); }
  const colours = parseNamesParam(q.get('colour'), false);
  if (colours.length) {
    const ors = colours.map((name) => {
      params.push(`%|${escapeLikeSafe(name)}|%`);
      return 'facet_colors LIKE ? ESCAPE \'\\\'';
    });
    frags.push(ors.length === 1 ? ors[0] : `(${ors.join(' OR ')})`);
  }
  const sizes = parseNamesParam(q.get('size'), true);
  if (sizes.length) {
    const ors = sizes.map((name) => {
      params.push(`%|${escapeLikeSafe(name)}|%`);
      return 'facet_sizes LIKE ? ESCAPE \'\\\'';
    });
    frags.push(ors.length === 1 ? ors[0] : `(${ors.join(' OR ')})`);
  }
  return frags;
}

/** sortSqlFor — whitelist (بلا حقن) */
function sortSqlFor(q: URLSearchParams): string | null {
  return CATALOG_SORTS[String(q.get('sort') || '').trim().toLowerCase()] || null;
}

// mosaic — hash رقمي deterministic (بدل md5 — D1 ما فيهاش md5) — نفس الهدف: تنويع
// mosaic-h (2026-12-03): الـ hash ولّى عمود mosaic_h محسوب وقت الكتابة (shapeProductRow
// — نفس المعادلة حرفياً، backfill موثق فscripts/d1_mosaic_h*.py) + partial index
// idx_products_mosaic (WHERE stock_status=1). البار المفتوح: ROTATE-V1 كيبدا من صفحة
// عشوائية من ~2,276 → كاش KV لكل صفحة ماغاديش يضرب أبداً → الحل الصحيح = الترتيب فالـ
// index نفسو: seek ديال 24 صف بدل sort ديال ~54K فكل نداء (109K صف/نداء كانت القياس).
//   · البار الخاوي (الهوم/الـ feed): خطوتين — نفس نمط d1Related — Q1 ضيقة بـ
//     COVERING INDEX (بلا sort) تجيب 24 id، ثم Q2 بالـ PK. Parity مثبت 100%:
//     scripts/d1_mosaic_parity.py — نفس الصفوف بنفس الترتيب فoffsets 0/288/54288.
//   · البار بفلاتر/sort صريح: query وحدة كيفما كانت (نادر — الفلاتر client-side).
const MOSAIC_ORDER = 'mosaic_h ASC, id DESC';

// ═══ القراءات ═══

/** مرآة dbProduct — PDP كاملة من D1. null = 404 صادق. undefined = D1 غير متوفرة. */
export async function d1Product(pid: number): Promise<Row | null | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const cols = [...PDP_COLS_GUARANTEED, ...PDP_COLS_OPTIONAL].join(', ');
    const rows = await d1All(db, `SELECT ${cols} FROM products WHERE id = ? LIMIT 1`, [pid]);
    if (rows.length === 0) return null;
    return shapePdp(rows[0]);
  } catch (e) {
    console.warn(`[d1-catalog] d1Product(${pid}) failed — legacy fallback:`,
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbRelated — 3 مراحل (exact → base% → random) — LIMIT 8. */
export async function d1Related(pid: number): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const FIELDS = 'id, title, price, image_url, category';
    // stage1 — خطوتين (rel-idx-fix 2026-12-03): category بالـ PK (صف واحد) ثم
    // seek مباشر على idx_products_rel (category, id DESC WHERE stock_status=1).
    // CROSS JOIN القديم كان كيبلوك الـ planner: p خارجي → scan فوق idx_products_stock
    // (42,478 صف/نداء — 134M صف/24h = 82.7% ديال القراءات). دابا كيوقّف بعد 8.
    // نفس النتيجة حرفياً — CROSS JOIN مقلوب كيعطي نفس خطة الـ seek (تجربة EXPLAIN ✓).
    const base = await d1All(db, 'SELECT category FROM products WHERE id = ? LIMIT 1', [pid]);
    if (base.length === 0) return [];
    let rows: Row[] = [];
    let category: unknown = base[0].category;
    if (category !== null && category !== undefined && String(category) !== '') {
      rows = await d1All(
        db,
        `SELECT ${FIELDS} FROM products
         WHERE category = ? AND stock_status = 1 AND id != ?
         ORDER BY id DESC LIMIT 8`,
        [category, pid],
      );
    }
    const baseCategory = category ? String(category).split('-')[0] : '';
    if (rows.length < 8 && baseCategory) {
      const existingIds = rows.map((r) => Number(r.id));
      existingIds.push(pid);
      const idList = existingIds.map((n) => Number.isInteger(n) && n > 0 ? Math.trunc(n) : 0).filter((n) => n > 0).join(',') || '0';
      // range بدل LIKE 'base%' (rel-idx-fix) — LIKE بباراميتر عمرو ما كتستعمل
      // index فSQLite. الحد العلوي = آخر حرف ديال baseCategory +1 — أي سلسلة
      // كتبدا بـ bc كتقع ف [bc, bcNext) بالضبط (slug ASCII — نفس نتائج LIKE حرفياً).
      const bc = baseCategory;
      const bcNext = bc.slice(0, -1) + String.fromCharCode(bc.charCodeAt(bc.length - 1) + 1);
      const more = await d1All(
        db,
        `SELECT ${FIELDS} FROM products
         WHERE id NOT IN (${idList}) AND category >= ? AND category < ? AND stock_status = 1
         ORDER BY id DESC LIMIT ?`,
        [bc, bcNext, 8 - rows.length],
      );
      rows = [...rows, ...more];
    }
    if (rows.length < 8) {
      const existingIds = rows.map((r) => Number(r.id));
      existingIds.push(pid);
      const idList = existingIds.map((n) => Number.isInteger(n) && n > 0 ? Math.trunc(n) : 0).filter((n) => n > 0).join(',') || '0';
      const random = await d1All(
        db,
        `SELECT ${FIELDS} FROM products
         WHERE id NOT IN (${idList}) AND stock_status = 1
         ORDER BY RANDOM() LIMIT ?`,
        [8 - rows.length],
      );
      rows = [...rows, ...random];
    }
    return rows;
  } catch (e) {
    console.warn(`[d1-catalog] d1Related(${pid}) failed — legacy fallback:`,
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbProductsLimit — سقف 50 + swatches + created_at. */
export async function d1ProductsLimit(limit: number): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const cap = Math.min(Math.max(1, Math.floor(limit) || 1), 50);
    const rows = await d1All(
      db,
      `SELECT id, title, price, original_price, image_url, category, video_url, swatch_raw, created_at
       FROM products WHERE stock_status = 1
       ORDER BY sort_order ASC, id DESC LIMIT ?`,
      [cap],
    );
    return applySwatches(rows);
  } catch (e) {
    console.warn('[d1-catalog] d1ProductsLimit failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

// ═══ REELS-V1 (2026-12-14) — Watch & Shop Reels ═══
// كل المنتجات اللي عندهم فيديو (in-stock) — الترتيب: الأكثر مبيعاً أولاً.
// سابقاً: القسم كان كياخد غير أول 8 من feed الهوم (أغلبهم بلا فيديو → خاوي).
// صفحات 120/نداء · الـ client كيطلب الصفحات اللي موراها (sentinel) — الكاتالوگ
// كيقدر يكبر (backfill CJ) بلا ما نتكسر. الكاش على الحافة 30د — السكان بلاش.
const REELS_PER_PAGE = 120;
const REELS_MAX_PAGES = 100; // سقف أمان — 12k فيديو

export async function d1Reels(page: number): Promise<Row | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const p = Math.min(Math.max(1, Math.floor(page) || 1), REELS_MAX_PAGES);
    const offset = (p - 1) * REELS_PER_PAGE;
    const where = 'stock_status = 1 AND video_url IS NOT NULL AND video_url != \'\'';
    const items = await d1All(
      db,
      `SELECT id, title, price, original_price, image_url, category, video_url
       FROM products WHERE ${where}
       ORDER BY sales_count DESC, id DESC LIMIT ? OFFSET ?`,
      [REELS_PER_PAGE, offset],
    );
    const cnt = await d1All(db, `SELECT COUNT(*) AS n FROM products WHERE ${where}`);
    const total = Number((cnt[0] as { n?: unknown } | undefined)?.n ?? items.length);
    return { items, total, hasMore: offset + items.length < total };
  } catch (e) {
    console.warn('[d1-catalog] d1Reels failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbSettings — store_settings من D1 (الجدول كيتعمر بpush-categories-settings.mjs). */
export async function d1Settings(): Promise<Row | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const inList = PUBLIC_SETTING_KEYS.map((k) => `'${k.replace(/'/g, "''")}'`).join(',');
    const rows = await d1All(db, `SELECT key, value FROM store_settings WHERE key IN (${inList})`);
    const settings: Row = {};
    for (const row of rows) {
      const key = String(row.key);
      if (PUBLIC_LIST_KEYS.includes(key)) {
        try {
          const parsed = Array.isArray(row.value) ? row.value : JSON.parse(String(row.value));
          settings[key] = Array.isArray(parsed)
            ? (parsed as unknown[]).filter((x) => typeof x === 'string').slice(0, 100)
            : [];
        } catch {
          settings[key] = [];
        }
      } else {
        settings[key] = row.value === 'true';
      }
    }
    return settings;
  } catch (e) {
    console.warn('[d1-catalog] d1Settings failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCategorySeo — سطر واحد بslug من categories (D1). */
export async function d1CategorySeo(slugPath: string): Promise<Row | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  const raw = String(slugPath || '').toLowerCase().trim();
  const slug = raw.split('/').filter(Boolean).pop() || '';
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) return { found: false, slug };
  try {
    const rows = await d1All(
      db,
      `SELECT slug, name, level,
              seo_title AS "seo_title", seo_h1 AS "seo_h1",
              seo_meta_description AS "seo_meta_description",
              seo_content AS "seo_content", seo_faqs AS "seo_faqs",
              seo_content_version AS "seo_content_version"
         FROM categories
        WHERE slug = ?
        ORDER BY level ASC, id ASC
        LIMIT 1`,
      [slug],
    );
    return rows.length ? { found: true, ...rows[0] } : { found: false, slug };
  } catch (e) {
    console.warn('[d1-catalog] d1CategorySeo failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbProductsMinimal — {id, created_at} chunks (sitemap). */
export async function d1ProductsMinimal(
  page: number,
): Promise<{ page: number; chunkSize: number; count: number; total: number; products: Row[] } | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const p = Math.max(1, Math.floor(page) || 1);
    const rows = await d1All(
      db,
      `SELECT id, created_at FROM products WHERE stock_status = 1
       ORDER BY sales_count DESC, id DESC
       LIMIT ${MINIMAL_CHUNK} OFFSET ${(p - 1) * MINIMAL_CHUNK}`,
    );
    const totalRows = await d1All(db, 'SELECT COUNT(*) AS total FROM products WHERE stock_status = 1');
    return {
      page: p,
      chunkSize: MINIMAL_CHUNK,
      count: rows.length,
      total: Number(totalRows[0]?.total ?? 0),
      products: rows,
    };
  } catch (e) {
    console.warn('[d1-catalog] d1ProductsMinimal failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCatalogPage — page mode (category) + mosaic — نفس الفلاتر حرفياً. */
export async function d1CatalogPage(q: URLSearchParams): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const page = Math.max(1, parseInt(q.get('page') || '1', 10) || 1);
    const cat = (q.get('category') || '').trim();
    const cols = 'id, title, price, original_price, image_url, category, video_url, swatch_raw';
    if (cat && cat !== 'All') {
      const cm = categoryMatchFrag(cat); // catpath-fix — بلا LIKE (حد 50 بايت فD1)
      const params: unknown[] = [...cm.params];
      const whereExtra = buildCatalogFilters(q, params);
      const sortSql = sortSqlFor(q);
      params.push(CATALOG_PER, (page - 1) * CATALOG_PER);
      const rows = await d1All(
        db,
        `SELECT ${cols}
         FROM products WHERE stock_status = 1 AND ${cm.frag}
         ${whereExtra.length ? 'AND ' + whereExtra.join(' AND ') : ''}
         ${sortSql ? 'ORDER BY ' + sortSql : 'ORDER BY sort_order ASC, id DESC'}
         LIMIT ? OFFSET ?`,
        params,
      );
      return applySwatches(rows);
    }
    const mosaicParams: unknown[] = [];
    const mosaicWhere = buildCatalogFilters(q, mosaicParams);
    const mosaicSort = sortSqlFor(q);
    mosaicParams.push(CATALOG_PER, (page - 1) * CATALOG_PER);
    // mosaic-h — البار الخاوي (الهوم + feed بلا فلاتر): خطوتين فوق idx_products_mosaic
    if (!mosaicWhere.length && !mosaicSort) {
      const idRows = await d1All(
        db,
        `SELECT id FROM products WHERE stock_status = 1
         ORDER BY mosaic_h ASC, id DESC
         LIMIT ? OFFSET ?`,
        [CATALOG_PER, (page - 1) * CATALOG_PER],
      );
      if (idRows.length === 0) return [];
      const idList = idRows
        .map((r) => Number(r.id))
        .filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647)
        .join(',');
      const rows = idList
        ? await d1All(
            db,
            `SELECT ${cols} FROM products WHERE id IN (${idList}) ORDER BY mosaic_h ASC, id DESC`,
          )
        : [];
      return applySwatches(rows);
    }
    const rows = await d1All(
      db,
      `SELECT ${cols}
       FROM products WHERE stock_status = 1
       ${mosaicWhere.length ? 'AND ' + mosaicWhere.join(' AND ') : ''}
       ORDER BY ${mosaicSort || MOSAIC_ORDER}
       LIMIT ? OFFSET ?`,
      mosaicParams,
    );
    return applySwatches(rows);
  } catch (e) {
    console.warn('[d1-catalog] d1CatalogPage failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCatalogCount — عدّاد الفئة الصادق. */
export async function d1CatalogCount(q: URLSearchParams): Promise<{ count: number } | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const cat = (q.get('category') || '').trim();
    const countParams: unknown[] = [];
    const countWhere = buildCatalogFilters(q, countParams);
    let sqlText: string;
    let cParams: unknown[];
    if (cat && cat !== 'All') {
      const cm = categoryMatchFrag(cat); // catpath-fix — بلا LIKE (حد 50 بايت فD1)
      cParams = [...cm.params, ...countParams];
      sqlText = `SELECT COUNT(*) AS n FROM products WHERE stock_status = 1 AND ${cm.frag}${countWhere.length ? ' AND ' + countWhere.join(' AND ') : ''}`;
    } else {
      cParams = countParams;
      sqlText = `SELECT COUNT(*) AS n FROM products WHERE stock_status = 1${countWhere.length ? ' AND ' + countWhere.join(' AND ') : ''}`;
    }
    const rows = await d1All(db, sqlText, cParams);
    return { count: Number(rows[0]?.n ?? 0) };
  } catch (e) {
    console.warn('[d1-catalog] d1CatalogCount failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCatalogSearch — بحث/تصنيف صارم — سقف 200. */
export async function d1CatalogSearch(q: URLSearchParams): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const search = q.get('search') || '';
    const category = q.get('category') || 'All';
    let query = `SELECT id, title, price, original_price, image_url, category, video_url, swatch_raw FROM products WHERE stock_status = 1`;
    const params: unknown[] = [];
    if (search) {
      params.push(`%${escapeLikeSafe(search)}%`); // FIX-LIKE
      query += ` AND title LIKE ? ESCAPE '\\'`;
    }
    if (category !== 'All') {
      const cm = categoryMatchFrag(category); // catpath-fix — بلا LIKE (حد 50 بايت فD1)
      params.push(...cm.params);
      query += ` AND ${cm.frag}`;
    }
    query += ` ORDER BY sort_order ASC, id DESC LIMIT 200`;
    const rows = await d1All(db, query, params);
    return applySwatches(rows);
  } catch (e) {
    console.warn('[d1-catalog] d1CatalogSearch failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCatalogFull — bare — سقف 5000 — بلا سواتشات عمداً (نفس الباك). */
export async function d1CatalogFull(): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    return await d1All(
      db,
      `SELECT id, title, price, original_price, image_url, category, video_url, created_at
       FROM products WHERE stock_status = 1 ORDER BY sort_order ASC, id DESC LIMIT 5000`,
    );
  } catch (e) {
    console.warn('[d1-catalog] d1CatalogFull failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbDeals — is_sourced سقف 10. */
export async function d1Deals(): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    return await d1All(
      db,
      'SELECT id, title, price, original_price, image_url FROM products WHERE stock_status = 1 AND is_sourced = 1 ORDER BY id DESC LIMIT 10',
    );
  } catch (e) {
    console.warn('[d1-catalog] d1Deals failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbProductsByIds — المفضلة — سقف 100. */
export async function d1ProductsByIds(idsParam: string): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const ids = String(idsParam || '')
      .split(',')
      .map((s) => parseInt(s, 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647)
      .slice(0, 100);
    if (ids.length === 0) return [];
    const rows = await d1All(
      db,
      `SELECT id, title, price, original_price, image_url, category, video_url, swatch_raw
       FROM products
       WHERE stock_status = 1 AND id IN (${ids.join(',')})
       ORDER BY sort_order ASC, id DESC
       LIMIT 100`,
    );
    return applySwatches(rows);
  } catch (e) {
    console.warn('[d1-catalog] d1ProductsByIds failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbCategoriesTree — شجرة الفئات + صور ممثلة (categories + category_images). */
export async function d1CategoriesTree(): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const rows = await d1All(
      db,
      'SELECT id, level, name, slug, parent_id, cj_category_id FROM categories ORDER BY level ASC, name ASC',
    );
    if (rows.length === 0) return undefined; // جدول خاوي = push مازال — legacy fallback
    const byId = new Map<string, Row>();
    for (const row of rows) {
      byId.set(String(row.id), {
        id: row.id, name: row.name, slug: row.slug,
        cjCategoryId: row.cj_category_id, children: [],
      });
    }
    const roots: Row[] = [];
    for (const row of rows) {
      const node = byId.get(String(row.id));
      if (!node) continue;
      if (row.parent_id && byId.has(String(row.parent_id))) {
        (byId.get(String(row.parent_id))!.children as unknown[]).push(node);
      } else if (!row.parent_id) {
        roots.push(node);
      }
    }
    // صور ممثلة — category_images (مرآة category_images_mv — نفس الشكل slug/image_url)
    try {
      const imgs = await d1All(db, 'SELECT slug, image_url FROM category_images');
      const imgMap = new Map<string, string | null>();
      for (const r of imgs) imgMap.set(String(r.slug), (r.image_url as string) ?? null);
      const attach = (nodes: Row[]) => {
        for (const n of nodes || []) {
          if (!n?.slug) continue;
          n.image_url = imgMap.get(String(n.slug)) || null;
          const children = n.children as Row[] | undefined;
          if (Array.isArray(children) && children.length) {
            attach(children);
            if (!n.image_url) n.image_url = children.find((c) => c.image_url)?.image_url || null;
          }
        }
      };
      attach(roots);
    } catch (e) {
      console.warn('[d1-catalog] categories image enrichment failed:',
        e instanceof Error ? e.message : e); // بلا صمت — الشجرة كترجع بلا صور
    }
    return roots;
  } catch (e) {
    console.warn('[d1-catalog] d1CategoriesTree failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** مرآة dbSearch — سقف 5. */
export async function d1Search(q: string): Promise<Row[] | undefined> {
  const db = await getD1();
  if (!db) return undefined;
  try {
    const safe = String(q || '').replace(/[%_]/g, '\\$&'); // نفس hygiene الباك
    if (safe.length < 1) return [];
    return await d1All(
      db,
      `SELECT id, title, price, image_url FROM products WHERE stock_status = 1 AND title LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 5`,
      [`%${safe}%`],
    );
  } catch (e) {
    console.warn('[d1-catalog] d1Search failed — legacy fallback:',
      e instanceof Error ? e.message : e);
    return undefined;
  }
}
