// POST /api/create-checkout-session — Phase II (proxy → fallback: D1 أصلي)
// ═══════════════════════════════════════════════════════════════════════
// هجرة الشيكاوت لـ D1 (التحجير 2026-12-01 — P0: orders واقفين على 0):
//   · الأسعار من D1 حصراً (Tenet #1) — نفس معادلة التسعير v3.1
//   · الطلب كيتسجل في orders (D1) + البنود JSON في orders.items
//   · الكوبون fail-closed + حجز ذري · العجلة ≤15% · نفس خطوات Stripe حرفياً
//   · فشل Stripe → pending كيتلغى ذرياً (لا يتيم فالـ Reconcile)
// CJ live bridge + الإيميلات: rpc (Reconcile كيلقط بعد الرجوع) — ما تبدلش.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { pbProxy } from '@/lib/pb/pb-proxy';
import { getD1 } from '@/lib/d1';
import { getPbRuntime, pbVar } from '@/lib/pb/pb-env';
import { getPbJwtSecret, pbVerifyJwt } from '@/lib/pb/pb-jwt';
import { stripeCreateCheckoutSession } from '@/lib/pb/pb-stripe';
import {
  pbExtractToken,
  pbCsrfOk,
  PB_ALL_WORLD_COUNTRIES,
} from '@/lib/pb/pb-secure-checkout';
import {
  d1PrepareSecureItems,
  d1ApplyCouponToTotal,
  d1ReleaseCoupon,
  d1GetOrCreateStripeCoupon,
  d1ResolveLivePid,
  d1AllowedCountries,
} from '@/lib/d1-checkout';
import { d1Run, d1First } from '@/lib/admin-d1';
import { assignOrderNumber } from '@/lib/order-number';
import { pbRateLimit, pbClientIp, PB_LIMITS, PB_LIMIT_MESSAGES } from '@/lib/pb/pb-limiter';
import { writeAnalyticsEvent } from '@/lib/analytics';

export const dynamic = 'force-dynamic';

const GENERIC_ERROR = 'Failed to create checkout session. Please try again.';

