// POST /api/auth/social — نقل حرفي من الباك القديم (server.js /api/auth/social · authLimiter)
// موجود؟ → login · جديد → register (provider موثق الإيميل أصلاً — بلا password)
// 🔐 HARDEN (زيادة على الباك): إلا كاين idToken كيتحقق منو عبر Google tokeninfo —
//   الإيميل ديال التوكن خاصو يطابق cleanEmail، وإلا 401 'Email verification failed'
//   (الباك القديم كان كيصدق الإيميل الخام — ATO مفتوح؛ الحماية زايدة والعقد بقى كما هو).
//
// ⚠️ WORKAROUND موثق — hash عشوائي غير قابل للاستعمال للحسابات الاجتماعية:
//   الباك القديم كان كيحط password_hash NULL. الـ definer phasef_user_register
//   كيرفض hash خاوي (bad_input) وما يمكنش نزيدو SQL جديد هنا (SEC definer فقط).
//   الحل: hashSync(randomUUID()+Date.now(), 10) — bcrypt.compare كيفشل دايماً
//   على هاد الـ hash (ما كاينش password كيمشي معاه) → حساب بلا password فعلياً،
//   وآمن: حتى حادث ما يقدر يدخل بكلمة سر على حساب social.
// DB عبر D1 (env.DB) — users مباشرة (Phase III)
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { d1UserByEmail, d1UserRegister, d1UserEvent } from '@/lib/d1-user';
import { getPbJwtSecret, pbSignUserJwt } from '@/lib/pb/pb-jwt';
import { pbRateLimit, pbClientIp } from '@/lib/pb/pb-limiter';
import { hashSync } from 'bcryptjs';

export const dynamic = 'force-dynamic';

const AUTH_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

function normalizeEmail(email: unknown): string {
  return String(email ?? '').trim().toLowerCase();
}

export async function POST(request: Request) {
  try {
    if (!pbRateLimit(`auth:${pbClientIp(request)}`, AUTH_LIMIT.max, AUTH_LIMIT.windowMs)) {
      return NextResponse.json({ message: 'Too many requests, please try again after 15 minutes.' }, { status: 429 });
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const { email, name, provider, idToken } = body;
    // 🔐 audit 2026-12-08 (ATO): idToken إجباري — بلاه أي واحد كيدخل بأي إيميل معروف
    if (!email || !provider || typeof idToken !== 'string' || !idToken) {
      return NextResponse.json({ error: 'email, provider and idToken required' }, { status: 400 });
    }
    if (!['google'].includes(String(provider))) {
      return NextResponse.json({ error: 'Unsupported provider' }, { status: 400 });
    }

    const cleanEmail = normalizeEmail(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 });
    }

    // 🔐 HARDEN — Google tokeninfo (RS256 verification على Google side) + مطابقة الإيميل
    // (idToken ولّى إجباري فوق — التحقق دوماً fail-closed)
    {
      try {
        const infoRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(idToken))}`,
          { signal: AbortSignal.timeout(8000) },
        );
        const info = infoRes.ok
          ? ((await infoRes.json()) as { email?: string; email_verified?: string | boolean } | null)
          : null;
        const infoEmail = info?.email ? String(info.email).toLowerCase() : null;
        if (!infoEmail || infoEmail !== cleanEmail) {
          return NextResponse.json({ error: 'Email verification failed' }, { status: 401 });
        }
      } catch (e) {
        // فشل شبكة/تحقق → fail-closed (كي مختلف على الباك القديم اللي كان كيسكت)
        console.warn('[pb-social] tokeninfo failed:', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Email verification failed' }, { status: 401 });
      }
    }

    const secret = await getPbJwtSecret();
    if (!secret) return NextResponse.json({ error: 'Server error' }, { status: 500 });
    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Server error' }, { status: 500 });

    // موجود؟ → login · جديد → register
    let u = await d1UserByEmail(db, cleanEmail);
    let user: { id: number; name: string | null; email: string | null };

    if (u && u.id != null) {
      user = { id: u.id, name: u.name ?? null, email: u.email ?? null };
      console.log(`🔐 [Social] login via ${String(provider)}: ${cleanEmail}`);
    } else {
      const displayName = String(name || cleanEmail.split('@')[0]).slice(0, 100);
      // ⚠️ hash غير قابل للاستعمال (see header comment) — social = بلا password
      const unusableHash = hashSync(`${crypto.randomUUID()}_${Date.now()}`, 10);
      const reg = await d1UserRegister(db, {
        name: displayName,
        email: cleanEmail,
        passwordHash: unusableHash,
        provider: String(provider),
      });

      if (reg?.ok && reg.id != null) {
        user = { id: reg.id, name: displayName, email: cleanEmail };
        console.log(`🆕 [Social] registered via ${String(provider)}: ${cleanEmail}`);
        // auditEvent('SOCIAL_REGISTER', …) — best-effort بحال الباك (fail-open)
        try {
          await d1UserEvent(db, 'SOCIAL_REGISTER', user.id, {
            provider: String(provider),
            email: cleanEmail,
          });
        } catch (auditErr) {
          console.warn('[pb-social] audit failed:', auditErr instanceof Error ? auditErr.message : auditErr);
        }
      } else if (reg?.reason === 'dup') {
        // سباق تسجيل متوازي → login
        u = await d1UserByEmail(db, cleanEmail);
        if (!u || u.id == null) {
          return NextResponse.json({ error: 'Server error' }, { status: 500 });
        }
        user = { id: u.id, name: u.name ?? null, email: u.email ?? null };
      } else {
        return NextResponse.json({ error: 'Server error' }, { status: 500 });
      }
    }

    // JWT نفس النظام — session bridging مكتمال ({ id, email } · 7d)
    const token = await pbSignUserJwt({ id: user.id, email: user.email ?? undefined }, secret, 7 * 24 * 60 * 60);
    return NextResponse.json({ token, user: { id: user.id, name: user.name, email: user.email } });
  } catch (e) {
    console.warn('[pb-social] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
