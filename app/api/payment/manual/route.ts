// POST /api/payment/manual — BaridiMob / CCP + Zelle (USA) إيصال التحويل (Worker-native)
// ═══════════════════════════════════════════════════════════════════════
// Phase G closure: Render BACKEND CLOSED نهائياً — هادا البديل الأصلي الكامل
// لـ POST /api/payment/manual (نفس عقد الفرونت حرفياً — PaymentModal.handleBaridiMobSubmit).
//
// 🆕 F118 (2026-12-29) — Zelle للمجتمع الأمريكي: نفس الأنبوب المانيوال حرفياً
//   (السوم كيتحسب server-side، الإيصال → R2، status='manual' → approve → CJ)
//   كيتبدل غير: method=zelle → payment_method='Zelle' · currency='USD'
//   · declared_amount = USD الخام (بلا تحويل دينار) · البلد = 'US' إجباري
//   (شبكة Zelle بنوك أمريكية فقط) · السوم المعلن من الفرونت استرشادي كالعادة.
//
// التدفق:
//   1) Origin guard + rate limit (رفع ملفات = أصفى من checkout العادي)
//   2) FormData: receipt (jpeg/png/webp/pdf ≤ 8MB) + totalAmount + items JSON
//      + couponCode + utm JSON + customerName/Phone/Email/Address (JSON)
//   3) إعادة حساب السوم server-side (pbPrepareSecureItems + coupon) — ماشي الثقة فالعميل
//   4) الإيصال → R2 MEDIA_BUCKET receipts/{stamp}-{rand8}.{ext} (مفتاح غير قابل للتخمين —
//      الرابط نفسه هو التصريح) ثم phasei_manual_order_create بالرابط النهائي
//   5) orders: status='manual', payment_method='BaridiMob', manual_since=now() —
//      phasei_manual_orders_list كيشوفه، sweeper كيحيد >48h، approve كيدير 'paid'
//   6) الأصناف → phasef_crypto_item_add (عام — نفس order_items)
//   الرد: { success: true, orderNumber } — نفس العقد القديم
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1PrepareSecureItems, d1ApplyCouponToTotal, d1ReleaseCoupon } from '@/lib/d1-checkout';
import { assignOrderNumber } from '@/lib/order-number';
import { pbRequireUser, pbSecret, pbOriginOk } from '@/lib/pb/pb-user';
import { pbRateLimit, pbClientIp } from '@/lib/pb/pb-limiter';
import { getPbRuntime } from '@/lib/pb/pb-env';

