// lib/d1-webauthn.ts — Phase III: داتا WebAuthn على D1 (تعويض phasef_webauthn_*)
// ═══════════════════════════════════════════════════════════════════════
// نفس عقود دوال Supabase الميتة حرفياً — المصدر ولى env.DB:
//   · challenge_take = DELETE...RETURNING داخل SQLite → استعمال واحد ذرياً
//     (نفس ذرية الdefiner — الاستهلاك قبل التحقق يمنع الreplay)
//   · challenge_put كينظف المنتهية أصلاً (نفس pruneExpiredChallenges)
//   · transports تخزن JSON string (PG كان text[]) — القراءة تفك الJSON
//   · ON CONFLICT (id) DO UPDATE — إعادة تسجيل نفس الcredential كتعوض السجل
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import type { D1DatabaseLike } from './d1';
import { d1Run, d1First, d1All, d1LogEvent } from './admin-d1';

export interface PbChallengeRow {
  id: string;
  challenge: string;
  type: 'registration' | 'authentication';
  user_id: number | null;
  uv: string;
  conditional: boolean; // SQLite: 0/1 → boolean
}

export interface PbCredRow {
  id: string;
  user_id: number;
  public_key: string;
  counter: number;
  transports: unknown; // JSON string في الداتا — مفكوك عند القراءة
  device_type: string | null;
  backed_up: number;
  aaguid: string | null;
  name: string;
}

/** phasef_webauthn_user_email_name */
export async function waUserEmailName(
  db: D1DatabaseLike,
  userId: number,
): Promise<{ id: number; name: string | null; email: string | null } | null> {
  return (await d1First(
    db,
    'SELECT id, name, email FROM users WHERE id = ? LIMIT 1',
    [userId],
  )) as { id: number; name: string | null; email: string | null } | null;
}

/** phasef_webauthn_cred_list — ASC على created_at (نفس ترتيب الdefiner) */
export async function waCredList(
  db: D1DatabaseLike,
  userId: number,
): Promise<Array<{ id: string; name: string; transports: unknown; created_at: string }>> {
  const rows = (await d1All(
    db,
    `SELECT id, name, transports, created_at
       FROM webauthn_credentials WHERE user_id = ?
      ORDER BY created_at ASC`,
    [userId],
  )) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name ?? 'Passkey'),
    transports: waTransportsOf(r.transports),
    created_at: String(r.created_at ?? ''),
  }));
}

/** phasef_webauthn_cred_upsert(json) — الحقول من جسم الJSON نفسه */
export async function waCredUpsert(
  db: D1DatabaseLike,
  payload: {
    id: string;
    user_id: number;
    public_key: string;
    counter: number;
    transports: string[];
    device_type: string | null;
    backed_up: boolean;
    aaguid: string | null;
    name: string;
  },
): Promise<{ ok: boolean }> {
  await d1Run(
    db,
    `INSERT INTO webauthn_credentials
       (id, user_id, public_key, counter, transports, device_type, backed_up, aaguid, name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       user_id      = excluded.user_id,
       public_key   = excluded.public_key,
       counter      = excluded.counter,
       transports   = excluded.transports,
       device_type  = excluded.device_type,
       backed_up    = excluded.backed_up,
       aaguid       = excluded.aaguid,
       name         = excluded.name`,
    [
      payload.id,
      payload.user_id,
      payload.public_key,
      Math.max(0, Math.trunc(Number(payload.counter) || 0)),
      JSON.stringify(Array.isArray(payload.transports) ? payload.transports : []),
      payload.device_type,
      payload.backed_up === true ? 1 : 0,
      payload.aaguid,
      payload.name || 'Passkey',
    ],
  );
  return { ok: true };
}

/** phasef_webauthn_cred_get */
export async function waCredGet(
  db: D1DatabaseLike,
  credentialId: string,
): Promise<PbCredRow | null> {
  const row = (await d1First(
    db,
    'SELECT id, user_id, public_key, counter, transports, device_type, backed_up, aaguid, name FROM webauthn_credentials WHERE id = ? LIMIT 1',
    [credentialId],
  )) as Record<string, unknown> | null;
  if (!row) return null;
  return { ...(row as unknown as PbCredRow), transports: waTransportsOf(row.transports) };
}

