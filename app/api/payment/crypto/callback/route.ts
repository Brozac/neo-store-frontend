// POST /api/payment/crypto/callback — Phase F (مرآة الأصلي): NowPayments IPN
// HMAC-SHA512 + x-nowpayments-sig · finished/confirmed → pending→paid ذرياً
// Address Guard (Pending/N/A) → manual + CRYPTO_NO_ADDRESS critical
// نجاح → fulfill على rpc (fire-and-forget) + إيميل تأكيد
// 🩹 NP-F1: trim ديال السر قبل HMAC (الرسمي: PHP trim($this->ipn_secret) · SDK كيدير secret.trim())
// 🩹 NP-F2: payment_id كيجي رقم فالـ IPN الرسمي (مثال التوثيق: "payment_id":123456789) — نقبلو الاثنين
// 🩹 NP-C3: بوابة price_amount (توصية الرسمي على الـ re-deposits: check the amount in IPN)
// 🩹 NP-F4 (blindspot 2026-12-09): الرسمي كيوقع top-level sort برك (PHP ksort+json_encode ·
//    Node JSON.stringify(params, Object.keys(params).sort())) — والمرآة كانت recursive.
//    الرسمي كيوقع الصيغ الثلاثة المحتملة (raw bytes · top-level · recursive) — الكل HMAC بسر واحد،
//    قبول أي وحدة آمن ومطابق لكل تطبيقات NP المحتملة.
import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getD1 } from '@/lib/d1';
import { d1Run, d1First } from '@/lib/admin-d1';
import { pbSecret } from '@/lib/pb/pb-user';
import { getPbRuntime } from '@/lib/pb/pb-env';
import { pbFulfillRegularOrder } from '@/lib/pb/pb-fulfill';
import { sendEmail } from '@/lib/emails';
import { orderConfirmation, orderSubject, type OrderEmailItem } from '@/lib/email-templates';

export const dynamic = 'force-dynamic';

function sortObject(obj: unknown): unknown {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const src = obj as Record<string, unknown>;
    return Object.keys(src)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortObject(src[key]);
        return acc;
      }, {});
  }
  return obj;
}

function looksFakeAddress(raw: string): boolean {
  return !raw || raw === 'Pending' || /N\/A/i.test(raw);
}

// 🩹 NP-F4: الترتيب top-level فقط — المكافئ الحرفي لـ PHP ksort($data)+json_encode($data)
//   (nested objects كيتسلسلوا بالترتيب الأصلي اللي وصلو به)
function sortTopLevel(body: Record<string, unknown>): Record<string, unknown> {
  return Object.keys(body)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = body[key];
      return acc;
    }, {});
}

// 🩹 NP-F4: التحقق ضد الصيغ الثلاثة المحتملة — raw bytes (وقع-ما-أرسل) ·
//   top-level (الرسمي PHP) · recursive (التنفيذ القديم). كلها HMAC بنفس السر —
//   أي وحدة كتطابق = توقيع صحيح بلا شك.
function verifySig(
  receivedSig: string,
  rawBody: string,
  body: Record<string, unknown>,
  ipnSecret: string,
): { ok: boolean; variant: string } {
  const secret = String(ipnSecret).trim();
  const candidates: Array<[string, string]> = [
    ['raw', rawBody],
    ['toplevel', JSON.stringify(sortTopLevel(body))],
    ['recursive', JSON.stringify(sortObject(body))],
  ];
  const received = Buffer.from(String(receivedSig));
  for (const [variant, payload] of candidates) {
    const expected = Buffer.from(createHmac('sha512', secret).update(payload).digest('hex'));
    if (expected.length === received.length && timingSafeEqual(expected, received)) {
      return { ok: true, variant };
    }
  }
  return { ok: false, variant: 'none' };
}

