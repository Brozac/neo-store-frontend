// GET /api/admin/videos — Phase II · D1
// المنتجات اللي عندها فيديو نشط — bare array
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminVideosList } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const r = await withDb((db) => adminVideosList(db));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  return NextResponse.json(r);
}
