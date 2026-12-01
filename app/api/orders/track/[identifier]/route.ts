// GET /api/orders/track/[identifier]?email= — Phase II (مرآة الأصلي v1.1 — D1)
// الإيميل إجباري دائماً + email match (IDOR مقفول) — أعمدة آمنة فقط
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { pbRateLimit, pbClientIp } from '@/lib/pb/pb-limiter';
import { d1All } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ identifier: string }> },
) {
  try {
    if (!pbRateLimit(`track:${pbClientIp(request)}`, 20, 10 * 60 * 1000)) {
      return NextResponse.json({ error: 'Too many requests, please try again later.' }, { status: 429 });
    }
    const { identifier } = await params;
    const email = new URL(request.url).searchParams.get('email') || '';
    if (!email || !email.includes('@')) {
      return NextResponse.json(
        { error: 'Email is required for shipment verification' },
        { status: 400 },
      );
    }
    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });

    const cleanId = String(identifier).trim().slice(0, 60);
    // identifier = رقم الطلب ولا order_number — الإيميل إجباري (IDOR مقفول)
    const list = await d1All(
      db,
      `SELECT id, order_number, status, payment_method, currency, total AS total_amount,
              tracking_number, cj_order_number, created_at, updated_at
         FROM orders
        WHERE (CAST(id AS TEXT) = ? OR order_number = ?)
          AND lower(customer_email) = ?`,
      [cleanId, cleanId, email.trim().toLowerCase()],
    );
    if (list.length === 0) {
      return NextResponse.json(
        { error: 'No orders found matching this Order ID and Email combination.' },
        { status: 404 },
      );
    }
    return NextResponse.json(list);
  } catch (e) {
    console.warn('[pb-track] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