// 🩹 NP-F3 (blindspot 2026-12-09): رفض التوقيع كان صامت 100% — إلا ما تطابقش سر IPN
//    بين الداشبورد والوركر، كل الدفعات الحقيقية كيموتو بلا أثر. دابا: event مضبوط
//    (throttle 10د — NP كيعاود الإرسال) حتى يبان فأحداث الأدمن.
let lastSigEventAt = 0;
async function logSigRejected(
  reason: string,
  db: Awaited<ReturnType<typeof getD1>>,
  extra: Record<string, unknown> = {},
): Promise<void> {
  console.warn('[pb-crypto-ipn] sig rejected:', reason, extra);
  const now = Date.now();
  if (now - lastSigEventAt < 10 * 60 * 1000) return; // throttle — ما نغرقيش الأحداث
  lastSigEventAt = now;
  if (!db) return;
  try {
    // 🩹 NP-F5: waitUntil إجباري — بلاه الـ INSERT الخلفي كيموت ملي كيرجع الـ 400
    const rt = await getPbRuntime();
    rt.waitUntil(
      d1Run(
        db,
        'INSERT INTO system_events (event_type, details, severity) VALUES (?, ?, ?)',
        ['NP_IPN_SIG_REJECTED', JSON.stringify({ reason, ...extra }), 'critical'],
      ).catch(() => {}),
    );
  } catch {
    /* خارج Workers — الـ console.warn كافي */
  }
}

