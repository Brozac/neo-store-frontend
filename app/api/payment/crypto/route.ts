// POST /api/payment/crypto — Phase F (مرآة الأصلي v2.1): فاتورة NowPayments
// 503 gate بلا مفتاح · secureItems + coupon عبر pb-secure-checkout · الطلب 'pending'/'Crypto'
// العنوان من الـ form (v2) ولا 'Pending' (Address Guard كيكفل ما بعد الدفع)
// الرد: {url: invoice_url, orderNumber} — نفس العقد
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1PrepareSecureItems, d1ApplyCouponToTotal } from '@/lib/d1-checkout';
import { d1Run, d1First } from '@/lib/admin-d1';
import { pbRequireUser, pbSecret } from '@/lib/pb/pb-user';
import { pbRateLimit, pbClientIp } from '@/lib/pb/pb-limiter';

export const dynamic = 'force-dynamic';

function extractUtm(body: Record<string, unknown>): {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  clickId: string | null;
} {
  const s = (v: unknown, max: number) =>
    typeof v === 'string' && v ? v.slice(0, max) : null;
  return {
    source: s(body.utm_source, 120),
    medium: s(body.utm_medium, 120),
    campaign: s(body.utm_campaign, 120),
    clickId: s(body.click_id, 250),
  };
}

export async function POST(request: Request) {
  if (!pbRateLimit(`checkout:${pbClientIp(request)}`, 20, 15 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many checkout attempts. Please try again shortly.' }, { status: 429 });
  }
  const npKey = await pbSecret('NOWPAYMENTS_API_KEY');
  if (!npKey) {
    return NextResponse.json({ error: 'Crypto payments are temporarily unavailable.' }, { status: 503 });
  }
  try {
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const {
      customerName, customerPhone, customerEmail,
      customerAddress, customerCity, customerState, customerZip,
    } = body as Record<string, string>;
    const utm = extractUtm(body);
    const user = await pbRequireUser(request);

    if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return NextResponse.json({ error: 'Invalid email address.' }, { status: 400 });
    }
    const hasCustomerDetails = Boolean(customerEmail && customerAddress);

    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });

    const { secureItems, serverTotal } = await d1PrepareSecureItems(db, body.items);
    const { total: chargeTotal } = await d1ApplyCouponToTotal(
      db,
      typeof body.couponCode === 'string' ? body.couponCode : undefined,
      serverTotal,
    );

    // العنوان المنظم (v2) ولا 'Pending' — Address Guard كيكفل البقية
    const fullAddress = hasCustomerDetails
      ? JSON.stringify({
          line1: String(customerAddress).trim().slice(0, 300),
          city: String(customerCity || '').trim().slice(0, 100),
          state: String(customerState || '').trim().slice(0, 100),
          postal_code: String(customerZip || '').trim().slice(0, 20),
          country:
            (customerState && /alger|dz/i.test(customerState) ? 'DZ' : '').trim() || 'ZZ',
        })
      : 'Pending';

    // (كان phasef_crypto_order_create) — INSERT مباشر: status='pending' · method='Crypto'
    // order_number = LC-YYYY-NNNNN من id (نفس ترقيم اللقطة) · items JSON (نمط d1-checkout)
    const insRes = (await db
      .prepare(
        `INSERT INTO orders
           (customer_name, customer_email, customer_phone, shipping_address, total,
            status, payment_method, currency, items, user_id,
            utm_source, utm_medium, utm_campaign, click_id,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 'Crypto', 'USD', ?, ?,
                 ?, ?, ?, ?, datetime('now'), datetime('now'))
         RETURNING id`,
      )
      .bind(
        hasCustomerDetails ? String(customerName || '').trim() : 'Pending Crypto',
        String(customerPhone || '').trim(),
        hasCustomerDetails ? customerEmail.trim().toLowerCase() : '',
        fullAddress,
        chargeTotal,
        JSON.stringify(
          secureItems.map((it) => ({
            id: it.id,
            title: it.title,
            image_url: it.image_url,
            price: it.price,
            quantity: it.quantity,
            vid: typeof it.vid === 'string' ? it.vid : null,
          })),
        ),
        user ? user.id : null,
        utm.source,
        utm.medium,
        utm.campaign,
        utm.clickId,
      )
      .all<{ id: number }>()) as { results?: Array<{ id: number }> };
    const orderId = insRes?.results?.[0]?.id;
    if (!orderId) {
      return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
    }
    const orderNumber = `LC-${new Date().getFullYear()}-${String(orderId).padStart(5, '0')}`;
    await d1Run(db, 'UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber, orderId]);

    const frontendUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://laclarc.com';
    const npRes = await fetch('https://api.nowpayments.io/v1/invoice', {
      method: 'POST',
      headers: { 'x-api-key': npKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        price_amount: chargeTotal,
        price_currency: 'usd',
        order_id: orderId.toString(),
        order_description: `Laclarc Order ${orderNumber || '#' + orderId}`,
        ipn_callback_url: 'https://laclarc.com/api/payment/crypto/callback',
        success_url: `${frontendUrl}/success?method=crypto&order_id=${orderId}`,
        cancel_url: `${frontendUrl}/cart`,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const np = (await npRes.json().catch(() => null)) as { id?: string; invoice_url?: string; message?: string } | null;
    if (!npRes.ok || !np?.invoice_url) {
      // 🩹 قنّع الخطأ (كان يسرّب تفاصيل NowPayments للعميل)
      console.warn('[pb-crypto] invoice failed:', npRes.status, np?.message || '');
      return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
    }
    if (np.id) {
      // 📝 receipt_url يحمل NP invoice id (semantic reuse — آمن، موثق)
      await d1Run(db, 'UPDATE orders SET receipt_url = ? WHERE id = ?', [np.id, orderId]);
    }
    return NextResponse.json({ url: np.invoice_url, orderNumber });
  } catch (e) {
    console.warn('[pb-crypto] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
  }
}
