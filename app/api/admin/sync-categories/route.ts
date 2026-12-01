// POST /api/admin/sync-categories — moved-to-local (التحجير 2026-12-01)
// ═══════════════════════════════════════════════════════════════════════
// الاستيراد من الـ Worker تولّد معرفات D1 مستقلة عن الماستر (PG المحلي على
// الـ PC) → تكرار عند السينك. القرار المعماري: الاستيراد الثقيل على الـ PC
// برك (massSync.js → NOTIFY trg_notify_d1_products → realtime-d1-watcher
// → /api/admin/d1-realtime-sync → upsert D1 <1s). الدفعات الكبار:
// scripts/push-local-to-d1.mjs (wrangler d1 execute).
// ═══════════════════════════════════════════════════════════════════════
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
        'CJ category sync runs on the local master PC only (massSync.js → NOTIFY → realtime-d1-watcher → D1). Run it from the master, not the edge worker.',
    },
    { status: 501 },
  );
}
