// app/api/phasec-db/route.ts — Phase III: جسر DB للـ Rust worker (laclarc-api) على D1
// ═══════════════════════════════════════════════════════════════════════
// المسار: Rust worker (rpc.laclarc.com) → هاد الجسر → D1 laclarc-catalog مباشرة
// (كان Supabase عبر postgres.js بدور laclarc_rw — عهد ميت؛ Phase III: env.DB حصراً).
//
// 🛡️ الأمان:
//   - X-PhaseC-Key يجب أن يطابق env.PHASEC_BRIDGE_KEY وإلا 404 صامت
//   - البيانات كلها معلّمة مسبقاً في الـ Rust worker — هنا تحقق ثانٍ (defense in depth)
//   - الكتابات: UPDATE/INSERT مضيقين بـ WHERE صريحين + قيود طول/regex — بلا SQL حرة
//   - بلا مفتاح في البيئة → المسار كامل inert (404) — deployment آمن قبل التسريبات
//
// ⚠️ دلالة الدوال الميتة (phasec_*/phasef_*) أعيد بناؤها من:
//   · عقود الطلب/الرد المحفوظة هنا حرفياً
//   · سلاسل laclarc-api المترجم (الرموز: already_picked · stale_option · invalid_link
//     · dup · dup-alive · advance · claimed · awaiting_exchange · invited_at)
//   · سكيمة اللقطة download/supa_backup/20261201_0407 (أعمدة orders كاملة)
// الفروق SQLite الموثقة: jsonb → TEXT JSON · now() → datetime('now')
//   · gen_random_uuid() → crypto.randomUUID() · ANY($1::text[]) → IN (?, ?, ?)
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1Run, d1First, d1All } from '@/lib/admin-d1';
import { sendEmail } from '@/lib/emails';
import { orderConfirmation, orderSubject, reviewInvite, type OrderEmailItem } from '@/lib/email-templates';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** مفاتيح phasec_kv — نفس مجموعة الحروف المستعملة من Rust worker (2026-12-07) */
const KV_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_/.:@-]{0,127}$/;

interface BridgeBody {
  action?: string;
  params?: Record<string, unknown>;
}

function bad(status: number, msg: string) {
  return NextResponse.json({ ok: false, error: msg }, { status });
}

/** حالة الطلب كرقم ترتيبي — آلة حالات forward-only (ما كيرجعش للور) */
const STATUS_RANK: Record<string, number> = {
  pending: 0,
  manual: 0,
  paid: 1,
  processing: 2,
  shipped: 3,
  delivered: 4,
  completed: 5,
  fulfilled: 5,
};

