// GET /api/admin/system-events — Phase II · D1
// كانت على rpc — ولّات same-origin. ?limit= (≤200) &type= — الرد {events:[...]}
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminSystemEvents } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const limit = Number(url.searchParams.get('limit') ?? 50);
  const type = url.searchParams.get('type');

  const r = await withDb((db) => adminSystemEvents(db, limit, type));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  return NextResponse.json(r);
}
