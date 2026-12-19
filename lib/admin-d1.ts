// lib/admin-d1.ts — Phase II: دوال الأعمال الإدارية على D1 (بدل دوال PG المضيقة)
// ═══════════════════════════════════════════════════════════════════════
// التحجير 2026-12-01: phasei_*/phasef_* كانوا SECURITY DEFINER على Supabase
// (RW_DATABASE_URL الميت) — البدل: نفس العقد حرفياً بـ SQL صريح على env.DB.
// القواعد:
//   · صفر SQL حر من الـ body — كلش parameters (?)
//   · الحراس نفسهم: price floor 9.99 · original > price · percentage ≤ 90 ·
//     fixed ≤ 1000 · duplicate coupon → 400 · last_enabled_gateway · bad_input
//   · كل تغيير إداري كيتسجل في system_events (d1LogEvent — audit trail)
//   · التواريخ SQLite: datetime('now') — النصوص JSON: JSON.stringify
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import type { D1DatabaseLike } from './d1';
import type { ProductPayload } from './admin-product';
import { SQLITE_VARIANT_RETAIL_RECALC } from './variant-pricing';

type Row = Record<string, unknown>;

// ─── هيلبرز D1 ───────────────────────────────────────────────────────────
export async function d1All(db: D1DatabaseLike, sql: string, params: unknown[] = []): Promise<Row[]> {
  const res = (await db.prepare(sql).bind(...params).all<Row>()) as { results?: Row[] };
  return res?.results ?? [];
}

export async function d1Run(db: D1DatabaseLike, sql: string, params: unknown[] = []): Promise<void> {
  await db.prepare(sql).bind(...params).run();
}

export async function d1First(db: D1DatabaseLike, sql: string, params: unknown[] = []): Promise<Row | null> {
  const rows = await d1All(db, sql, params);
  return rows[0] ?? null;
}

/** audit trail موحد — fail-open (التسجيل ما كيحبسش العملية أبداً) */
export async function d1LogEvent(
  db: D1DatabaseLike,
  eventType: string,
  details: Row,
  orderId: number | null = null,
  severity: 'info' | 'warning' | 'error' = 'info',
): Promise<void> {
  try {
    await d1Run(
      db,
      `INSERT INTO system_events (event_type, details, severity, order_id)
       VALUES (?, ?, ?, ?)`,
      [String(eventType).slice(0, 120), JSON.stringify(details ?? {}), severity, orderId],
    );
  } catch (e) {
    console.warn('[admin-d1] logEvent failed (fail-open):', e instanceof Error ? e.message : e);
  }
}

function parseJsonArr(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [];
    } catch { return []; }
  }
  return [];
}

/** orders row → شكل اللوحة (total AS total_amount + halt_details مجمعة) */
function shapeOrder(r: Row): Row {
  const o: Row = { ...r };
  o.total_amount = Number(o.total ?? 0);
  delete o.total;
  if (o.halt_reason) {
    o.halt_details = {
      reason: o.halt_reason,
      number: o.halt_number ?? '',
      probeStatus: o.halt_probe_status ?? '',
      probeOrderNum: o.halt_probe_order_num ?? '',
    };
  }
  return o;
}

const ORDER_LIST_COLS = `id, order_number, status, payment_method, currency,
  total, customer_email, customer_name, customer_phone, shipping_address,
  items, receipt_url, cj_order_number, exchange_token, tracking_number,
  verified_amount, declared_amount, verification_mismatch, reject_reason,
  halt_reason, halt_number, halt_probe_status, halt_probe_order_num,
  user_id, utm_source, utm_medium, utm_campaign, click_id, created_at, updated_at`;

// ═══════════════════════════════════════════════════════════════════════
// الطلبات — أطابور الإنقاذ + BaridiMob
// ═══════════════════════════════════════════════════════════════════════

/** paid بلا رقم CJ بلا exchange_token — bare array (عقد failed-orders) */
export async function adminFailedOrdersList(db: D1DatabaseLike): Promise<Row[]> {
  const rows = await d1All(
    db,
    `SELECT ${ORDER_LIST_COLS} FROM orders
      WHERE status = 'paid'
        AND (cj_order_number IS NULL OR cj_order_number = '')
        AND (exchange_token IS NULL OR exchange_token = '')
      ORDER BY id DESC LIMIT 200`,
  );
  return rows.map(shapeOrder);
}