export async function POST(request: Request) {
  try {
    const db = await getD1();
    const ipnSecret = await pbSecret('NOWPAYMENTS_IPN_SECRET');
    const receivedSig = request.headers.get('x-nowpayments-sig');
    if (!ipnSecret || !receivedSig) {
      // 🩹 NP-F3: كيتسجل — بلا سر فالوركر ولا بلا هيدر من NP = الويبهوك ميت
      await logSigRejected(ipnSecret ? 'missing_sig_header' : 'missing_ipn_secret', db ?? null, {
        hasSecret: Boolean(ipnSecret),
      });
      return new NextResponse('Missing signature', { status: 400 });
    }
    // 🩹 NP-F4: الجسم الخام مطلوب للتحقق ضد صيغة raw (وقع-ما-أرسل)
    const rawBody = await request.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      await logSigRejected('unparseable_body', db ?? null);
      return new NextResponse('Bad payload', { status: 400 });
    }
    // 🩹 NP-F4: تحقق ضد الصيغ الثلاثة (raw · top-level · recursive) — نفس السر، كلها صحيحة إن تمت مطابقتها
    const verdict = verifySig(receivedSig, rawBody, body, String(ipnSecret));
    if (!verdict.ok) {
      // 🩹 NP-F3: التوقيع ما تطابق فكل الصيغ — السر فالداشبورد ما هواش نفس اللي فالوركر.
      //    هادي هي الخللة الصامتة اللي كتقتل كل الدفعات الحقيقية — دابا كتبان فالأحداث.
      await logSigRejected('invalid_signature', db ?? null, {
        sigLen: String(receivedSig).length,
      });
      return new NextResponse('Invalid signature', { status: 400 });
    }

    const paymentStatus = typeof body.payment_status === 'string' ? body.payment_status : '';
    if (paymentStatus !== 'finished' && paymentStatus !== 'confirmed') {
      return new NextResponse('OK', { status: 200 });
    }
    const orderId = parseInt(String(body.order_id ?? ''), 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return new NextResponse('OK', { status: 200 });
    }

    if (!db) return new NextResponse('Error', { status: 500 });

    // 🩹 NP-C3: بوابة المبلغ — فاتورتنا price_amount = total الأوردر (USD)؛ دفعة بمبلغ مختلف
    //    (re-deposit/خلط) كتتجاهل fail-safe والـ sweeper كيكفل الباقي. فشل القراءة ما كيحبسش —
    //    phasef_crypto_ipn_paid فيها القفل الذري والتعليم pending→paid.
    try {
      const amtRow = await d1First(db, 'SELECT total FROM orders WHERE id = ? LIMIT 1', [orderId]);
      const totalAmt = Number((amtRow?.total as unknown) ?? NaN);
      const claimed = Number(body.price_amount);
      if (Number.isFinite(totalAmt) && Number.isFinite(claimed) && Math.abs(claimed - totalAmt) > 0.01) {
        console.warn('[pb-crypto-ipn] price_amount mismatch — ignored:', orderId, claimed, totalAmt);
        return new NextResponse('OK', { status: 200 });
      }
    } catch {
      /* فشل قراءة total — كمّل، الحماية الذرية باقة */
    }

    // (كان phasef_crypto_ipn_paid) — قفل ذري pending→paid + payment_ref + RETURNING كامل
    const claimedEmail = typeof body.customer_email === 'string' ? body.customer_email : '';
    const payRef = body.payment_id == null ? '' : String(body.payment_id); // 🩹 NP-F2
    const paidRow = await db
      .prepare(
        `UPDATE orders
            SET status = 'paid',
                payment_ref = CASE WHEN ? != '' THEN ? ELSE payment_ref END,
                customer_email = CASE WHEN customer_email IS NULL OR customer_email = '' THEN ? ELSE customer_email END,
                updated_at = datetime('now')
          WHERE id = ? AND status = 'pending'
          RETURNING id, customer_name, customer_email, total, shipping_address, payment_method`,
      )
      .bind(payRef, payRef, claimedEmail, orderId)
      .first();
    const ord = (paidRow ?? null) as
      | {
          id: number;
          customer_name: string | null;
          customer_email: string | null;
          total: number;
          shipping_address: string | null;
          payment_method: string;
        }
      | null;
    // null = مسبقاً مدفوع (IPN ولا JIT سبقو) — 200 OK كيفما كان
    if (!ord) return new NextResponse('OK', { status: 200 });

    // 🩹 Address Guard — احتياطي فقط (الطلبات v2 عندهم عنوان قبل الدفع)
    const rawAddr = String(ord.shipping_address || '').trim();
    if (looksFakeAddress(rawAddr)) {
      // (كان phasef_crypto_no_address) — علم حرج برك: الطلب يبقى paid،
      // الفulfillment والإيميل يتجاوزو حتى يصلح المدير العنوان (نفس السلوك الأصلي)
      await d1Run(
        db,
        'INSERT INTO system_events (event_type, order_id, details, severity) VALUES (?, ?, ?, ?)',
        [
          'CRYPTO_NO_ADDRESS',
          orderId,
          JSON.stringify({
            amount: Number(ord.total),
            paymentRef: body.payment_id == null ? null : String(body.payment_id),
          }),
          'critical',
        ],
      ).catch(() => {});
      return new NextResponse('OK', { status: 200 });
    }

    // حجز CJ + إيميل التأكيد — خلفياً ولكن بـ waitUntil إجباري
    // 🩹 NP-F5: بلا waitUntil، الـ isolate كيتقتل ملي كيرجع الـ Response → الحجز والإيميل كيضيعو!
    try {
      const rt = await getPbRuntime();
      rt.waitUntil(
        (async () => {
      try {
        await pbFulfillRegularOrder(orderId);
        // (كان phasef_pixel_items) — بنود الطلب من JSON (title/image/qty/price)
        const pixelItems: OrderEmailItem[] = [];
        try {
          const itRow = await d1First(db, 'SELECT items FROM orders WHERE id = ? LIMIT 1', [orderId]);
          const parsed = typeof itRow?.items === 'string' ? JSON.parse(itRow.items) : itRow?.items;
          if (Array.isArray(parsed)) {
            for (const it of parsed.slice(0, 20)) {
              const p = it as Record<string, unknown>;
              pixelItems.push({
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
        const finalEmail =
          (typeof body.customer_email === 'string' && body.customer_email) || ord.customer_email;
        if (finalEmail && !finalEmail.includes('@laclarc.com')) {
          let orderNumber: string | null = null;
          try {
            const nRow = await d1First(db, 'SELECT order_number FROM orders WHERE id = ? LIMIT 1', [orderId]);
            orderNumber = (nRow?.order_number as string | null) ?? null;
          } catch {
            /* order_number optional */
          }
          await sendEmail({
            to: finalEmail,
            subject: orderSubject(orderNumber, orderId),
            html: orderConfirmation({
              orderId,
              orderNumber: orderNumber ?? undefined,
              total: String(ord.total),
              items: pixelItems,
              customerName: ord.customer_name ?? undefined,
            }),
          });
        }
      } catch (e) {
        console.warn('[pb-crypto-ipn] bg failed:', e instanceof Error ? e.message : e);
      }
      })(),
      );
    } catch {
      // خارج Workers — fail-open: التنفيذ المباشر احتياطي
      void (async () => {
        try {
          await pbFulfillRegularOrder(orderId);
        } catch (e) {
          console.warn('[pb-crypto-ipn] bg-fallback failed:', e instanceof Error ? e.message : e);
        }
      })();
    }

    return new NextResponse('OK', { status: 200 });
  } catch (e) {
    console.warn('[pb-crypto-ipn] failed:', e instanceof Error ? e.message : e);
    return new NextResponse('Error', { status: 500 });
  }
}
