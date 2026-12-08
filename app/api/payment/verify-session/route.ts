// POST /api/payment/verify-session — Phase II (proxy → fallback: JIT Stripe verifier — D1)
// ═══════════════════════════════════════════════════════════════════════
// الجولة الذهبية على laclarc-catalog:
//   Stripe retrieve → metadata.orderId → payment_status=paid → قفل ذري
//   pending→paid (واحد برك من JIT/Webhook/Reconcile كيربح) → رد فوري.
// CJ + الإيميلات: rpc (Reconcile كيلقط paid بلا cj_order_number).
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { pbProxy } from '@/lib/pb/pb-proxy';
import { getD1 } from '@/lib/d1';
import { getPbRuntime, pbVar } from '@/lib/pb/pb-env';
import { stripeRetrieveCheckoutSession } from '@/lib/pb/pb-stripe';
import { pbNormalizeEmail } from '@/lib/pb/pb-secure-checkout';
import { pbFulfillRegularOrder } from '@/lib/pb/pb-fulfill';
import { d1Run, d1First } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  // البودي مرة وحدة — stream كيتستهلك
  const rawBody = await request.text().catch(() => '');

  // 1) proxy — معطّل افتراضياً (عقد محفوظ)
  const proxied = await pbProxy(request, '/api/payment/verify-session', rawBody, 15000);
  if (proxied) return proxied;

  // 2) fallback أصلي — Stripe REST + قفل ذري في D1
  try {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(rawBody || '{}') as Record<string, unknown>; } catch { body = {}; }
    const sessionId = body.session_id;
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 500) {
      return NextResponse.json({ success: false, error: 'Session ID is required' }, { status: 400 });
    }

    const { env } = await getPbRuntime();
    const stripeSecret = pbVar(env, 'STRIPE_SECRET_KEY');
    if (!stripeSecret) {
      return NextResponse.json({ success: false, error: 'Failed to verify payment with Stripe' }, { status: 500 });
    }

    // 1) استجواب مباشر وفوري لخوادم Stripe
    const r = await stripeRetrieveCheckoutSession(stripeSecret, sessionId);
    if (!r.ok) {
      // session_id غير صالح/منتهي → 404 نظيف (نفس الباك)
      return NextResponse.json({ success: false, error: 'Invalid checkout session' }, { status: 404 });
    }
    const session = r.json;

    const metadata = (session.metadata ?? {}) as Record<string, unknown>;
    if (!session || typeof metadata.orderId !== 'string') {
      return NextResponse.json({ success: false, error: 'Invalid checkout session' }, { status: 404 });
    }
    const orderId = parseInt(metadata.orderId, 10);
    if (!Number.isFinite(orderId)) {
      return NextResponse.json({ success: false, error: 'Invalid checkout session' }, { status: 404 });
    }

    // 2) التحقق الجازم: هل الدفع تم 100%؟
    if (session.payment_status !== 'paid') {
      return NextResponse.json(
        {
          success: false,
          status: 'unpaid',
          message: 'Payment has not been completed or was declined by the bank.',
        },
        { status: 400 },
      );
    }

    const customerDetails = (session.customer_details ?? {}) as Record<string, unknown>;
    const collected = (session.collected_information ?? {}) as Record<string, unknown>;
    const shippingDetails = (collected.shipping_details ?? {}) as Record<string, unknown>;

    const customerName = (customerDetails.name as string) || 'Valued Customer';
    const customerEmail = pbNormalizeEmail(customerDetails.email);
    const customerPhone =
      (customerDetails.phone as string) ||
      (shippingDetails.phone as string) ||
      (collected.phone_number as string) ||
      '';
    const addr =
      customerDetails.address ||
      shippingDetails.address ||
      null;
    const shippingAddress = addr
      ? JSON.stringify(addr)
      : JSON.stringify({ line1: 'Online Store Purchase', country: 'US' });
    const paidAmount = Number(session.amount_total) / 100;

    const db = await getD1();
    if (!db) {
      return NextResponse.json({ success: false, error: 'Failed to verify payment with Stripe' }, { status: 500 });
    }

    // 3) قفل ذري: pending → paid — واحد فقط كيربح (JIT ولا Webhook ولا Reconcile)
    const flipRow = await d1First(
      db,
      `UPDATE orders
        SET customer_name = ?, customer_email = ?, customer_phone = ?,
            shipping_address = ?, total = ?, payment_method = 'Stripe',
            status = 'paid', updated_at = datetime('now')
      WHERE id = ? AND status = 'pending'
      RETURNING id`,
      [customerName, customerEmail, customerPhone, shippingAddress, paidAmount, orderId],
    );
    const flipped = !!flipRow;

    const fullOrder = await d1First(db, 'SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!fullOrder) {
      // metadata يشير لطلب ماشي موجود (session قديم/test) — رد نظيف
      return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 });
    }

    // 🆕 Phase F — إغلاق الدائرة: الحجز العادي (rpc = CJ + إيميلات — Reconcile E10)
    //   كيتطلق فقط عند الـ flip الفعلي (pending → paid)
    if (flipped) {
      void pbFulfillRegularOrder(orderId);
    }

    // items من orders.items (JSON) — بنود الشيكاوت المخزنة وقت الإنشاء
    let storedItems: Record<string, unknown>[] = [];
    try {
      const parsed = JSON.parse(String(fullOrder.items ?? '[]'));
      if (Array.isArray(parsed)) storedItems = parsed as Record<string, unknown>[];
    } catch { storedItems = []; }

    if (flipped) {
      console.log(`[pb-jit] order #${orderId} verified with Stripe → paid (CJ/email → rpc Reconcile)`);
    } else {
      console.log(`[pb-jit] order #${orderId} already locked/processed`);
    }

    // 4) الرد الفوري — نفس الشكل بالضبط (+ orderNumber للمكتبة الذكية LC-YYYY-NNNNN)
    return NextResponse.json({
      success: true,
      verified: true,
      orderId: Number(fullOrder.id),
      orderNumber: (fullOrder as Record<string, unknown>).order_number ?? null,
      amount: paidAmount,
      currency: String(session.currency || 'USD').toUpperCase() || 'USD',
      customerEmail: fullOrder.customer_email,
      status: fullOrder.status,
      items: storedItems.map((i) => ({ productId: Number(i.id ?? 0), quantity: Number(i.quantity ?? 0) })),
    });
  } catch (e) {
    console.warn('[pb] verify-session failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ success: false, error: 'Failed to verify payment with Stripe' }, { status: 500 });
  }
}