/** طوابور BaridiMob/manual — bare array (نفس عقد الباك القديم) */
export async function adminManualOrdersList(db: D1DatabaseLike): Promise<Row[]> {
  const rows = await d1All(
    db,
    `SELECT ${ORDER_LIST_COLS} FROM orders
      WHERE status = 'manual'
      ORDER BY id DESC LIMIT 200`,
  );
  return rows.map(shapeOrder);
}

/**
 * BaridiMob approve — v2 verification إجبارية (verified/declared/mismatch audit).
 * bad_status → 409 · not_found → 404.
 */
export async function adminManualApprove(
  db: D1DatabaseLike,
  orderId: number,
  verified: number,
  declared: number,
  mismatch: boolean,
): Promise<Row> {
  const row = await d1First(db, 'SELECT id, status FROM orders WHERE id = ?', [orderId]);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'manual') return { ok: false, error: 'bad_status', status: row.status };
  await d1Run(
    db,
    `UPDATE orders
        SET verified_amount = ?, declared_amount = ?, verification_mismatch = ?,
            total = ?, status = 'paid', updated_at = datetime('now')
      WHERE id = ? AND status = 'manual'`,
    [verified, declared, mismatch ? 1 : 0, verified, orderId],
  );
  await d1LogEvent(db, 'ADMIN_MANUAL_APPROVED', { verified, declared, mismatch }, orderId, 'info');
  return { ok: true, message: 'Order approved' };
}

/** BaridiMob reject — سبب إلغاء إجباري (audit trail) */
export async function adminManualReject(
  db: D1DatabaseLike,
  orderId: number,
  reason: string,
): Promise<Row> {
  const row = await d1First(db, 'SELECT id, status FROM orders WHERE id = ?', [orderId]);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'manual') return { ok: false, error: 'bad_status', status: row.status };
  await d1Run(
    db,
    `UPDATE orders SET reject_reason = ?, status = 'cancelled', updated_at = datetime('now')
      WHERE id = ? AND status = 'manual'`,
    [reason, orderId],
  );
  await d1LogEvent(db, 'ADMIN_MANUAL_REJECTED', { reason }, orderId, 'warning');
  return { ok: true, message: 'Order rejected' };
}

/** manual→paid ثم كرون */15/* reconcile كيجمعو — 409 على السلبيات الدلالية */
export async function adminRetryFulfillment(db: D1DatabaseLike, orderId: number): Promise<Row> {
  const row = await d1First(
    db,
    'SELECT id, status, exchange_token, cj_order_number FROM orders WHERE id = ?',
    [orderId],
  );
  if (!row) return { ok: false, error: 'not_found' };
  if (row.exchange_token) return { ok: false, error: 'exchange_order' };
  if (row.cj_order_number) return { ok: false, error: 'already_booked' };
  if (row.status !== 'manual' && row.status !== 'paid') {
    return { ok: false, error: 'bad_status', status: row.status };
  }
  if (row.status === 'manual') {
    await d1Run(
      db,
      `UPDATE orders SET status = 'paid', updated_at = datetime('now') WHERE id = ?`,
      [orderId],
    );
    await d1LogEvent(db, 'ADMIN_RETRY_FULFILLMENT', { from: 'manual', to: 'paid' }, orderId, 'info');
  }
  return { ok: true, message: 'Order fulfillment retry initiated in background!' };
}

// ═══════════════════════════════════════════════════════════════════════
// المنتجات — Lightning Deal · إخفاء · تصنيف · CRUD · بحث · فيديوهات
// ═══════════════════════════════════════════════════════════════════════

/** Lightning Deal ⚡ — الرد {is_sourced} */
export async function adminToggleDeal(db: D1DatabaseLike, pid: number): Promise<Row> {
  const row = await d1First(
    db,
    'UPDATE products SET is_sourced = CASE WHEN is_sourced = 1 THEN 0 ELSE 1 END WHERE id = ? RETURNING is_sourced',
    [pid],
  );
  if (!row) return { ok: false, error: 'not_found' };
  await d1LogEvent(db, 'ADMIN_TOGGLE_DEAL', { pid, is_sourced: row.is_sourced });
  return { is_sourced: row.is_sourced };
}

/** إخفاء من المتجر (بلا DELETE فعلي — SELFHEAL pattern) — الرد {ok,id} */
export async function adminHideProduct(db: D1DatabaseLike, pid: number): Promise<Row> {
  const row = await d1First(
    db,
    `UPDATE products SET stock_status = 0, updated_at = datetime('now')
      WHERE id = ? RETURNING id`,
    [pid],
  );
  if (!row) return { ok: false, error: 'not_found' };
  await d1LogEvent(db, 'ADMIN_HIDE_PRODUCT', { pid });
  return { ok: true, id: row.id };
}

