// GET /api/admin/settings — Phase II · D1 (store_settings)
// كانت على rpc (Express) — ولّات same-origin على الحافة. الرد: كائن key→value
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminSettingsGet } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const r = await withDb((db) => adminSettingsGet(db));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  return NextResponse.json(r);
}
