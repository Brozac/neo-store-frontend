// GET /api/orders/[id]/items — Phase II (proxy → fallback: حماية IDOR — D1)
// 404 Order not found · 403 ماشي المالك · قائمة بنود الطلب.
// المالك = JWT user_id ولا email query param (case-insensitive).
// items في D1 كتجي JSON string في عمود orders.items (ماشي جدول order_items).
import { NextResponse } from 'next/server';
import { pbProxy } from '@/lib/pb/pb-proxy';
import { getD1 } from '@/lib/d1';
import { getPbJwtSecret, pbVerifyJwt } from '@/lib/pb/pb-jwt';
import { pbExtractToken } from '@/lib/pb/pb-secure-checkout';
import { d1All, d1First } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  // 🛡️ SEC-AUDIT 2026-11-23 (N1): orders.id = integer فالـ DB — أي id غير رقمي
  // → 404 فوراً بنفس رد "not found" (بلا enumeration oracle)
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }
  // 1) proxy (نفس path بالضبط) — معطّل افتراضياً — عقد محفوظ
  const proxied = await pbProxy(request, `/api/orders/${encodeURIComponent(id)}/items${new URL(request.url).search}`);
  if (proxied) return proxied;

  // 2) fallback — D1 على الحافة
  try {
    const email = new URL(request.url).searchParams.get('email');

    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Server error' }, { status: 500 });

    const order = await d1First(db, 'SELECT customer_email, user_id, items FROM orders WHERE id = ?', [Number(id)]);
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    // المستخدم الاختياري (JWT)
    let jwtUser: { id?: number } | null = null;
    const { token } = pbExtractToken(request);
    if (token) {
      const jwtSecret = await getPbJwtSecret();
      if (jwtSecret) {
        const user = await pbVerifyJwt(token, jwtSecret);
        if (user && typeof user.id === 'number') jwtUser = { id: user.id };
      }
    }

    const isOwner =
      (jwtUser && Number(order.user_id) === jwtUser.id) ||
      (!!email && String(order.customer_email ?? '').toLowerCase() === email.toLowerCase());

    if (!isOwner) {
      return NextResponse.json(
        { error: 'Unauthorized: You do not have permission to view these items.' },
        { status: 403 },
      );
    }

    // items = JSON string مخزّن وقت الشيكاوت [{id,title,image_url,price,quantity,vid}]
    let stored: Record<string, unknown>[] = [];
    try {
      const parsed = JSON.parse(String(order.items ?? '[]'));
      if (Array.isArray(parsed)) stored = parsed as Record<string, unknown>[];
    } catch { stored = []; }

    const items = stored.map((i) => ({
      quantity: Number(i.quantity ?? 0),
      price_at_purchase: Number(i.price ?? 0),
      title: i.title ?? null,
      image_url: i.image_url ?? null,
    }));
    return NextResponse.json(items);
  } catch (e) {
    // 🛡️ بلا صمت — درس 2026-11-19
    console.warn('[pb-orders] fallback failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
