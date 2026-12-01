// GET /api/orders/my-orders — Phase II (proxy → fallback: JWT نفس سر الباك — D1)
// 401 بلا توكن · 403 توكن غالط · قائمة طلبات المستخدم + status_label.
// الإيميل كيتقرا من الـ JWT نفسو (نفس الـ payload اللي كيصيفطو login/social).
import { NextResponse } from 'next/server';
import { pbProxy } from '@/lib/pb/pb-proxy';
import { getD1 } from '@/lib/d1';
import { getPbJwtSecret, pbVerifyJwt } from '@/lib/pb/pb-jwt';
import { pbExtractToken, pbCsrfOk, pbGetStatusLabel } from '@/lib/pb/pb-secure-checkout';
import { d1All } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  // 1) proxy — معطّل افتراضياً (PB_BACKEND_URL='' → null فوري) — عقد محفوظ
  const proxied = await pbProxy(request, '/api/orders/my-orders');
  if (proxied) return proxied;

  // 2) fallback — D1 على الحافة
  try {
    const { token, viaCookie } = pbExtractToken(request);
    if (!token) {
      return NextResponse.json({ message: 'Access Denied: No token provided' }, { status: 401 });
    }
    if (!pbCsrfOk(request, viaCookie)) {
      return NextResponse.json({ message: 'Forbidden origin' }, { status: 403 });
    }
    const jwtSecret = await getPbJwtSecret();
    if (!jwtSecret) return NextResponse.json({ error: 'Server error' }, { status: 500 });
    const user = await pbVerifyJwt(token, jwtSecret);
    if (!user) {
      return NextResponse.json({ message: 'Invalid or expired token' }, { status: 403 });
    }

    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Server error' }, { status: 500 });

    const userEmail = typeof user.email === 'string' ? user.email.toLowerCase() : null;
    const rows = await d1All(
      db,
      `SELECT id, order_number, status, payment_method, currency, total AS total_amount,
              customer_email, customer_name, shipping_address, items, created_at, updated_at
         FROM orders
        WHERE user_id = ? OR (customer_email = ? AND status != 'pending')
        ORDER BY id DESC LIMIT 200`,
      [typeof user.id === 'number' ? user.id : -1, userEmail ?? '__none__'],
    );
    const withLabels = rows.map((order) => ({ ...order, status_label: pbGetStatusLabel(order.status) }));
    return NextResponse.json(withLabels);
  } catch (e) {
    // 🛡️ بلا صمت — درس 2026-11-19
    console.warn('[pb-orders] fallback failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
