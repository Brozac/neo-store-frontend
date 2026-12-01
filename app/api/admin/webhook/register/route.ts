// POST /api/admin/webhook/register — Phase II · CJ مباشرة من الحافة
// كانت على rpc (مفاتيح CJ عندو) — الآن cjFetch بـ CJ_API_KEY تاع الـ Worker.
// callback الرسمي: https://laclarc.com/api/webhooks/cj
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { cjFetch } from '@/lib/cf-cj';
import { d1LogEvent } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

const CALLBACK_URL = 'https://laclarc.com/api/webhooks/cj';

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  try {
    const res = await cjFetch('/webhook/register', {
      method: 'POST',
      body: { callbackUrl: CALLBACK_URL },
    });
    // CJ: HTTP 200 + envelope.code=200 = نجاح (نفس عقد cjFetch الحي)
    const ok = res.status === 200 && res.data?.code === 200;
    if (ok) {
      await withDb((db) => d1LogEvent(db, 'CJ_WEBHOOK_REGISTER', { callbackUrl: CALLBACK_URL }));
    }
    return NextResponse.json(
      { ok, message: ok ? 'CJ webhook registered — callback: /api/webhooks/cj' : 'CJ register failed', data: res.data ?? null },
      { status: ok ? 200 : 502 },
    );
  } catch (e) {
    console.warn('[admin-webhook-register]', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, message: 'CJ register failed' }, { status: 502 });
  }
}
