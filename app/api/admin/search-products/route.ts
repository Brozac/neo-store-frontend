// GET /api/admin/search-products?q= — Phase II · D1
// آخر 30 منتج / بحث بالعنوان أو ID — bare array
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminSearchProducts } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const q = new URL(request.url).searchParams.get('q') ?? '';
  if (q.length > 200) {
    return NextResponse.json({ error: 'bad_input' }, { status: 400 });
  }

  const r = await withDb((db) => adminSearchProducts(db, q));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  return NextResponse.json(r);
}