export const dynamic = 'force-dynamic';

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function s(v: FormDataEntryValue | null, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export async function POST(request: Request) {
  if (!pbOriginOk(request)) {
    return NextResponse.json({ error: 'Forbidden origin.' }, { status: 403 });
  }
  if (!pbRateLimit(`manual:${pbClientIp(request)}`, 10, 15 * 60 * 1000)) {
    return NextResponse.json({ error: 'Too many submission attempts. Please try again shortly.' }, { status: 429 });
  }
  // 🩹 audit 2026-12-08 (coupon burn): معرف قبل try باش الـ catch يقدر يفرّج
  let couponForRelease: string | undefined;
  try {
    const db = await getD1();
    if (!db) {
      console.warn('[pb-manual] no D1');
      return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
    }

    const form = await request.formData().catch(() => null);
    if (!form) {
      return NextResponse.json({ error: 'Invalid form payload.' }, { status: 400 });
    }

    // ─── الطريقة — baridimob (الافتراضي للعقد القديم) | zelle (F118) ───
    const method = s(form.get('method'), 20).toLowerCase() || 'baridimob';
    if (method !== 'baridimob' && method !== 'zelle') {
      return NextResponse.json({ error: 'Unsupported manual payment method.' }, { status: 400 });
    }
    const isZelle = method === 'zelle';
    const paymentMethod = isZelle ? 'Zelle' : 'BaridiMob';

    // ─── الإيصال ───
    const receipt = form.get('receipt');
    if (!receipt || typeof receipt === 'string' || typeof receipt.arrayBuffer !== 'function') {
      return NextResponse.json(
        { error: isZelle
          ? 'Please upload your Zelle payment confirmation screenshot.'
          : 'يرجى رفع صورة إيصال التحويل البنكي.' },
        { status: 400 },
      );
    }
    const mime = (receipt as File).type || '';
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      return NextResponse.json({ error: 'Receipt must be JPEG, PNG, WebP or PDF.' }, { status: 400 });
    }
    if ((receipt as File).size <= 0 || (receipt as File).size > MAX_RECEIPT_BYTES) {
      return NextResponse.json({ error: 'Receipt file is too large (max 8MB).' }, { status: 400 });
    }

    // ─── الحقول ───
    const customerName = s(form.get('customerName'), 150);
    const customerPhone = s(form.get('customerPhone'), 40);
    const customerEmail = s(form.get('customerEmail'), 200).toLowerCase();
    if (!customerPhone) {
      return NextResponse.json({ error: `Phone number is required for ${paymentMethod} orders.` }, { status: 400 });
    }
    if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return NextResponse.json({ error: 'Invalid email address.' }, { status: 400 });
    }
    let ship: { line1?: unknown; city?: unknown; state?: unknown; postal_code?: unknown } = {};
    try {
      ship = JSON.parse(s(form.get('customerAddress'), 2000) || '{}');
    } catch {
      return NextResponse.json({ error: 'Invalid address payload.' }, { status: 400 });
    }
    const line1 = String(ship.line1 || '').trim();
    if (!line1) {
      return NextResponse.json({ error: 'Shipping address is required.' }, { status: 400 });
    }
    const addressJson = JSON.stringify({
      line1: line1.slice(0, 300),
      city: String(ship.city || '').trim().slice(0, 100),
      state: String(ship.state || '').trim().slice(0, 100),
      postal_code: String(ship.postal_code || '').trim().slice(0, 20),
      country: isZelle ? 'US' : 'DZ', // Zelle = USA فقط (شبكة بنكية أمريكية) · BaridiMob = Algeria فقط
    });

    const declaredRaw = Number(s(form.get('totalAmount'), 20));
    if (!Number.isFinite(declaredRaw) || declaredRaw <= 0) {
      return NextResponse.json({ error: 'Invalid total amount.' }, { status: 400 });
    }
    let items: unknown[] = [];
    try {
      const parsed = JSON.parse(s(form.get('items'), 100000) || '[]');
      if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('empty');
      items = parsed;
    } catch {
      return NextResponse.json({ error: 'Invalid items payload.' }, { status: 400 });
    }
    let couponCode: string | undefined;
    const cc = s(form.get('couponCode'), 60);
    if (cc) couponCode = cc;
    let utm: { source: string | null; medium: string | null; campaign: string | null; clickId: string | null } = {
      source: null, medium: null, campaign: null, clickId: null,
    };
    try {
      const u = JSON.parse(s(form.get('utm'), 2000) || '{}') as Record<string, unknown>;
      const str = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : null);
      utm = {
        // 🩹 audit 2026-12-08 (UTM keys): getStoredUtm كيرجع utm_source/utm_medium/
        //   utm_campaign/click_id — المفاتيح القديمة source/medium/campaign بقاو fallback
        source: str(u.utm_source, 120) ?? str(u.source, 120),
        medium: str(u.utm_medium, 120) ?? str(u.medium, 120),
        campaign: str(u.utm_campaign, 150) ?? str(u.campaign, 150),
        clickId: str(u.click_id, 250) ?? str(u.clickId, 250),
      };
    } catch {
      // utm اختياري — فشل الـ parse ما كتكسرش الطلب
    }

    // ─── الحقيقة من السيرفر (منع العبث بالأسعار) ───
    const { secureItems, serverTotal } = await d1PrepareSecureItems(db, items);
    const { total: chargeTotalUsd, applied: couponApplied } = await d1ApplyCouponToTotal(db, couponCode, serverTotal);
    // 🩹 audit 2026-12-08 (coupon burn): release إلا فشل إنشاء الطلب من بعد الحرق
    if (couponApplied) couponForRelease = couponCode;
    if (!Number.isFinite(chargeTotalUsd) || chargeTotalUsd <= 0) {
      return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
    }
    // F118 — المبلغ المعلن: baridimob بالدينار (server-side) · zelle بالدولار الخام
    // (لا تحويل — الزبون الأمريكي حوّل بالضبط USD اللي ظهرت له في الشاشة)
    let declaredAmount: number;
    if (isZelle) {
      declaredAmount = Math.round(chargeTotalUsd * 100) / 100;
    } else {
      const rateRaw = (await pbSecret('USD_TO_DZD_RATE')) ?? process.env.USD_TO_DZD_RATE;
      const rate = Number(rateRaw) || 255;
      declaredAmount = Math.round(chargeTotalUsd * rate);
    }

    // ─── الإيصال → R2 (قبل الطلب — المفتاح عشوائي بلا حاجة لـ order id؛
    //     إلا فشل إنشاء الطلب من بعد: orphan صغير غير قابل للتخمين — مقبول وموثق) ───
    const { env } = await getPbRuntime();
    const bucket = env.MEDIA_BUCKET as R2BucketLike | undefined;
    if (!bucket || typeof bucket.put !== 'function') {
      console.warn('[pb-manual] MEDIA_BUCKET missing');
      if (couponForRelease) await d1ReleaseCoupon(db, couponForRelease);
      return NextResponse.json({ error: 'Receipt storage unavailable. Please try again.' }, { status: 503 });
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    // اسم الملف بلا بادئة — الرابط العام هو /receipts/<file> والمسار كيزيد "receipts/" وحدو
    // (كان مكرر: /receipts/receipts/... → 404 واللوحة ما تشوفش الإيصال)
    const fileName = `${stamp}-${rand}.${ext}`;
    const key = `receipts/${fileName}`;
    const body = await (receipt as File).arrayBuffer();
    await bucket.put(key, new Uint8Array(body), { httpMetadata: { contentType: mime } });
    const frontendUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://laclarc.com';
    const receiptUrl = `${frontendUrl}/receipts/${fileName}`;

    // ─── الطلب في DB بالرابط النهائي ───
    const user = await pbRequireUser(request);
    // (كان phasei_manual_order_create) — status='manual' · payment_method='BaridiMob'|'Zelle'
    // declared_amount بالدينار أو بالدولار (server-side حسب method) · receipt_url رابط R2
    // النهائي · items JSON · manual_since=now — sweeper كيحيد >48h (كل ساعتين)
    const insRes = (await db
      .prepare(
        `INSERT INTO orders
           (customer_name, customer_email, customer_phone, shipping_address, total,
            declared_amount, status, payment_method, currency, items, user_id, receipt_url,
            manual_since, utm_source, utm_medium, utm_campaign, click_id,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?,
                 datetime('now'), ?, ?, ?, ?, datetime('now'), datetime('now'))
         RETURNING id`,
      )
      .bind(
        customerName || (isZelle ? 'Pending Zelle' : 'Pending BaridiMob'),
        customerEmail,
        customerPhone,
        addressJson,
        chargeTotalUsd,
        declaredAmount,
        paymentMethod,
        isZelle ? 'USD' : 'DZD',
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
        receiptUrl,
        utm.source,
        utm.medium,
        utm.campaign,
        utm.clickId,
      )
      .all<{ id: number }>()) as { results?: Array<{ id: number }> };
    const orderId = insRes?.results?.[0]?.id;
    if (!orderId) {
      console.warn('[pb-manual] order create failed');
      if (couponForRelease) await d1ReleaseCoupon(db, couponForRelease);
      return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
    }
    // LC-YYYY-NNNNN الموحد (lib/order-number) — UNIQUE INDEX مضمون DB-level
    const orderNumber = await assignOrderNumber(db, orderId);

    return NextResponse.json({ success: true, orderNumber });
  } catch (e) {
    console.warn('[pb-manual] failed:', e instanceof Error ? e.message : e);
    if (couponForRelease) {
      const dbCatch = await getD1();
      if (dbCatch) await d1ReleaseCoupon(dbCatch, couponForRelease);
    }
    return NextResponse.json({ error: 'Payment processing failed' }, { status: 500 });
  }
}