export async function POST(req: Request) {
  // ─── 1. الحارس: المفتاح المشترك ───
  const key = (process.env.PHASEC_BRIDGE_KEY || '').trim();
  if (!key) {
    return bad(404, 'Not found'); // مسار inert — ما تسربش حتى وجودو
  }
  const provided = req.headers.get('x-phasec-key') || '';
  if (provided !== key) {
    return bad(404, 'Not found');
  }

  // ─── 2. الشكل ───
  let body: BridgeBody;
  try {
    body = await req.json();
  } catch {
    return bad(400, 'Invalid JSON body');
  }
  const { action, params = {} } = body;
  if (!action || typeof action !== 'string') {
    return bad(400, 'action required');
  }

  const db = await getD1();
  if (!db) {
    return bad(502, 'DB unavailable');
  }

  try {
    switch (action) {
      // ─── قراءة خيارات exchange (SELECT مضيق بـ token) ───
      case 'exchange_options': {
        const orderId = Number(params.orderId);
        const token = String(params.token || '');
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000 || !UUID_RE.test(token)) {
          return NextResponse.json({ ok: true, row: null });
        }
        const row = await d1First(
          db,
          'SELECT status, exchange_options, cj_order_number FROM orders WHERE id = ? AND exchange_token = ? LIMIT 1',
          [orderId, token],
        );
        return NextResponse.json({ ok: true, row: row ?? null });
      }

      // ─── المعاملة الذرية: اختيار بديل من الزبون ───
      // الرموز من سلاسل laclarc-api: invalid_link · already_picked · stale_option · ok
      case 'exchange_pick': {
        const orderId = Number(params.orderId);
        const token = String(params.token || '');
        const pick = String(params.pick ?? '');
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000 || !UUID_RE.test(token)) {
          return NextResponse.json({ ok: true, data: { r: { code: 'already_picked' } } });
        }
        if (pick.length > 256) {
          return NextResponse.json({ ok: true, data: { r: { code: 'internal' } } });
        }
        const row = await d1First(
          db,
          'SELECT status, exchange_options FROM orders WHERE id = ? AND exchange_token = ? LIMIT 1',
          [orderId, token],
        );
        if (!row) return NextResponse.json({ ok: true, data: { r: { code: 'invalid_link' } } });
        const status = String(row.status ?? '');
        if (status !== 'awaiting_exchange') {
          return NextResponse.json({ ok: true, data: { r: { code: 'already_picked' } } });
        }
        // الخيار خاصو يكون فقائمة exchange_options — إلا لا: stale (قائمة قديمة)
        let options: Array<Record<string, unknown>> = [];
        try {
          const parsed =
            typeof row.exchange_options === 'string'
              ? JSON.parse(row.exchange_options)
              : row.exchange_options;
          if (Array.isArray(parsed)) options = parsed;
        } catch {
          options = [];
        }
        const chosen = options.find((o) => String(o?.id ?? o?.variantId ?? '') === pick);
        if (!chosen) {
          return NextResponse.json({ ok: true, data: { r: { code: 'stale_option' } } });
        }
        await d1Run(
          db,
          "UPDATE orders SET status = 'processing', updated_at = datetime('now') WHERE id = ? AND exchange_token = ? AND status = 'awaiting_exchange'",
          [orderId, token],
        );
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          [
            'EXCHANGE_PICKED',
            orderId,
            JSON.stringify({
              chosen_id: pick,
              chosen_title: String(chosen?.title ?? chosen?.productName ?? '').slice(0, 500),
            }),
            'info',
          ],
        );
        return NextResponse.json({ ok: true, data: { r: { code: 'ok' } } });
      }

      // ─── الخلفية المؤجلة: تسجيل تأجيل الحجز (Phase D v2: سبب حقيقي) ───
      case 'exchange_defer': {
        const orderId = Number(params.orderId);
        const chosenId = String(params.chosenId ?? '').slice(0, 256);
        const chosenTitle = String(params.chosenTitle ?? '').slice(0, 500);
        const reason = String(params.reason ?? 'booking_deferred_phasec').slice(0, 128);
        const detail = params.detail && typeof params.detail === 'object' ? params.detail : null;
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
          return bad(400, 'bad orderId');
        }
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          [
            'EXCHANGE_DEFERRED',
            orderId,
            JSON.stringify({ chosen_id: chosenId, chosen_title: chosenTitle, reason, detail }),
            'info',
          ],
        );
        return NextResponse.json({ ok: true });
      }

      // ─── Phase D: سياق حجز CJ (قراءة مضيقة) ───
      case 'cj_context': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
          return NextResponse.json({ ok: true, ctx: { code: 'bad_order' } });
        }
        const o = await d1First(
          db,
          `SELECT id, order_number, status, customer_name, customer_email, customer_phone,
                  shipping_address, items, cj_order_number, exchange_options
             FROM orders WHERE id = ? LIMIT 1`,
          [orderId],
        );
        if (!o) return NextResponse.json({ ok: true, ctx: { code: 'bad_order' } });
        // شكل السياق نفسه: العنوان مفكوك + البنود من items JSON (D1 بلا order_items)
        let address: unknown = null;
        try {
          address =
            typeof o.shipping_address === 'string' && o.shipping_address
              ? JSON.parse(o.shipping_address)
              : null;
        } catch {
          address = null;
        }
        let items: unknown = [];
        try {
          items =
            typeof o.items === 'string' && o.items ? JSON.parse(o.items) : o.items ?? [];
        } catch {
          items = [];
        }
        return NextResponse.json({
          ok: true,
          ctx: {
            code: 'ok',
            order: {
              id: Number(o.id),
              order_number: (o.order_number as string) ?? null,
              status: String(o.status ?? ''),
              customer_name: (o.customer_name as string) ?? null,
              customer_email: (o.customer_email as string) ?? null,
              customer_phone: (o.customer_phone as string) ?? null,
              address,
              items,
              cj_order_number: (o.cj_order_number as string) ?? null,
            },
          },
        });
      }

      // ─── Phase D: نجاح الحجز (cj_order_number + EXCHANGE_SUCCESS) ───
      case 'booked': {
        const orderId = Number(params.orderId);
        const cjNumber = String(params.cjNumber ?? '').trim().slice(0, 64);
        const chosenId = String(params.chosenId ?? '').slice(0, 256);
        const chosenTitle = String(params.chosenTitle ?? '').slice(0, 500);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000 || !cjNumber) {
          return bad(400, 'bad params');
        }
        const extra = params.extra && typeof params.extra === 'object' ? params.extra : null;
        await d1Run(
          db,
          "UPDATE orders SET cj_order_number = ?, status = CASE WHEN status IN ('pending','paid','awaiting_exchange') THEN 'processing' ELSE status END, updated_at = datetime('now') WHERE id = ?",
          [cjNumber, orderId],
        );
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          [
            'EXCHANGE_SUCCESS',
            orderId,
            JSON.stringify({ cj_order_number: cjNumber, chosen_id: chosenId, chosen_title: chosenTitle, extra }),
            'info',
          ],
        );
        return NextResponse.json({ ok: true });
      }

      // ─── Phase D: رقم CJ محروق (CJ_NUMBER_BURNED — نفس شكل الأصلي) ───
      case 'burn': {
        const orderId = Number(params.orderId);
        const base = String(params.base ?? '').slice(0, 64);
        const bump = Number(params.bump);
        const number = String(params.number ?? '').slice(0, 64);
        const reason = String(params.reason ?? 'unknown').slice(0, 128);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000
            || !base || !Number.isInteger(bump) || bump < 1) {
          return bad(400, 'bad params');
        }
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          [
            'CJ_NUMBER_BURNED',
            orderId,
            JSON.stringify({ base, bump, number, reason }),
            'warning',
          ],
        );
        return NextResponse.json({ ok: true });
      }

      // ─── Phase E: لقاء طلب للويبهوك (id من STORE-n / cj_id / tracking) ───
      case 'webhook_find_order': {
        const orderId = params.orderId == null ? null : Number(params.orderId);
        const cjId = String(params.cjId ?? '').slice(0, 64);
        const track = String(params.track ?? '').slice(0, 64);
        if (orderId !== null && (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000)) {
          return NextResponse.json({ ok: true, r: { code: 'not_found' } });
        }
        let row: Record<string, unknown> | null = null;
        if (orderId != null) {
          row = await d1First(
            db,
            'SELECT id, status, payment_method, cj_order_number, tracking_number FROM orders WHERE id = ? LIMIT 1',
            [orderId],
          );
        }
        if (!row && cjId) {
          row = await d1First(
            db,
            'SELECT id, status, payment_method, cj_order_number, tracking_number FROM orders WHERE cj_order_number = ? LIMIT 1',
            [cjId],
          );
        }
        if (!row && track) {
          row = await d1First(
            db,
            'SELECT id, status, payment_method, cj_order_number, tracking_number FROM orders WHERE tracking_number = ? LIMIT 1',
            [track],
          );
        }
        if (!row) return NextResponse.json({ ok: true, r: { code: 'not_found' } });
        return NextResponse.json({
          ok: true,
          r: {
            code: 'ok',
            orderId: Number(row.id),
            status: String(row.status ?? ''),
            payment_method: (row.payment_method as string) ?? null,
            cj_order_number: (row.cj_order_number as string) ?? null,
            tracking_number: (row.tracking_number as string) ?? null,
          },
        });
      }

      // ─── Phase E: آلة حالات forward-only ───
      // الرموز من سلاسل laclarc-api: dup · dup-alive · advance · paid · completed
      case 'webhook_mutate': {
        const orderId = Number(params.orderId);
        const mutAction = String(params.action ?? '').slice(0, 32);
        const track = String(params.track ?? '').slice(0, 64);
        const cjId = String(params.cjId ?? '').slice(0, 64);
        const status = String(params.status ?? '').slice(0, 32);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
          return bad(400, 'bad orderId');
        }
        const row = await d1First(
          db,
          'SELECT id, status, cj_order_number, tracking_number FROM orders WHERE id = ? LIMIT 1',
          [orderId],
        );
        if (!row) return NextResponse.json({ ok: true, r: { ok: false, code: 'not_found' } });
        const cur = String(row.status ?? '');

        if (mutAction === 'paid') {
          // "order marked paid" — pending→paid ذرياً · سبق → dup-alive · حالة أعمق → dup
          if (cur === 'paid' || cur === 'completed' || cur === 'fulfilled') {
            return NextResponse.json({ ok: true, r: { ok: true, changed: false, code: 'dup-alive' } });
          }
          if (cur !== 'pending' && cur !== 'manual') {
            return NextResponse.json({ ok: true, r: { ok: true, changed: false, code: 'dup' } });
          }
          await d1Run(
            db,
            "UPDATE orders SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND status = ?",
            [orderId, cur],
          );
          await d1Run(
            db,
            'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
            ['WEBHOOK_MARKED_PAID', orderId, JSON.stringify({ cjId }), 'info'],
          );
          return NextResponse.json({ ok: true, r: { ok: true, changed: true, code: 'paid' } });
        }

        if (mutAction === 'tracking' || mutAction === 'logistic') {
          // رقم التتبع: خاوي (fill-empty — idempotent) أو force (track_replace —
          // الموثّق ضد تاريخ CJ من الـ Rust قبل ما يجي هنا — نفس عقد السلاسل)
          if (track && (!row.tracking_number || params.force === true)) {
            await d1Run(
              db,
              "UPDATE orders SET tracking_number = ?, updated_at = datetime('now') WHERE id = ?",
              [track, orderId],
            );
            await d1Run(
              db,
              'INSERT INTO shipment_events (order_id, event_type, status_raw, location, description, event_time) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))',
              [orderId, 'TRACKING', track, null, row.tracking_number ? `Tracking replaced: ${row.tracking_number} → ${track}` : `Tracking assigned: ${track}`],
            );
            return NextResponse.json({ ok: true, r: { ok: true, changed: true, code: 'tracking_set' } });
          }
          return NextResponse.json({ ok: true, r: { ok: true, changed: false, code: 'dup-alive' } });
        }

        if (mutAction === 'advance' || mutAction === 'status') {
          const target = status.toLowerCase();
          const curRank = STATUS_RANK[cur] ?? -1;
          const tgtRank = STATUS_RANK[target];
          if (tgtRank == null) {
            return NextResponse.json({ ok: true, r: { ok: false, code: 'unknown_status' } });
          }
          if (tgtRank < curRank) {
            // forward-only — regression = تجاهل (idempotent replay protection)
            return NextResponse.json({ ok: true, r: { ok: true, changed: false, code: 'stale' } });
          }
          if (tgtRank === curRank) {
            return NextResponse.json({ ok: true, r: { ok: true, changed: false, code: 'dup-alive' } });
          }
          await d1Run(
            db,
            'UPDATE orders SET status = ?, updated_at = datetime(\'now\'), delivered_at = CASE WHEN ? >= 4 AND delivered_at IS NULL THEN datetime(\'now\') ELSE delivered_at END WHERE id = ?',
            [target, tgtRank, orderId],
          );
          if (track && !row.tracking_number) {
            await d1Run(db, 'UPDATE orders SET tracking_number = ? WHERE id = ?', [track, orderId]);
          }
          await d1Run(
            db,
            'INSERT INTO shipment_events (order_id, event_type, status_raw, location, description, event_time) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))',
            [orderId, target.toUpperCase(), status, null, `Status advanced: ${cur} → ${target}`],
          );
          return NextResponse.json({ ok: true, r: { ok: true, changed: true, code: target } });
        }

        return NextResponse.json({ ok: true, r: { ok: false, code: 'unknown_action' } });
      }

      // ─── Phase E: أرشفة حدث ويبهوك (أنواع [A-Z0-9_] فقط) ───
      case 'webhook_event': {
        const type = String(params.type ?? '').slice(0, 64);
        const evOrderId = params.orderId == null ? null : Number(params.orderId);
        const details = params.details && typeof params.details === 'object' ? params.details : {};
        const severity = String(params.severity ?? 'info').slice(0, 16);
        if (!/^[A-Z0-9_]{1,64}$/.test(type)) {
          return bad(400, 'bad event type');
        }
        if (evOrderId !== null && (!Number.isInteger(evOrderId) || evOrderId <= 0 || evOrderId > 2_000_000_000)) {
          return bad(400, 'bad orderId');
        }
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          [type, evOrderId, JSON.stringify(details), severity],
        );
        return NextResponse.json({ ok: true });
      }

      // ─── Phase E: نبض الويبهوك (صف واحد id=1) ───
      case 'webhook_heartbeat': {
        const type = String(params.type ?? '').slice(0, 40);
        await d1Run(
          db,
          `INSERT INTO cj_webhook_heartbeat (id, last_at, last_type) VALUES (1, datetime('now'), ?)
           ON CONFLICT (id) DO UPDATE SET last_at = datetime('now'), last_type = excluded.last_type`,
          [type],
        );
        return NextResponse.json({ ok: true });
      }

      case 'webhook_heartbeat_get': {
        const row = await d1First(db, 'SELECT last_at, last_type FROM cj_webhook_heartbeat WHERE id = 1 LIMIT 1');
        if (!row) return NextResponse.json({ ok: true, r: { ok: false } });
        return NextResponse.json({
          ok: true,
          r: { ok: true, last_at: row.last_at, last_type: row.last_type },
        });
      }

      // ─── Phase E-2: سياق CAPI/الدفع (SELECT مضيق — بلا أسرار) ───
      // PII للـ Purchase (conversionService) + stripe_session_id للبوابة المالية API-level.
      case 'capi_context': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
          return NextResponse.json({ ok: true, r: null });
        }
        const row = await d1First(
          db,
          `SELECT total AS total_amount, customer_email, customer_phone, customer_name, customer_city,
                  utm_source, utm_campaign, click_id, stripe_session_id, payment_method, items,
                  order_number
             FROM orders WHERE id = ? LIMIT 1`,
          [orderId],
        );
        if (row) {
          // items JSON → array (CAPI content_ids كيجيو من items[0] — vid ثم id)
          try {
            const parsed = typeof row.items === 'string' && row.items ? JSON.parse(row.items) : row.items;
            row.items = Array.isArray(parsed) ? parsed : [];
          } catch {
            row.items = [];
          }
        }
        return NextResponse.json({ ok: true, r: row ?? null });
      }

      // ─── سجل الأحداث ───
      case 'system_events': {
        const limit = Number(params.limit);
        const lim = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50;
        const type = params.type;
        if (typeof type === 'string' && type.length > 0 && type.length <= 64) {
          const rows = await d1All(
            db,
            'SELECT id, event_type, order_id, details, severity, created_at FROM system_events WHERE event_type = ? ORDER BY created_at DESC LIMIT ?',
            [type, lim],
          );
          return NextResponse.json({ ok: true, rows });
        }
        const rows = await d1All(
          db,
          'SELECT id, event_type, order_id, details, severity, created_at FROM system_events ORDER BY created_at DESC LIMIT ?',
          [lim],
        );
        return NextResponse.json({ ok: true, rows });
      }

      // ─── قراءة إعدادات الظهور ───
      case 'settings_get': {
        const rows = await d1All(
          db,
          "SELECT key, value FROM store_settings WHERE key IN ('show_reels', 'hidden_routes', 'hidden_sections')",
        );
        return NextResponse.json({ ok: true, rows });
      }

      // ─── كتابة إعداد واحد ───
      case 'settings_put': {
        const keyP = String(params.key ?? '');
        const value = String(params.value ?? '');
        if (!/^[a-z0-9_]{1,64}$/.test(keyP) || value.length > 10000) {
          return bad(400, 'Invalid setting');
        }
        await d1Run(
          db,
          `INSERT INTO store_settings (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          [keyP, value],
        );
        return NextResponse.json({ ok: true, data: { r: { ok: true } } });
      }

      // ─── Phase F: الحجز العادي (E10 Reconcile) ───
      case 'regular_cj_context': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
          return NextResponse.json({ ok: true, ctx: { code: 'bad_order' } });
        }
        const o = await d1First(
          db,
          `SELECT id, order_number, status, customer_name, customer_email, customer_phone,
                  shipping_address, items, cj_order_number, stripe_session_id, total
             FROM orders WHERE id = ? LIMIT 1`,
          [orderId],
        );
        if (!o) return NextResponse.json({ ok: true, ctx: { code: 'order_not_found' } });
        let items: unknown = [];
        try {
          items = typeof o.items === 'string' && o.items ? JSON.parse(o.items) : o.items ?? [];
        } catch {
          items = [];
        }
        return NextResponse.json({
          ok: true,
          ctx: {
            code: 'ok',
            order: {
              id: Number(o.id),
              order_number: (o.order_number as string) ?? null,
              status: String(o.status ?? ''),
              customer_name: (o.customer_name as string) ?? null,
              customer_email: (o.customer_email as string) ?? null,
              customer_phone: (o.customer_phone as string) ?? null,
              shipping_address: (o.shipping_address as string) ?? null,
              items,
              cj_order_number: (o.cj_order_number as string) ?? null,
              total: (o.total as number) ?? 0,
            },
          },
        });
      }
      case 'regular_booked': {
        const orderId = Number(params.orderId);
        const number = String(params.number ?? '');
        const extra = (params.extra as Record<string, unknown>) ?? {};
        if (!Number.isInteger(orderId) || orderId <= 0) return bad(400, 'Bad orderId');
        await d1Run(
          db,
          "UPDATE orders SET cj_order_number = ?, status = CASE WHEN status IN ('pending','paid') THEN 'processing' ELSE status END, updated_at = datetime('now') WHERE id = ?",
          [number.slice(0, 64), orderId],
        );
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          ['REGULAR_BOOKED', orderId, JSON.stringify({ number: number.slice(0, 64), extra }), 'info'],
        );
        return NextResponse.json({ ok: true, r: { ok: true } });
      }
      case 'fulfill_pick': {
        // الحزام الأمان تاع /api/orders/fulfill — طلبات مدفوعة بلا رقم CJ:
        // أكتر من 10 دقايق · بلا exchange_token · بلا REGULAR_DEFERRED فآخر 24 ساعة
        // (فشل عابر كيتعاود مرة فاليوم — الفشل الدائم كيبان فالطوابور الإدارية)
        // 🩹 CJ-FUND (2026-12-09): defers ديال `cj_insufficient_balance` (الرصيد
        //    خاوي/ما كافيش) كيتعاودو كل 20 دقيقة — إدخال الفلوس فالـ CJ wallet
        //    كيكمّل الحجز أوتوماتيكياً (JIT) — وسقف 72 ساعة بلا تمويل = وقف
        //    نهائي للـ retry (الطلب كيبقى مرئي فالطوابور الإدارية)
        const rows = await d1All(
          db,
          `SELECT id, order_number, status FROM orders
            WHERE status = 'paid'
              AND (cj_order_number IS NULL OR cj_order_number = '')
              AND (exchange_token IS NULL OR exchange_token = '')
              AND updated_at < datetime('now', '-10 minutes')
              AND NOT EXISTS (
                SELECT 1 FROM system_events se
                 WHERE se.event_type = 'REGULAR_DEFERRED' AND se.order_id = orders.id
                   AND se.created_at > datetime('now', '-24 hours')
                   AND (json_extract(se.details, '$.reason') IS NULL
                        OR json_extract(se.details, '$.reason') != 'cj_insufficient_balance')
              )
              AND NOT EXISTS (
                SELECT 1 FROM system_events se
                 WHERE se.event_type = 'REGULAR_DEFERRED' AND se.order_id = orders.id
                   AND json_extract(se.details, '$.reason') = 'cj_insufficient_balance'
                   AND se.created_at > datetime('now', '-20 minutes')
              )
              AND NOT EXISTS (
                SELECT 1 FROM system_events se
                 WHERE se.event_type = 'REGULAR_DEFERRED' AND se.order_id = orders.id
                   AND json_extract(se.details, '$.reason') = 'cj_insufficient_balance'
                   AND se.created_at <= datetime('now', '-72 hours')
              )
            ORDER BY updated_at ASC LIMIT 10`,
        );
        return NextResponse.json({ ok: true, r: rows });
      }
      case 'funding_pick': {
        // 🩹 CJ-FUND (2026-12-09): الاستئناف السريع ديال الطلبات الموقوفة على
        //    التمويل — كيتستدعى من reconcile wallet_check غير ملي الرصيد > 0.
        //    throttle 2 دقيقة لكل طلب (الـ defer الجديد كيعاود يضبط التوقيت)،
        //    وسقف 72 ساعة كيمنع اللوب الأبدي إلا المالك ما عطاش الرصيد.
        const rows = await d1All(
          db,
          `SELECT id, order_number, status FROM orders
            WHERE status = 'paid'
              AND (cj_order_number IS NULL OR cj_order_number = '')
              AND (exchange_token IS NULL OR exchange_token = '')
              AND EXISTS (
                SELECT 1 FROM system_events se
                 WHERE se.event_type = 'REGULAR_DEFERRED' AND se.order_id = orders.id
                   AND json_extract(se.details, '$.reason') = 'cj_insufficient_balance'
                   AND se.created_at > datetime('now', '-72 hours')
              )
              AND NOT EXISTS (
                SELECT 1 FROM system_events se
                 WHERE se.event_type = 'REGULAR_DEFERRED' AND se.order_id = orders.id
                   AND json_extract(se.details, '$.reason') = 'cj_insufficient_balance'
                   AND se.created_at > datetime('now', '-2 minutes')
              )
            ORDER BY updated_at ASC LIMIT 5`,
        );
        return NextResponse.json({ ok: true, r: rows });
      }
      case 'regular_defer': {
        const orderId = Number(params.orderId);
        const reason = String(params.reason ?? 'unknown').slice(0, 64);
        const details = (params.details as Record<string, unknown>) ?? {};
        if (!Number.isInteger(orderId) || orderId <= 0) return bad(400, 'Bad orderId');
        await d1Run(
          db,
          'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
          ['REGULAR_DEFERRED', orderId, JSON.stringify({ reason, details }), 'warning'],
        );
        return NextResponse.json({ ok: true, r: { ok: true } });
      }
      case 'reconcile_pick': {
        // طلبات CJ بلا tracking — الحزام الأمان تاع الكرون (حتى هنا عبر D1)
        // + status (الـ Rust كيحتاجو باش ما يعاودش advance لحالة عميقة)
        const rows = await d1All(
          db,
          `SELECT id, order_number, status, cj_order_number FROM orders
            WHERE cj_order_number IS NOT NULL AND cj_order_number != ''
              AND tracking_number IS NULL
              AND status IN ('processing','shipped','paid')
            ORDER BY updated_at ASC LIMIT 5`,
        );
        return NextResponse.json({ ok: true, r: rows });
      }
      case 'review_invite_pick': {
        // طلبات delivered بلا توكن ريفيو وبدعوة سابقة — كandidat للإيميل
        const rows = await d1All(
          db,
          `SELECT id, order_number, customer_name, customer_email, delivered_at,
                  review_invited_at AS invited_at
             FROM orders
            WHERE status IN ('delivered','completed','fulfilled')
              AND (review_token IS NULL OR review_token = '')
              AND review_invited_at IS NULL
              AND customer_email IS NOT NULL
              AND customer_email != ''
              AND customer_email NOT LIKE '%@laclarc.com'
            ORDER BY delivered_at DESC LIMIT 10`,
        );
        return NextResponse.json({ ok: true, r: rows });
      }
      case 'review_invite_mark': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0) return bad(400, 'Bad orderId');
        await d1Run(
          db,
          `UPDATE orders
              SET review_token = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6))),
                  review_invited_at = datetime('now'),
                  updated_at = datetime('now')
            WHERE id = ? AND review_token IS NULL`,
          [orderId],
        );
        return NextResponse.json({ ok: true });
      }

      // ─── Phase F: الإيميلات من الـ cron (قوالب SERENE عبر الجسر) ───
      case 'email_confirm': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0) return bad(400, 'Bad orderId');
        const o = await d1First(
          db,
          `SELECT id, order_number, total, customer_email, customer_name, items
             FROM orders WHERE id = ? LIMIT 1`,
          [orderId],
        );
        if (!o) return NextResponse.json({ ok: true, sent: false, reason: 'order_missing' });
        const email = String(o.customer_email ?? '');
        if (!email || email.includes('@laclarc.com')) {
          return NextResponse.json({ ok: true, sent: false, reason: 'email_guard' });
        }
        // بنود الطلب من items JSON (D1 بلا order_items — نفس شكل OrderEmailItem)
        const items: OrderEmailItem[] = [];
        try {
          const parsed = typeof o.items === 'string' ? JSON.parse(o.items) : o.items;
          if (Array.isArray(parsed)) {
            for (const it of parsed.slice(0, 20)) {
              const p = it as Record<string, unknown>;
              items.push({
                quantity: Number(p.quantity) || 1,
                price_at_purchase: Number(p.price) || 0,
                title: typeof p.title === 'string' ? p.title : 'Product',
                image_url: typeof p.image_url === 'string' ? p.image_url : undefined,
              });
            }
          }
        } catch {
          /* items optional */
        }
        await sendEmail({
          to: email,
          subject: orderSubject((o.order_number as string) ?? null, Number(o.id)),
          html: orderConfirmation({
            orderId: Number(o.id),
            orderNumber: (o.order_number as string) ?? undefined,
            total: String(o.total),
            items,
            customerName: (o.customer_name as string) ?? undefined,
          }),
        });
        return NextResponse.json({ ok: true, sent: true });
      }
      case 'email_review_invite': {
        const orderId = Number(params.orderId);
        if (!Number.isInteger(orderId) || orderId <= 0) return bad(400, 'Bad orderId');
        const o = await d1First(
          db,
          `SELECT id, order_number, customer_name, customer_email, review_token, items
             FROM orders WHERE id = ? LIMIT 1`,
          [orderId],
        );
        if (!o || !o.review_token || !o.customer_email) {
          return NextResponse.json({ ok: true, sent: false, reason: 'missing' });
        }
        if (String(o.customer_email).includes('@laclarc.com')) {
          return NextResponse.json({ ok: true, sent: false, reason: 'email_guard' });
        }
        // أول صورة منتج من items JSON (كان order_items JOIN products LIMIT 1)
        let productImage: string | undefined = undefined;
        try {
          const parsed = typeof o.items === 'string' ? JSON.parse(o.items) : o.items;
          if (Array.isArray(parsed) && parsed.length > 0) {
            const first = parsed[0] as Record<string, unknown>;
            if (typeof first.image_url === 'string') productImage = first.image_url;
          }
        } catch {
          /* optional */
        }
        const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://laclarc.com';
        await sendEmail({
          to: String(o.customer_email),
          subject: 'How was your order? Get 5% off your next one ⭐',
          html: reviewInvite({
            customerName: (o.customer_name as string) ?? undefined,
            orderId: Number(o.id),
            orderNumber: (o.order_number as string) ?? undefined,
            reviewUrl: `${site}/review/${o.id}?t=${String(o.review_token)}`,
            product: { image_url: productImage },
          }),
        });
        return NextResponse.json({ ok: true, sent: true });
      }

      // ─── Phase-G (2026-12-07): سجل عام phasec_kv — العقد الحي ديال bridge.rs ───
      // سجل marker/ledger بقيم JSON صريحة (purch_/r/ probes/wallet/catalog/…).
      // نفس الحرس: key regex + حد القيمة — صفر SQL حر (كلش parameters).
      case 'kv_get': {
        const key = String(params.key ?? '');
        if (!KV_KEY_RE.test(key)) return bad(400, 'bad key');
        const row = await d1First(db, 'SELECT value FROM phasec_kv WHERE key = ? LIMIT 1', [key]);
        if (!row) return NextResponse.json({ ok: true, value: null });
        let value: unknown = null;
        try {
          value = typeof row.value === 'string' && row.value ? JSON.parse(row.value) : (row.value ?? null);
        } catch {
          value = row.value;
        }
        return NextResponse.json({ ok: true, value });
      }
      case 'kv_put': {
        const key = String(params.key ?? '');
        if (!KV_KEY_RE.test(key)) return bad(400, 'bad key');
        const raw = JSON.stringify(params.value ?? null);
        if (!raw || raw.length > 32768) return bad(400, 'value too large');
        await d1Run(
          db,
          `INSERT INTO phasec_kv (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
          [key, raw],
        );
        return NextResponse.json({ ok: true });
      }
      case 'kv_delete': {
        const key = String(params.key ?? '');
        if (!KV_KEY_RE.test(key)) return bad(400, 'bad key');
        await d1Run(db, 'DELETE FROM phasec_kv WHERE key = ?', [key]);
        return NextResponse.json({ ok: true });
      }
      case 'kv_list': {
        const prefix = String(params.key ?? '');
        if (!/^[A-Za-z0-9_/.:@-]{0,120}$/.test(prefix)) return bad(400, 'bad prefix');
        const limRaw = Number(params.limit);
        const lim = Number.isFinite(limRaw) ? Math.min(Math.max(Math.trunc(limRaw), 1), 200) : 50;
        const esc = prefix.replace(/[\\%_]/g, (c) => '\\' + c);
        const rows = await d1All(
          db,
          `SELECT key, value FROM phasec_kv WHERE key LIKE ? ESCAPE '\\' ORDER BY key LIMIT ?`,
          [esc + '%', lim],
        );
        const out: Array<{ key: string; value: unknown }> = [];
        for (const r of rows) {
          let v: unknown = null;
          try {
            v = typeof r.value === 'string' && r.value ? JSON.parse(r.value) : (r.value ?? null);
          } catch {
            v = r.value;
          }
          out.push({ key: String(r.key), value: v });
        }
        return NextResponse.json({ ok: true, rows: out });
      }

      // ─── eBay publishing bridge (2026-12-25): laclarc-api → CJ publishSync ───
      // laclarc catalog (D1 products) → curated candidates for the daily eBay
      // batch; results recorded per product in ebay_listings. Same guards as
      // the rest of the bridge: clamped params, zero free-form SQL, UPSERT with
      // explicit conflict target. The table is created idempotently on first
      // use so the migration script is a nicety, not a dependency.
      case 'ebay_candidates': {
        await d1Run(
          db,
          `CREATE TABLE IF NOT EXISTS ebay_listings (
             product_id   INTEGER PRIMARY KEY,
             cj_product_id TEXT NOT NULL DEFAULT '',
             title        TEXT NOT NULL DEFAULT '',
             price        REAL NOT NULL DEFAULT 0,
             url          TEXT NOT NULL DEFAULT '',
             status       TEXT NOT NULL DEFAULT 'failed',
             error        TEXT NOT NULL DEFAULT '',
             attempted_at TEXT NOT NULL DEFAULT (datetime('now')),
             published_at TEXT
           )`,
        );
        const limRaw = Number(params.limit);
        const lim = Number.isFinite(limRaw) ? Math.min(Math.max(Math.trunc(limRaw), 1), 20) : 3;
        const minP = Number(params.minPrice);
        const min = Number.isFinite(minP) && minP >= 1 ? Math.min(minP, 1000) : 5;
        const maxP = Number(params.maxPrice);
        const max = Number.isFinite(maxP) && maxP >= min ? Math.min(maxP, 2000) : 200;
        const rows = await d1All(
          db,
          `SELECT id, cj_product_id, title, price, substr(description,1,12000) AS description,
                  image_url, substr(images,1,8000) AS images, substr(variants,1,8000) AS variants,
                  material, category
           FROM products
           WHERE stock_status = 1
             AND price >= ? AND price <= ?
             AND cj_product_id IS NOT NULL AND cj_product_id != ''
             AND image_url IS NOT NULL AND image_url != ''
             AND COALESCE(category, '') != ''
             AND COALESCE(json_array_length(variants), 0) > 0
             AND NOT EXISTS (
               SELECT 1 FROM ebay_listings e
               WHERE e.product_id = products.id
                 AND (e.status = 'published' OR e.attempted_at > datetime('now','-7 days'))
             )
           ORDER BY sales_count DESC
           LIMIT ?`,
          [min, max, lim],
        );
        return NextResponse.json({ ok: true, rows });
      }
      case 'ebay_result': {
        const productId = Number(params.productId);
        if (!Number.isInteger(productId) || productId <= 0 || productId > 2_000_000_000) {
          return bad(400, 'bad productId');
        }
        const status = String(params.status ?? 'failed');
        if (status !== 'published' && status !== 'failed') return bad(400, 'bad status');
        const cjPid = String(params.cjProductId ?? '').slice(0, 64);
        const title = String(params.title ?? '').slice(0, 200);
        const priceRaw = Number(params.price);
        const price = Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : 0;
        const url = String(params.url ?? '').slice(0, 512);
        if (status === 'published' && !url) return bad(400, 'url required when published');
        const error = String(params.error ?? '').slice(0, 500);
        await d1Run(
          db,
          `INSERT INTO ebay_listings
             (product_id, cj_product_id, title, price, url, status, error,
              attempted_at, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'),
                   CASE WHEN ? = 'published' THEN datetime('now') ELSE NULL END)
           ON CONFLICT(product_id) DO UPDATE SET
             cj_product_id = excluded.cj_product_id,
             title = excluded.title,
             price = excluded.price,
             url = excluded.url,
             status = excluded.status,
             error = excluded.error,
             attempted_at = datetime('now'),
             published_at = CASE WHEN excluded.status = 'published'
                                 THEN datetime('now') ELSE ebay_listings.published_at END`,
          [productId, cjPid, title, price, url, status, error, status],
        );
        return NextResponse.json({ ok: true });
      }

      default:
        return bad(400, 'Unknown action');
    }
  } catch (err: unknown) {
    console.warn('[phasec-db] action failed:', action, (err as Error)?.message);
    return bad(500, 'DB error');
  }
}
