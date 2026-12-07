// POST /api/admin/webhook/register — Phase II · CJ مباشرة من الحافة
// كانت على rpc (مفاتيح CJ عندو) — الآن cjFetch بـ CJ_API_KEY تاع الـ Worker.
// callback الرسمي: https://laclarc.com/api/webhooks/cj
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb } from '@/lib/admin-db';
import { cjFetch } from '@/lib/cf-cj';
import { d1LogEvent } from '@/lib/admin-d1';
import { getPbRuntime, pbVar } from '@/lib/pb/pb-env';

export const dynamic = 'force-dynamic';

const CALLBACK_URL = 'https://laclarc.com/api/webhooks/cj';

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  try {
    // 🩹 audit 2026-12-08 (?k= register): guard ديال /api/webhooks/cj كيطلب السرّ
    //   على الـ CATALOG/FINANCIAL topics — بلا ?k= كل كولباك من CJ كيرجع 403
    //   → الويب هوكات الكاطالوگ كانت ميتة. fail-closed: بلا سرّ ما كنسجلش URL ميتة.
    const { env } = await getPbRuntime();
    const secret = pbVar(env, 'CJ_WEBHOOK_SECRET');
    if (!secret) {
      return NextResponse.json(
        { ok: false, message: 'CJ_WEBHOOK_SECRET missing — registering would 403 every callback' },
        { status: 503 },
      );
    }
    const callbackUrl = `${CALLBACK_URL}?k=${encodeURIComponent(secret)}`;
    const res = await cjFetch('/webhook/register', {
      method: 'POST',
      body: { callbackUrl },
    });
    // CJ: HTTP 200 + envelope.code=200 = نجاح (نفس عقد cjFetch الحي)
    const ok = res.status === 200 && res.data?.code === 200;
    if (ok) {
      // اللوگ بلا السرّ (system_events ماشي مكان للسيكرات)
      await withDb((db) => d1LogEvent(db, 'CJ_WEBHOOK_REGISTER', { callbackUrl: CALLBACK_URL, with_key: true }));
    }
    return NextResponse.json(
      { ok, message: ok ? 'CJ webhook registered — callback: /api/webhooks/cj?k=…' : 'CJ register failed', data: res.data ?? null },
      { status: ok ? 200 : 502 },
    );
  } catch (e) {
    console.warn('[admin-webhook-register]', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, message: 'CJ register failed' }, { status: 502 });
  }
}
