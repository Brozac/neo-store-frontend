// POST /api/admin/auto-categorize — moved-to-local (التحجير 2026-12-01)
// التصنيف بالجملة على الماستر (PG) برك — D1 كيتلقى بالسينك.
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;
  return NextResponse.json(
    {
      error: 'moved-to-local',
      message:
        'Bulk auto-categorization runs on the local master PC only (massSync.js pipeline → NOTIFY → realtime-d1-watcher → D1).',
    },
    { status: 501 },
  );
}
