// POST /api/review/invite/[orderId] — Phase F (مرآة الأصلي): token-gated، مرة وحدة
// ذرياً فالـ SQL (FOR UPDATE + mark consumed) — نفس الردود حرفياً
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1First } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await params;
  const id = parseInt(orderId, 10);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const token = typeof body.token === 'string' ? body.token : '';
  const rating = parseInt(String(body.rating ?? ''), 10);
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  const images = Array.isArray(body.images)
    ? (body.images as unknown[]).filter((u): u is string => typeof u === 'string').slice(0, 10)
    : [];

  if (!Number.isInteger(id) || id <= 0 || !UUID_RE.test(token)) {
    return NextResponse.json({ success: false, error: 'Invalid link' }, { status: 400 });
  }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ success: false, error: 'Rating must be 1-5' }, { status: 400 });
  }
  if (content.length < 10) {
    return NextResponse.json(
      { success: false, error: 'Review must be at least 10 characters.' },
      { status: 400 },
    );
  }

  try {
    const db = await getD1();
    if (!db) return NextResponse.json({ success: false, error: 'Internal error' }, { status: 500 });

    // (كان phasef_review_submit) — استهلاك ذري للتوكن + INSERT review واحد
    const o = await d1First(
      db,
      `SELECT id, customer_name, status, review_submitted_at, items
         FROM orders WHERE id = ? AND review_token = ? LIMIT 1`,
      [id, token],
    );
    if (!o) {
      return NextResponse.json({ success: false, error: 'Link already used or invalid' }, { status: 404 });
    }
    if (o.review_submitted_at) {
      return NextResponse.json({ success: false, error: 'Review already submitted' }, { status: 404 });
    }
    if (!['delivered', 'completed', 'fulfilled'].includes(String(o.status))) {
      return NextResponse.json({ success: false, error: 'Order not delivered yet' }, { status: 404 });
    }

    // أول منتج من items JSON — product_id للreview
    let productId: number | null = null;
    try {
      const parsed = typeof o.items === 'string' ? JSON.parse(o.items) : o.items;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const p = parseInt(String((parsed[0] as Record<string, unknown>).id), 10);
        productId = Number.isInteger(p) && p > 0 ? p : null;
      }
    } catch {
      productId = null;
    }
    if (!productId) {
      return NextResponse.json({ success: false, error: 'Internal error' }, { status: 500 });
    }

    // الاستهلاك الذري (كان FOR UPDATE + mark consumed) — changes=1 فقط يربح
    const upd = await db
      .prepare(
        "UPDATE orders SET review_submitted_at = datetime('now') WHERE id = ? AND review_token = ? AND review_submitted_at IS NULL",
      )
      .bind(id, token)
      .run();
    const changes = ((upd as unknown as { meta?: { changes?: number } }).meta?.changes ?? 0) as number;
    if (changes !== 1) {
      return NextResponse.json({ success: false, error: 'Link already used or invalid' }, { status: 404 });
    }

    await db
      .prepare(
        `INSERT INTO reviews (product_id, user_id, author, rating, content, country, images, verified_purchase, source)
         VALUES (?, NULL, ?, ?, ?, 'United States', ?, 1, 'local')`,
      )
      .bind(
        productId,
        String(o.customer_name ?? 'Customer').slice(0, 100),
        rating,
        content.slice(0, 2000),
        JSON.stringify(images),
      )
      .run();
    return NextResponse.json({ success: true, message: 'Thank you for your review!' });
  } catch (e) {
    console.warn('[pb-review-submit] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ success: false, error: 'Internal error' }, { status: 500 });
  }
}