/** حراس مشتركين add/update — نفس دوال PG (price floor 9.99 · original > price · title) */
function productGuards(p: ProductPayload): string | null {
  if (!p.title) return 'title_required';
  if (!Number.isFinite(p.price) || p.price < 9.99) return 'price_floor';
  if (p.original !== null && Number.isFinite(p.original) && p.original <= p.price) return 'original_below_price';
  return null;
}

export async function adminAddProduct(db: D1DatabaseLike, p: ProductPayload): Promise<Row> {
  const guard = productGuards(p);
  if (guard) return { ok: false, error: guard, floor: guard === 'price_floor' ? 9.99 : undefined };
  const row = await d1First(
    db,
    `INSERT INTO products (title, price, original_price, image_url, images, description,
       material, colors, sizes, category, stock_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))
     RETURNING id`,
    [
      p.title, p.price, p.original, p.image_url, JSON.stringify(p.images),
      p.description, p.material, JSON.stringify(p.colors), JSON.stringify(p.sizes), p.category,
    ],
  );
  if (!row) return { ok: false, error: 'insert_failed' };
  await d1LogEvent(db, 'ADMIN_ADD_PRODUCT', { id: row.id, title: p.title.slice(0, 100) });
  return { ok: true, id: row.id };
}

export async function adminUpdateProduct(db: D1DatabaseLike, pid: number, p: ProductPayload): Promise<Row> {
  const guard = productGuards(p);
  if (guard) return { ok: false, error: guard, floor: guard === 'price_floor' ? 9.99 : undefined };
  const row = await d1First(
    db,
    `UPDATE products
        SET title = ?, price = ?, original_price = ?, image_url = ?, images = ?,
            description = ?, material = ?, colors = ?, sizes = ?, category = ?,
            updated_at = datetime('now')
      WHERE id = ? RETURNING id`,
    [
      p.title, p.price, p.original, p.image_url, JSON.stringify(p.images),
      p.description, p.material, JSON.stringify(p.colors), JSON.stringify(p.sizes), p.category, pid,
    ],
  );
  if (!row) return { ok: false, error: 'not_found' };
  // 💰 [F107] السعر تبدل من الأدمن → معايرة retailPrice للفاريانتات (نفس سياسة
  // الموقع — anchor = السعر الجديد · أرضية 9.99). fail-open: فشلها ما كيوقفش
  // التعديل (المنتج بلا فاريانتات = 0 rows عادي).
  try {
    await d1All(db, SQLITE_VARIANT_RETAIL_RECALC, [pid]);
  } catch {
    /* fail-open */
  }
  await d1LogEvent(db, 'ADMIN_UPDATE_PRODUCT', { pid, title: p.title.slice(0, 100) });
  return { ok: true, id: row.id };
}

/** {category: slugPath} — leaf slug كيتحقق من categories — bad_category → 400 */
export async function adminSetProductCategory(
  db: D1DatabaseLike,
  pid: number,
  category: string,
): Promise<Row> {
  const slug = String(category).toLowerCase().trim().split('/').filter(Boolean).pop() || '';
  if (!slug || !/^[a-z0-9-]{1,80}$/.test(slug)) return { ok: false, error: 'bad_category' };
  const cat = await d1First(db, 'SELECT id, slug FROM categories WHERE slug = ? LIMIT 1', [slug]);
  if (!cat) return { ok: false, error: 'bad_category' };
  // catpath-fix (2026-12-03): الكتابة بالمسار الكامل 'l1/l2/l3' — نفس فورما الماستر.
  // السلسلة كتجي فسؤال واحد (recursive CTE من الورقة للجذر) — الشجرة 3 مستويات.
  const chain = await d1All(
    db,
    `WITH RECURSIVE up(id, slug, parent_id) AS (
       SELECT id, slug, parent_id FROM categories WHERE slug = ?
       UNION ALL
       SELECT c.id, c.slug, c.parent_id FROM categories c JOIN up u ON c.id = u.parent_id
     ) SELECT slug FROM up`,
    [slug],
  );
  const slugs = chain.map((r) => String(r.slug)).filter(Boolean);
  const stored = slugs.length ? slugs.reverse().join('/') : slug;
  const row = await d1First(
    db,
    `UPDATE products SET category = ?, updated_at = datetime('now') WHERE id = ? RETURNING id`,
    [stored, pid],
  );
  if (!row) return { ok: false, error: 'not_found' };
  await d1LogEvent(db, 'ADMIN_SET_CATEGORY', { pid, category: stored, slug });
  return { ok: true, id: row.id, category: stored };
}

