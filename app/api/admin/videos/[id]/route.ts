// DELETE /api/admin/videos/[id] — Phase II · D1
// إزالة الفيديو من منتج (المنتج يبقى في المتجر) — الرد {success:true}
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { adminClearVideo } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const { id } = await params;
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_000_000_000) {
    return NextResponse.json({ error: 'bad_id', success: false }, { status: 400 });
  }

  const r = await withDb((db) => adminClearVideo(db, pid));
  if (r === null) return NextResponse.json({ error: 'DB unavailable', success: false }, { status: 502 });
  if (r.ok === false) {
    return NextResponse.json({ error: r.error, success: false }, { status: 400 });
  }
  return NextResponse.json({ success: true });
}