/** phasef_webauthn_cred_touch — counter الجديد + last_used_at */
export async function waCredTouch(
  db: D1DatabaseLike,
  credentialId: string,
  newCounter: number,
): Promise<void> {
  await d1Run(
    db,
    `UPDATE webauthn_credentials
        SET counter = ?, last_used_at = datetime('now')
      WHERE id = ?`,
    [Math.max(0, Math.trunc(Number(newCounter) || 0)), credentialId],
  );
}

/** phasef_webauthn_cred_rename — يتحقق من الملكية (userId) */
export async function waCredRename(
  db: D1DatabaseLike,
  credentialId: string,
  userId: number,
  name: string,
): Promise<{ ok: boolean }> {
  await d1Run(
    db,
    'UPDATE webauthn_credentials SET name = ? WHERE id = ? AND user_id = ?',
    [name, credentialId, userId],
  );
  const row = await d1First(
    db,
    'SELECT id FROM webauthn_credentials WHERE id = ? AND user_id = ? AND name = ?',
    [credentialId, userId, name],
  );
  return { ok: Boolean(row) };
}

/** phasef_webauthn_cred_delete */
export async function waCredDelete(
  db: D1DatabaseLike,
  credentialId: string,
  userId: number,
): Promise<void> {
  await d1Run(db, 'DELETE FROM webauthn_credentials WHERE id = ? AND user_id = ?', [
    credentialId,
    userId,
  ]);
}

/** phasef_webauthn_challenge_put — تنظيف المنتهية + INSERT (ON CONFLICT DO NOTHING) */
export async function waChallengePut(
  db: D1DatabaseLike,
  a: {
    challenge: string;
    type: 'registration' | 'authentication';
    userId: number | null;
    uv: string;
    conditional: boolean;
  },
): Promise<{ ok: boolean }> {
  // pruneExpiredChallenges — نفس الdefiner كان كينقي قبل الإدراج
  await d1Run(db, "DELETE FROM webauthn_challenges WHERE expires_at < datetime('now')");
  await d1Run(
    db,
    `INSERT INTO webauthn_challenges (id, challenge, type, user_id, uv, conditional, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now', '+5 minutes'))
     ON CONFLICT (challenge) DO NOTHING`,
    [
      crypto.randomUUID(),
      a.challenge,
      a.type,
      a.userId,
      a.uv || 'preferred',
      a.conditional === true ? 1 : 0,
    ],
  );
  return { ok: true };
}

/** phasef_webauthn_challenge_take — DELETE...RETURNING = ذري (استعمال واحد مضمون) */
export async function waChallengeTake(
  db: D1DatabaseLike,
  challenge: string,
  type: 'registration' | 'authentication',
): Promise<PbChallengeRow | null> {
  const row = (await d1First(
    db,
    `DELETE FROM webauthn_challenges
      WHERE challenge = ? AND type = ? AND expires_at >= datetime('now')
      RETURNING id, challenge, type, user_id, uv, conditional`,
    [challenge, type],
  )) as Record<string, unknown> | null;
  if (!row) return null;
  return {
    id: String(row.id),
    challenge: String(row.challenge),
    type: row.type as 'registration' | 'authentication',
    user_id: row.user_id == null ? null : Number(row.user_id),
    uv: String(row.uv ?? 'preferred'),
    conditional: Number(row.conditional) === 1,
  };
}

/** phasef_webauthn_challenge_restore — B-L12: فشل التحقق ما يهدمش الchallenge */
export async function waChallengeRestore(
  db: D1DatabaseLike,
  row: PbChallengeRow,
): Promise<void> {
  await d1Run(
    db,
    `INSERT INTO webauthn_challenges (id, challenge, type, user_id, uv, conditional, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now', '+5 minutes'))
     ON CONFLICT (challenge) DO NOTHING`,
    [
      row.id || crypto.randomUUID(),
      row.challenge,
      row.type,
      row.user_id,
      row.uv || 'preferred',
      row.conditional ? 1 : 0,
    ],
  );
}

/** audit للpasskeys — نفس عرف الباك (userId فخانة order_id) */
export async function waAudit(
  db: D1DatabaseLike,
  type: 'PASSKEY_REGISTERED' | 'PASSKEY_LOGIN' | 'PASSKEY_DELETED',
  userId: number,
  details: Record<string, unknown>,
): Promise<void> {
  await d1LogEvent(db, type, details, userId, 'info');
}

/** transports آمنة — PG كان text[]، D1 JSON string */
export function waTransportsOf(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.map(String) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