/**
 * آخر 30 منتج / بحث بالعنوان أو ID — bare array
 * 🩹 audit 2026-12-08 (manage wipe): SELECT كان بلا original_price/images/colors/sizes/
 *   description/material → المودال كيتفتح بالحقول خاوية → أي Save كيمسحهم فعلياً.
 *   دابا: كاملين + images/colors/sizes كيتحولو من JSON strings لأطواق (الصفحة كتوقع
 *   Array.isArray) — حفظ بلا فقدان.
 */
const PRODUCT_EDIT_COLS = `id, title, price, original_price, image_url, images, description,
  material, colors, sizes, category, stock_status, is_sourced, sales_count`;

function shapeProductEdit(r: Row): Row {
  const o: Row = { ...r };
  for (const k of ['images', 'colors', 'sizes'] as const) {
    const v = o[k];
    if (typeof v === 'string' && v.trim()) {
      try {
        const parsed = JSON.parse(v) as unknown;
        o[k] = Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
      } catch {
        o[k] = [];
      }
    } else if (!Array.isArray(v)) {
      o[k] = [];
    }
  }
  return o;
}

export async function adminSearchProducts(db: D1DatabaseLike, q: string): Promise<Row[]> {
  const clean = String(q ?? '').trim();
  if (/^\d{1,10}$/.test(clean)) {
    const rows = await d1All(
      db,
      `SELECT ${PRODUCT_EDIT_COLS}
         FROM products WHERE id = ? ORDER BY id DESC LIMIT 30`,
      [Number(clean)],
    );
    return rows.map(shapeProductEdit);
  }
  const like = `%${clean.replace(/^%+|%+$/g, '').slice(0, 100)}%`;
  const rows = await d1All(
    db,
    `SELECT ${PRODUCT_EDIT_COLS}
       FROM products WHERE title LIKE ? ORDER BY sales_count DESC, id DESC LIMIT 30`,
    [like],
  );
  return rows.map(shapeProductEdit);
}

// ─── الفيديوهات ──────────────────────────────────────────────────────────

/** المنتجات اللي عندها فيديو نشط — bare array */
export async function adminVideosList(db: D1DatabaseLike): Promise<Row[]> {
  return d1All(
    db,
    `SELECT id, title, video_url, cj_product_id, sales_count FROM products
      WHERE video_url IS NOT NULL AND video_url != ''
      ORDER BY id DESC LIMIT 100`,
  );
}

/** الأولوية: بلا URL + CJ مؤكد — الأكثر مبيعاً أولاً — الرد [{pid}] */
export async function adminVideoPickMissing(db: D1DatabaseLike, batch: number): Promise<Row[]> {
  return d1All(
    db,
    `SELECT cj_product_id AS pid FROM products
      WHERE cj_product_id IS NOT NULL AND cj_product_id != ''
        AND (video_url IS NULL OR video_url = '')
      ORDER BY sales_count DESC, id DESC LIMIT ?`,
    [Math.max(1, Math.min(50, batch))],
  );
}

export async function adminVideoApply(db: D1DatabaseLike, pid: string, videoUrl: string): Promise<Row> {
  const row = await d1First(
    db,
    `UPDATE products SET video_url = ?, updated_at = datetime('now')
      WHERE cj_product_id = ? RETURNING id`,
    [videoUrl.slice(0, 1000), pid],
  );
  if (!row) return { ok: false, error: 'not_found' };
  await d1LogEvent(db, 'ADMIN_VIDEO_APPLY', { pid, has_url: true });
  return { ok: true, id: row.id };
}

/** إزالة الفيديو من منتج (المنتج يبقى في المتجر) — الرد {ok} */
export async function adminClearVideo(db: D1DatabaseLike, pid: number): Promise<Row> {
  const row = await d1First(
    db,
    `UPDATE products SET video_url = NULL, updated_at = datetime('now') WHERE id = ? RETURNING id`,
    [pid],
  );
  if (!row) return { ok: false, error: 'not_found' };
  await d1LogEvent(db, 'ADMIN_CLEAR_VIDEO', { pid });
  return { ok: true };
}

// ═══════════════════════════════════════════════════════════════════════
// الكوبونات · البوابات · الريفيوهات · الإعدادات · system_events
// ═══════════════════════════════════════════════════════════════════════

