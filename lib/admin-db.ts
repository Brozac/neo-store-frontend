// lib/admin-db.ts — Phase II: لوحة الإدارة على D1 (env.DB — laclarc-catalog)
// ═══════════════════════════════════════════════════════════════════════
// التحجير المعماري 2026-12-01: Supabase/Hyperdrive/Render خارجوا نهائياً.
// كل القراءة/الكتابة الإدارية كتدوز على D1 على الحافة (نفس binding DB تاع
// الكاتالوگ — getD1). المنطق الإداري كامل في lib/admin-d1.ts (دوال أعمال
// صريحة بـ SQL ديني ممنوع من الـ body) — هاد الملف غير الواجهة المشتركة.
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import { getD1, type D1DatabaseLike } from './d1';

/** كل العمليات داخل وحدة واحدة — null = DB غير مربوط ولا فشل (→ 502 نظيف) */
export async function withDb<T>(fn: (db: D1DatabaseLike) => Promise<T>): Promise<T | null> {
  const db = await getD1();
  if (!db) return null;
  try {
    return await fn(db);
  } catch (e) {
    console.warn('[admin-db] query failed:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** أخطاء الجرس الدلالية → كود HTTP (already_booked/bad_status → 409 · not_found → 404) */
export function statusFor(r: Record<string, unknown> | null): number {
  const err = String((r as { error?: string })?.error ?? '');
  if (err === 'already_booked' || err === 'exchange_order' || err === 'bad_status') return 409;
  if (err === 'not_found') return 404;
  return 400;
}
