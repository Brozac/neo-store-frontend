// GET /api/review/verify/[orderId]?t= — Phase F (مرآة الأصلي): token-gated، عام
// 400 Invalid link · 404 Link invalid · 409 Review already submitted · 400 not delivered
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1First } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await params;
  const id = parseInt(orderId, 10);
  const token = new URL(request.url).searchParams.get('t') || '';
  if (!Number.isInteger(id) || id <= 0 || !UUID_RE.test(token)) {
    return NextResponse.json({ error: 'Invalid link' }, { status: 400 });
  }
  try {
    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'internal' }, { status: 500 });

    // (كان phasef_review_verify) — التوكن على orders.review_token + حالة delivered
    const o = await d1First(
      db,
      `SELECT id, order_number, customer_name, status, review_submitted_at, items
         FROM orders WHERE id = ? AND review_token = ? LIMIT 1`,
      [id, token],
    );
    if (!o) return NextResponse.json({ error: 'Link invalid' }, { status: 404 }); // not_found
    if (o.review_submitted_at)
      return NextResponse.json({ error: 'Review already submitted' }, { status: 409 }); // submitted
    const delivered = ['delivered', 'completed', 'fulfilled'].includes(String(o.status));
    if (!delivered)
      return NextResponse.json({ error: 'Order not delivered yet' }, { status: 400 }); // not_delivered

    // items من JSON تاع الطلب (نفس شكل الdefiner: title/image_url للعرض)
    let items: unknown[] = [];
    try {
      const parsed = typeof o.items === 'string' ? JSON.parse(o.items) : o.items;
      if (Array.isArray(parsed)) {
        items = parsed.slice(0, 10).map((it: Record<string, unknown>) => ({
          title: typeof it.title === 'string' ? it.title : 'Product',
          image_url: typeof it.image_url === 'string' ? it.image_url : null,
          quantity: Number(it.quantity) || 1,
        }));
      }
    } catch {
      items = [];
    }
    return NextResponse.json({
      orderId: Number(o.id),
      orderNumber: (o as Record<string, unknown>).order_number ?? null,
      customerName: (o.customer_name as string) ?? undefined,
      items,
    });
  } catch (e) {
    console.warn('[pb-review-verify] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
