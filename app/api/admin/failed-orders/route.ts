// GET /api/admin/failed-orders — Phase II · D1 (أطابور الإنقاذ)
// paid بلا رقم CJ بلا exchange_token — bare array
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminFailedOrdersList } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const r = await withDb((db) => adminFailedOrdersList(db));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  return NextResponse.json(r);
}
