// POST /api/admin/login — Phase II: دخول محلي 100% (بلا شبكة)
// ═══════════════════════════════════════════════════════════════════════
// التحجير 2026-12-01: rpc/Render خرجو من المعمارية — التحقق من الاعتمادات
// كيتدار هنا: ADMIN_EMAIL/ADMIN_PASSWORD (secrets على الـ Worker) بمقارنة
// ثابتة الزمن (timingSafeEqual على sha256 — بلا leak تاع الطول/المحتوى).
// الكوكي: admin_token_next موقّع HS256/JWT_SECRET — الجار same-origin كامل.
// الكوكي القديم admin_token (عهد rpc) كيتصفى نهائياً (Max-Age=0).
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { pbRateLimit, pbClientIp } from '@/lib/pb/pb-limiter';
import { pbOriginOk } from '@/lib/pb/pb-user';
import { pbSignUserJwt, getPbJwtSecret } from '@/lib/pb/pb-jwt';
import { pbVar, getPbRuntime } from '@/lib/pb/pb-env';
import { ADMIN_COOKIE, ADMIN_TTL_SECONDS } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

const AUTH_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

function cookieAttrs(maxAge: number, expire = false): string {
  return `Max-Age=${expire ? 0 : maxAge}; Path=/; Domain=.laclarc.com; HttpOnly; Secure; SameSite=Lax`;
}

/** digest sha256 — المقارنة على الـ bytes (آمنة على الطول والمحتوى) */
async function safeDigestHex(s: string): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return new Uint8Array(buf);
}

export async function POST(request: Request) {
  if (!pbOriginOk(request)) {
    return NextResponse.json({ message: 'Forbidden origin' }, { status: 403 });
  }
  if (!pbRateLimit(`adminauth:${pbClientIp(request)}`, AUTH_LIMIT.max, AUTH_LIMIT.windowMs)) {
    return NextResponse.json(
      { message: 'Too many requests, please try again after 15 minutes.' },
      { status: 429 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  if (!email || !password) {
    return NextResponse.json({ message: 'Invalid credentials' }, { status: 401 });
  }

  const { env } = await getPbRuntime();
  const adminEmail = pbVar(env, 'ADMIN_EMAIL');
  const adminPassword = pbVar(env, 'ADMIN_PASSWORD');
  if (!adminEmail || !adminPassword) {
    // بلا secrets — الدخول موقوف (نفس الجرس: 500 بوضوح للمالك)
    console.error('[admin-login] ADMIN_EMAIL/ADMIN_PASSWORD secrets missing on worker');
    return NextResponse.json({ message: 'Server error' }, { status: 500 });
  }

  const [emailOk, passOk] = await Promise.all([
    safeDigestHex(email),
    safeDigestHex(password),
  ]);
  const [refEmail, refPass] = await Promise.all([
    safeDigestHex(adminEmail.trim().toLowerCase()),
    safeDigestHex(adminPassword),
  ]);
  const emailMatch = timingSafeEqualBytes(emailOk, refEmail);
  const passMatch = timingSafeEqualBytes(passOk, refPass);

  if (!emailMatch || !passMatch) {
    return NextResponse.json({ message: 'Invalid credentials' }, { status: 401 });
  }

  // ─── الكوكي المحلي (التحقق same-origin بلا شبكة) ───
  const secret = await getPbJwtSecret();
  if (!secret) {
    return NextResponse.json({ message: 'Server error' }, { status: 500 });
  }
  const nextToken = await pbSignUserJwt({ role: 'admin' } as never, secret, ADMIN_TTL_SECONDS);

  const res = NextResponse.json({ message: 'Logged in successfully' }, { status: 200 });
  // تصفية الكوكي القديم (عهد rpc) — ما عاد عندو معنى
  res.headers.append('Set-Cookie', `admin_token=; ${cookieAttrs(0, true)}`);
  res.headers.append(
    'Set-Cookie',
    `${ADMIN_COOKIE}=${encodeURIComponent(nextToken)}; ${cookieAttrs(ADMIN_TTL_SECONDS)}`,
  );
  return res;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
