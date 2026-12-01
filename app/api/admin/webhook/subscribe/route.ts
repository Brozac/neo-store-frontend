// POST /api/admin/webhook/subscribe — Phase II · تجديد اشتراكات CJ من الحافة
// renewCjWebhookSubscriptions — idempotent (يجدّد نافذة 30 يوم — بلا سقف إضافي)
// اللوج الداخلي fail-open (cron-db بلا PG → sql=null → skip logging بلا ضرر)
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { renewCjWebhookSubscriptions } from '@/lib/cj-webhook-subs';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  try {
    const r = await renewCjWebhookSubscriptions();
    return NextResponse.json(
      {
        ...r,
        ok: r.ok,
        message: `Webhook subscriptions renewed — collected: ${r.collected}, renewed: ${r.renewed}, failed: ${r.failed}, batches: ${r.batches}.`,
      },
      { status: r.ok ? 200 : 502 },
    );
  } catch (e) {
    console.warn('[admin-webhook-subscribe]', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, message: 'Webhook renewal failed' }, { status: 502 });
  }
}