/** حراس الدالة: code regex · percentage ≤ 90 · fixed ≤ 1000 · duplicate → 400 */
export async function adminAddCoupon(
  db: D1DatabaseLike,
  code: string,
  type: string,
  value: number,
): Promise<Row> {
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return { ok: false, error: 'bad_code' };
  if (type !== 'percentage' && type !== 'fixed') return { ok: false, error: 'bad_type' };
  if (!Number.isFinite(value) || value <= 0) return { ok: false, error: 'bad_value' };
  if (type === 'percentage' && value > 90) return { ok: false, error: 'percentage_max_90' };
  if (type === 'fixed' && value > 1000) return { ok: false, error: 'fixed_max_1000' };
  const dup = await d1First(db, 'SELECT code FROM coupons WHERE code = ?', [code]);
  if (dup) return { ok: false, error: 'duplicate' };
  await d1Run(
    db,
    `INSERT INTO coupons (code, discount_type, discount_value, is_active, used_count)
     VALUES (?, ?, ?, 1, 0)`,
    [code, type, value],
  );
  await d1LogEvent(db, 'ADMIN_ADD_COUPON', { code, type, value });
  return { ok: true, code, message: 'Coupon activated successfully!' };
}

/** ريفيو موثّق من اللوحة — verified=true (نفس سلوك الباك القديم) */
export async function adminAddReview(
  db: D1DatabaseLike,
  productId: number,
  author: string,
  rating: number,
  content: string,
): Promise<Row> {
  const prod = await d1First(db, 'SELECT id FROM products WHERE id = ?', [productId]);
  if (!prod) return { ok: false, error: 'not_found' };
  await d1Run(
    db,
    `INSERT INTO reviews (product_id, author, rating, content, verified, created_at)
     VALUES (?, ?, ?, ?, 1, datetime('now'))`,
    [productId, author, rating, content],
  );
  await d1LogEvent(db, 'ADMIN_ADD_REVIEW', { product_id: productId, rating });
  return { ok: true, message: 'Review added successfully!' };
}

/** حرس last_enabled_gateway — {enabled: boolean} إجباري */
export async function adminGatewayToggle(
  db: D1DatabaseLike,
  key: string,
  enabled: boolean,
): Promise<Row> {
  const row = await d1First(db, 'SELECT gateway_key, enabled FROM payment_gateways WHERE gateway_key = ?', [key]);
  if (!row) return { ok: false, error: 'not_found' };
  if (!enabled) {
    const others = await d1First(
      db,
      'SELECT COUNT(*) AS n FROM payment_gateways WHERE enabled = 1 AND gateway_key != ?',
      [key],
    );
    if (Number(others?.n ?? 0) === 0) return { ok: false, error: 'last_enabled_gateway' };
  }
  await d1Run(
    db,
    'UPDATE payment_gateways SET enabled = ? WHERE gateway_key = ?',
    [enabled ? 1 : 0, key],
  );
  await d1LogEvent(db, 'ADMIN_GATEWAY_TOGGLE', { gateway_key: key, enabled });
  return { ok: true, gateway_key: key, enabled };
}

/** GET /admin/settings — كل store_settings (عقد اللوحة: كائن key→value) */
export async function adminSettingsGet(db: D1DatabaseLike): Promise<Row> {
  const rows = await d1All(db, 'SELECT key, value FROM store_settings ORDER BY key ASC');
  const out: Row = {};
  for (const r of rows) out[String(r.key)] = r.value;
  return out;
}

/** PUT /admin/settings/[key] — key محدود + value ≤ 10KB (نفس حدود rpc) */
export async function adminSettingsPut(
  db: D1DatabaseLike,
  key: string,
  value: string,
): Promise<Row> {
  if (!/^[a-z0-9_]{1,80}$/.test(key)) return { ok: false, error: 'bad_key' };
  if (typeof value !== 'string' || value.length > 10_000) return { ok: false, error: 'bad_value' };
  await d1Run(
    db,
    `INSERT INTO store_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
  await d1LogEvent(db, 'ADMIN_SETTING_SET', { key, length: value.length });
  return { ok: true, key };
}

/** GET /admin/system-events?limit=&type= — {events:[...]} (عقد اللوحة) */
export async function adminSystemEvents(
  db: D1DatabaseLike,
  limit: number,
  type: string | null,
): Promise<Row> {
  const lim = Math.max(1, Math.min(200, Math.floor(limit) || 50));
  const rows = type
    ? await d1All(
        db,
        `SELECT id, event_type, details, severity, order_id, created_at FROM system_events
          WHERE event_type = ? ORDER BY id DESC LIMIT ?`,
        [type.slice(0, 120), lim],
      )
    : await d1All(
        db,
        `SELECT id, event_type, details, severity, order_id, created_at FROM system_events
          ORDER BY id DESC LIMIT ?`,
        [lim],
      );
  return { events: rows };
}
