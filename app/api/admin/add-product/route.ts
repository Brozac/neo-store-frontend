// POST /api/admin/add-product — Phase II · D1
// نفس حراس update-product (price floor 9.99 · title required) → 400
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb, statusFor } from '@/lib/admin-db';
import { adminAddProduct } from '@/lib/admin-d1';
import { parseProductPayload } from '@/lib/admin-product';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const p = parseProductPayload(body);

  const r = await withDb((db) => adminAddProduct(db, p));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  if (r.ok === false) {
    return NextResponse.json({ error: r.error, floor: r.floor }, { status: statusFor(r) });
  }
  return NextResponse.json({ ok: true, id: r.id });
}
