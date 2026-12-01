// PUT /api/admin/settings/[key] — Phase II · D1 (store_settings subkeys)
// كانت على rpc — ولّات same-origin. {value} إجباري (نص ≤ 10KB، key ≤ 80)
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminSettingsPut } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const { key } = await params;
  const cleanKey = String(key ?? '').trim().toLowerCase();
  const body = (await request.json().catch(() => ({}))) as { value?: unknown };
  if (body.value === undefined || body.value === null) {
    return NextResponse.json({ error: 'value_required' }, { status: 400 });
  }
  const value =
    typeof body.value === 'string'
      ? body.value
      : typeof body.value === 'boolean'
        ? String(body.value)
        : JSON.stringify(body.value);

  const r = await withDb((db) => adminSettingsPut(db, cleanKey, value));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  if (r.ok === false) {
    return NextResponse.json({ error: r.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, key: r.key });
}
