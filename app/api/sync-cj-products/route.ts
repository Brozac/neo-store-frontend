// GET /api/sync-cj-products — moved-to-local (التحجير 2026-12-01)
// ═══════════════════════════════════════════════════════════════════════
// Mass Sync Engine انتقل للماستر المحلي (الـ PC): الاستيراد من الـ Worker
// تولّد معرفات D1 مستقلة عن الماستر (PG) → تكرار عند السينك. السينك الحي:
// massSync.js → NOTIFY trg_notify_d1_products → realtime-d1-watcher (PM2)
// → /api/admin/d1-realtime-sync → upsert D1 + purge <1s. الدفعات الكبار:
// scripts/push-local-to-d1.mjs (wrangler d1 execute).
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;
  return NextResponse.json(
    {
      error: 'moved-to-local',
      message:
        'CJ mass-sync runs on the local master PC only (massSync.js → NOTIFY → realtime-d1-watcher → D1). Run it from the master, not the edge worker.',
    },
    { status: 501 },
  );
}
