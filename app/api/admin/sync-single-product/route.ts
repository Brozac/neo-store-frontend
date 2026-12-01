// POST /api/admin/sync-single-product — moved-to-local (التحجير 2026-12-01)
// الاستيراد الفردي من الـ Worker يولد id مستقل عن الماستر → تكرار عند السينك.
// المسار الرسمي: massSync.js على الـ PC الماستر → D1 عبر الـ watcher.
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
        'CJ product ingest runs on the local master PC only (massSync.js → NOTIFY → realtime-d1-watcher → D1). Run it from the master, not the edge worker.',
    },
    { status: 501 },
  );
}
