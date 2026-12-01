// POST /api/admin/add-review — Phase II · D1 (reviews)
// ريفيو موثّق من اللوحة — verified=true (نفس سلوك الباك القديم)
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb, statusFor } from '@/lib/admin-db';
import { adminAddReview } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const productId = Number(body.product_id);
  const author = String(body.author ?? '').trim().slice(0, 120);
  const rating = Math.round(Number(body.rating));
  const content = String(body.content ?? '').trim().slice(0, 2000);
  if (!Number.isInteger(productId) || productId <= 0 || !author || !content) {
    return NextResponse.json({ error: 'bad_input' }, { status: 400 });
  }
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ error: 'bad_rating' }, { status: 400 });
  }

  const r = await withDb((db) => adminAddReview(db, productId, author, rating, content));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  if (r.ok === false) {
    return NextResponse.json({ error: r.error }, { status: statusFor(r) });
  }
  return NextResponse.json({ ok: true, message: 'Review added successfully!' });
}
