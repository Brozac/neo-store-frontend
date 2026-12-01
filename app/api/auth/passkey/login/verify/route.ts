// POST /api/auth/passkey/login/verify — Phase C (port nsb/routes/webauthn.js F#73)
// عام (قبل المصادقة) · body = credential.toJSON()
// الرد نفس شكل /api/login بالضبط + كوكي الجلسة httpOnly (F-H1)
// 200 {message,token,user} · 400 challenge/رد غالط · 401 تحقق فاشل · 404 credential مجهول
// · 429 rate limit (10/15m) · 500 سيرفر
import { NextResponse } from 'next/server';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { getD1 } from '@/lib/d1';
import { waCredGet, waCredTouch } from '@/lib/d1-webauthn';
import { getPbRuntime } from '@/lib/pb/pb-env';
import { pbSignUserJwt } from '@/lib/pb/pb-jwt';
import {
  pbChallengeRestore,
  pbChallengeTake,
  pbExtractChallenge,
  pbJsonBody,
  pbPasskeyAudit,
  pbPasskeyLimitVerify,
  pbWebauthnUserEmailName,
  pbRpConfig,
  pbTransportsOf,
  pbWarn,
  type VerifyAuthenticationResponseOpts,
} from '@/app/api/auth/passkey/_pb-passkey';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const limited = pbPasskeyLimitVerify(request);
  if (limited) return limited;

  try {
    const db = await getD1();
    if (!db) return NextResponse.json({ message: 'Server error' }, { status: 500 });
    const { waitUntil } = await getPbRuntime();

    const body = await pbJsonBody(request);
    const credentialId = typeof body.id === 'string' ? body.id : null;
    const challenge = pbExtractChallenge(body);
    if (!credentialId || !challenge) {
      return NextResponse.json({ message: 'Invalid authentication response.' }, { status: 400 });
    }

    const row = await pbChallengeTake(db, challenge, 'authentication');
    if (!row) {
      return NextResponse.json({ message: 'Challenge expired or already used. Please retry.' }, { status: 400 });
    }

    const cred = await waCredGet(db, credentialId);
    // 404 صريح = إشارة معروفة للclient باش يطلق signalUnknownCredential (دليل authentication §38)
    if (!cred) return NextResponse.json({ message: 'Credential not found.' }, { status: 404 });

    const { rpId, origins } = await pbRpConfig();

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: body as unknown as VerifyAuthenticationResponseOpts['response'],
        expectedChallenge: challenge,
        expectedOrigin: origins,
        expectedRPID: rpId,
        // v9: authenticator (ماشي credential تاع v13+) — مفاتيح credentialID/credentialPublicKey
        authenticator: {
          credentialID: new Uint8Array(Buffer.from(cred.id, 'base64url')),
          credentialPublicKey: new Uint8Array(Buffer.from(cred.public_key, 'base64url')),
          counter: Number(cred.counter) || 0,
          transports: pbTransportsOf(cred.transports),
        },
        requireUserVerification: row.uv === 'required', // 'preferred' مسجل فالسيرفر → relaxation صحيح
      });
    } catch (verifyErr) {
      // counter تراجع = clone suspicion → نفس الرد العام (بلا كشف السبب)
      pbWarn('login/verify challenge', verifyErr);
      await pbChallengeRestore(db, row); // B-L12: فشل التحقق ما يهدمش الchallenge
      return NextResponse.json({ message: 'Invalid credentials' }, { status: 401 });
    }

    if (!verification.verified) {
      return NextResponse.json({ message: 'Invalid credentials' }, { status: 401 });
    }

    const info = verification.authenticationInfo;
    await waCredTouch(db, cred.id, info.newCounter || 0);

    const user = await pbWebauthnUserEmailName(db, Number(cred.user_id));
    if (!user) return NextResponse.json({ message: 'Credential not found.' }, { status: 404 });

    // JWT مطابق تماما لـ/api/login ({id,name} · 7d) — حتى حسابات Google-social كيدخلو هنا
    const token = await pbSignUserJwt({ id: user.id, name: user.name ?? undefined });

    pbPasskeyAudit(db, waitUntil, 'PASSKEY_LOGIN', user.id, {
      credentialId: String(cred.id).slice(0, 8) + '…',
      backedUp: info.credentialBackedUp === true,
    });

    const res = NextResponse.json({
      message: 'Logged in successfully',
      token,
      user: { id: user.id, name: user.name, email: user.email },
    });
    // 🩹 SECURITY-FIX (F-H1): كوكي جلسة httpOnly — نفس الاسم اللي كيقراو الroutes الأخرى
    res.headers.append(
      'Set-Cookie',
      `session_token=${token}; HttpOnly; Secure; Path=/; Max-Age=604800; SameSite=Lax`,
    );
    return res;
  } catch (e) {
    pbWarn('login/verify', e);
    return NextResponse.json({ message: 'Server error' }, { status: 500 });
  }
}
