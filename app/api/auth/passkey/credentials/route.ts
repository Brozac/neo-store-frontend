// GET /api/auth/passkey/credentials — Phase C (port nsb/routes/webauthn.js F#73)
// قائمة بصمات المستخدم (+ rpId وuserId base64url باش الclient يطلق Signal API صح)
// يتطلب Bearer JWT ولا كوكي الجلسة · 200 {rpId,userId,credentials[]} · 401/403/500
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { waCredList } from '@/lib/d1-webauthn';
import {
  pbPasskeyAuth,
  pbPasskeyUserId,
  pbRpConfig,
  pbUserHandle,
  pbWarn,
} from '@/app/api/auth/passkey/_pb-passkey';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ts = (v: string | null): number | null => (v ? new Date(v).getTime() || null : null);

export async function GET(request: Request) {
  const auth = await pbPasskeyAuth(request);
  if (!auth.ok) return auth.res;

  try {
    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Server error' }, { status: 500 });

    const userId = pbPasskeyUserId(auth.user);
    const rows = (await waCredList(db, userId)) ?? [];

    // الباك القديم كان ORDER BY created_at DESC — waCredList كترجع ASC → نفس العقد هنا
    rows.sort((a, b) => (ts(b.created_at) ?? 0) - (ts(a.created_at) ?? 0));

    const { rpId } = await pbRpConfig();

    return NextResponse.json({
      rpId,
      userId: pbUserHandle(userId), // base64url بلا padding — صالح للSignal API
      credentials: rows.map((c) => ({
        id: c.id,
        name: c.name,
        aaguid: null, // القائمة المخزنة ما كتعرضش aaguid للclient (نفس عقد الdefiner)
        transports: Array.isArray(c.transports) ? (c.transports as string[]) : [],
        deviceType: null,
        backedUp: false,
        registeredAt: ts(c.created_at),
        lastUsedAt: null,
      })),
    });
  } catch (e) {
    pbWarn('credentials list', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
