// lib/d1-user.ts — Phase III: طبقة داتا الزبائن على D1 (laclarc-catalog)
// ═══════════════════════════════════════════════════════════════════════
// تعويض دوال SECURITY DEFINER phasef_user_* (عهد Supabase — ميتة) بـ SQL
// مباشر على جدول users. نفس العقود حرفياً (نفس الأكواد/الرسائل) — اللي تبدل
// هو المصدر فقط: postgres.js/RW_DATABASE_URL → env.DB (D1).
//
// فروق SQLite الموثقة:
//   · RETURNING مدعوم (SQLite ≥3.35 / D1) — نفس نمط d1-checkout
//   · الإيميل مخزّن lowercase دايماً (normalizeEmail فوق يضمنها)
//   · audit → system_events عبر d1LogEvent (fire-and-forget عند المنادي)
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import type { D1DatabaseLike } from './d1';
import { d1Run, d1First, d1LogEvent } from './admin-d1';

export interface D1UserRow {
  id: number;
  name: string;
  email: string;
  password_hash: string | null;
  is_verified: number; // SQLite: 0/1
  provider: string | null;
  profile_picture: string | null;
}

/** phasef_user_by_email — بلا hash للجلسات العامة (login يستعمل نسخة hash) */
export async function d1UserByEmail(
  db: D1DatabaseLike,
  email: string,
): Promise<D1UserRow | null> {
  return (await d1First(
    db,
    `SELECT id, name, email, password_hash, is_verified, provider, profile_picture
       FROM users WHERE email = ? LIMIT 1`,
    [String(email).trim().toLowerCase()],
  )) as D1UserRow | null;
}

/** phasef_user_register — dup-check + INSERT. reason: 'dup' | 'bad_input' */
export async function d1UserRegister(
  db: D1DatabaseLike,
  a: { name: string; email: string; passwordHash: string; provider: string | null },
): Promise<{ ok: boolean; id?: number; reason?: string }> {
  const cleanEmail = String(a.email).trim().toLowerCase();
  if (!a.name || !cleanEmail || !a.passwordHash) return { ok: false, reason: 'bad_input' };

  const dup = await d1First(db, 'SELECT id FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
  if (dup) return { ok: false, reason: 'dup' };

  // ON CONFLICT DO NOTHING — سباق تسجيل متوازي (نفس حماية الdefiner)
  const res = (await db
    .prepare(
      `INSERT INTO users (name, email, password_hash, is_verified, provider)
       VALUES (?, ?, ?, 0, ?)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
    )
    .bind(a.name.trim().slice(0, 150), cleanEmail, a.passwordHash, a.provider)
    .all<{ id: number }>()) as { results?: Array<{ id: number }> };
  const id = res?.results?.[0]?.id;
  if (id == null) return { ok: false, reason: 'dup' };

  try {
    await d1LogEvent(db, 'USER_REGISTER', { email: cleanEmail, provider: a.provider }, null, 'info');
  } catch {
    /* audit fail-open */
  }
  return { ok: true, id };
}

/** phasef_user_mark_verified */
export async function d1MarkVerified(db: D1DatabaseLike, userId: number): Promise<void> {
  await d1Run(db, 'UPDATE users SET is_verified = 1 WHERE id = ?', [userId]);
}

/** phasef_user_set_password — hash جديد فقط (عقد الSEC: ما كيverifiedش هنا) */
export async function d1SetPassword(
  db: D1DatabaseLike,
  userId: number,
  passwordHash: string,
): Promise<void> {
  await d1Run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
}

/** phasef_user_profile */
export async function d1Profile(
  db: D1DatabaseLike,
  userId: number,
): Promise<{ name: string | null; email: string | null; profile_picture: string | null } | null> {
  return (await d1First(
    db,
    'SELECT name, email, profile_picture FROM users WHERE id = ? LIMIT 1',
    [userId],
  )) as { name: string | null; email: string | null; profile_picture: string | null } | null;
}

/** phasef_user_update_profile — UPDATE + RETURNING نفس شكل الباك */
export async function d1UpdateProfile(
  db: D1DatabaseLike,
  userId: number,
  name: string,
  profilePicture: string | null,
): Promise<{ name: string | null; email: string | null; profile_picture: string | null } | null> {
  return (await d1First(
    db,
    `UPDATE users SET name = ?, profile_picture = ? WHERE id = ?
     RETURNING name, email, profile_picture`,
    [name, profilePicture, userId],
  )) as { name: string | null; email: string | null; profile_picture: string | null } | null;
}

/** phasef_event — audit عام (نفس عرف الباك: userId فخانة order_id) */
export async function d1UserEvent(
  db: D1DatabaseLike,
  eventType: string,
  refId: number | null,
  details: Record<string, unknown>,
  severity: 'info' | 'warning' | 'error' = 'info',
): Promise<void> {
  await d1LogEvent(db, eventType, details, refId, severity);
}

/** أعمدة users الفعلية (تشخيص/تقارير) */
export async function d1UsersCount(db: D1DatabaseLike): Promise<number> {
  const r = await d1First(db, 'SELECT COUNT(*) AS n FROM users');
  return Number(r?.n ?? 0);
}