export async function POST(request: Request) {
  // البودي مرة وحدة — stream كيتستهلك (الـ proxy والـ fallback كيتقاسموه)
  const rawBody = await request.text().catch(() => '');

  // 1) proxy — معطّل افتراضياً (PB_BACKEND_URL='' → null فوري — صفر hops ميتة)
  const proxied = await pbProxy(request, '/api/create-checkout-session', rawBody, 15000);
  if (proxied) return proxied;

  // 2) fallback أصلي — Stripe + D1 نيشان (الماستر الوحيد على الحافة)
  let orderId: number | null = null;
  let db: Awaited<ReturnType<typeof getD1>> = null;
  // 🩹 audit 2026-12-08 (coupon burn): الكود المحروق كيتفرّج إلا فشل Stripe من بعد
  let couponForRelease: string | undefined;
  try {
    if (!pbRateLimit(`checkout:${pbClientIp(request)}`, PB_LIMITS.checkout.max, PB_LIMITS.checkout.windowMs)) {
      return NextResponse.json({ error: PB_LIMIT_MESSAGES.checkout }, { status: 429 });
    }

    const { env, waitUntil } = await getPbRuntime();
    const stripeSecret = pbVar(env, 'STRIPE_SECRET_KEY');
    if (!stripeSecret) return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });

    db = await getD1();
    if (!db) return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });

    let body: Record<string, unknown> = {};
    try { body = JSON.parse(rawBody || '{}') as Record<string, unknown>; } catch { body = {}; }
    const clientItems = body.items;
    const origin = body.origin;
    const couponCode = body.couponCode;
    const utm = body.utm as Record<string, unknown> | undefined;
    const wheelToken = typeof body.wheelToken === 'string' ? body.wheelToken : undefined;

    let baseUrl =
      typeof origin === 'string' && origin.startsWith('http')
        ? origin
        : pbVar(env, 'FRONTEND_URL') || 'https://laclarc.com';
    baseUrl = baseUrl.replace(/\/+$/, '');

    // 🌍 live_pid → محاولة مطابقة محلية بـ cj_product_id (بلا CJ calls هنا)
    let items: unknown = clientItems;
    if (Array.isArray(clientItems)) {
      items = await Promise.all(
        (clientItems as Record<string, unknown>[]).map(async (item) => {
          if (item?.live_pid) {
            const resolved = await d1ResolveLivePid(db as NonNullable<typeof db>, String(item.live_pid));
            if (resolved) return { ...item, id: resolved, live_pid: undefined };
          }
          return item;
        }),
      );
    }

    // ─── الأسعار من D1 فقط (Tenet #1) ───
    const { secureItems, serverTotal } = await d1PrepareSecureItems(db, items);

    // ─── المستخدم الاختياري (attribution) — JWT بنفس سر الباك ───
    let userId: number | null = null;
    const { token, viaCookie } = pbExtractToken(request);
    if (token && pbCsrfOk(request, viaCookie)) {
      const jwtSecret = await getPbJwtSecret();
      if (jwtSecret) {
        const user = await pbVerifyJwt(token, jwtSecret);
        if (user && typeof user.id === 'number') userId = user.id;
      }
    }

    // ─── utm — نفس حدود slicing ديال الباك ───
    const utmSource = utm?.utm_source ? String(utm.utm_source).slice(0, 100) : 'organic';
    const utmMedium = utm?.utm_medium ? String(utm.utm_medium).slice(0, 100) : 'direct';
    const utmCampaign = utm?.utm_campaign ? String(utm.utm_campaign).slice(0, 150) : null;
    const clickId = utm?.click_id ? String(utm.click_id).slice(0, 255) : null;

    // ─── تسجيل الطلب (مرة واحدة) — orders.items = JSON (سكيمة D1 phase-3) ───
    const pendingItems = JSON.stringify(
      secureItems.map((i) => ({ id: i.id, title: i.title, image_url: i.image_url, price: i.price, quantity: i.quantity, vid: i.vid })),
    );
    const orderRow = await d1First(
      db,
      `INSERT INTO orders (customer_name, customer_email, shipping_address, total, status,
         payment_method, currency, items, user_id, utm_source, utm_medium, utm_campaign, click_id,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'Stripe', 'USD', ?, ?, ?, ?, ?, ?,
         datetime('now'), datetime('now'))
       RETURNING id`,
      ['Pending Customer', 'pending@laclarc.com', 'Pending', serverTotal, 'pending',
       pendingItems, userId, utmSource, utmMedium, utmCampaign, clickId],
    );
    if (!orderRow) return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });
    orderId = Number(orderRow.id);
    // 🩹 مطلب المالك — رقم الطلب LC-YYYY-NNNNN يتخزن حتى فمسار Stripe
    // (كان ناقص هنا → Stripe orders كانو كيبانو Order #id — bug screenshot 121)
    const orderNumber = await assignOrderNumber(db, orderId);

    // ─── الكوبون عبر الـ Helper الموحد (fail-closed + حجز ذري) ───
    const { applied: couponApplied, discount: couponDiscount, clamped, coupon: couponRow } =
      await d1ApplyCouponToTotal(db, couponCode, serverTotal);
    if (couponApplied && typeof couponCode === 'string') {
      couponForRelease = couponCode; // burn فعلي وقع — إلا فشل Stripe كيتفرّج
    }

    const stripeDiscounts: Record<string, unknown>[] = [];
    if (couponApplied && couponRow) {
      const useNativePercent =
        couponRow.discount_type === 'percentage' && !clamped && Number(couponRow.discount_value) < 100;
      const couponData = useNativePercent
        ? { percent_off: parseFloat(String(couponRow.discount_value)), duration: 'once' }
        : { amount_off: Math.round(couponDiscount * 100), currency: 'usd', duration: 'once' };
      const couponId = await d1GetOrCreateStripeCoupon(db, stripeSecret, waitUntil, couponData);
      if (couponId) stripeDiscounts.push({ coupon: couponId });
    }

    // ─── 🎡 العجلة — من token موقّع فقط (max 15%) ───
    let wheelPct = 0;
    if (wheelToken) {
      const jwtSecret = await getPbJwtSecret();
      if (jwtSecret) {
        try {
          const wheelClaim = await pbVerifyJwt(wheelToken, jwtSecret);
          if (wheelClaim && wheelClaim.type === 'wheel') {
            wheelPct = Math.min(15, Math.max(0, Number(wheelClaim.pct) || 0));
          }
        } catch { /* token قديم/مزور — بلا خصم */ }
      }
    }
    if (wheelPct > 0) {
      const wheelOff = Math.round(((serverTotal * wheelPct) / 100) * 100);
      if (wheelOff > 0) {
        const couponId = await d1GetOrCreateStripeCoupon(
          db, stripeSecret, waitUntil,
          { amount_off: wheelOff, currency: 'usd', duration: 'once' },
        );
        if (couponId) stripeDiscounts.push({ coupon: couponId });
      }
    }

    // ─── الدول المسموحة — shipping_matrix ما كاينش في D1 → fallback الكل ───
    const allowedCountries: string[] = d1AllowedCountries() || PB_ALL_WORLD_COUNTRIES;

    // ─── Stripe session — نفس الـ params بالضبط ───
    const session = await stripeCreateCheckoutSession(stripeSecret, {
      payment_method_types: ['card'],
      line_items: secureItems.map((item) => {
        const hasValidImage =
          item.image_url && typeof item.image_url === 'string' && (item.image_url as string).startsWith('http');
        return {
          price_data: {
            currency: 'usd',
            product_data: {
              name: String(item.title || 'Product'),
              images: hasValidImage ? [item.image_url] : [],
            },
            unit_amount: Math.round(item.price * 100),
          },
          quantity: item.quantity,
        };
      }),
      mode: 'payment',
      shipping_address_collection: { allowed_countries: allowedCountries },
      phone_number_collection: { enabled: true },
      ...(stripeDiscounts.length > 0 ? { discounts: stripeDiscounts } : {}),
      shipping_options: [
        { shipping_rate_data: { type: 'fixed_amount', fixed_amount: { amount: 0, currency: 'usd' }, display_name: 'Standard Shipping', delivery_estimate: { minimum: { unit: 'business_day', value: 15 }, maximum: { unit: 'business_day', value: 35 } } } },
        { shipping_rate_data: { type: 'fixed_amount', fixed_amount: { amount: 1500, currency: 'usd' }, display_name: 'Worldwide Express Shipping', delivery_estimate: { minimum: { unit: 'business_day', value: 7 }, maximum: { unit: 'business_day', value: 15 } } } },
      ],
      metadata: {
        orderId: orderId.toString(),
        orderNumber,
        couponCode: couponApplied ? String(couponCode).toUpperCase() : '',
        utmSource,
        utmCampaign: utmCampaign || '',
      },
      success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/cancel`,
    });

    if (!session.ok || typeof session.json.url !== 'string') {
      throw new Error(`stripe ${session.status}`);
    }

    // 🆕 Phase III: stripe_session_id توّلا في سكيمة D1 — بوابة CAPI تاع laclarc-api
    //   كتتحقق من الدفعة API-level (كان ناقص → capi_context كيرجع null → Purchase ضايع)
    if (orderId && db && typeof session.json.id === 'string' && session.json.id) {
      await d1Run(db, 'UPDATE orders SET stripe_session_id = ? WHERE id = ?', [
        session.json.id,
        orderId,
      ]).catch(() => {});
    }

    // 🆕 phase-abc — analytics (checkout_start → STORE_ANALYTICS، بلا DB) — صمت عند الفشل
    void writeAnalyticsEvent('checkout_start', { productId: orderId });
    return NextResponse.json({ url: session.json.url });
  } catch (e) {
    // 🧹 فشل Stripe → pending كيتلغى ذرياً (لا يتيم فالـ Reconcile)
    if (couponForRelease && db) await d1ReleaseCoupon(db, couponForRelease);
    if (orderId && db) {
      await d1Run(
        db,
        "UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
        [orderId],
      ).catch(() => {});
    }
    console.warn('[pb] create-checkout-session failed:', e instanceof Error ? e.message : e);
    // الرسالة masked — لا تسريب تفاصيل Stripe (نفس الباك FIX-ERR)
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });
  }
}
