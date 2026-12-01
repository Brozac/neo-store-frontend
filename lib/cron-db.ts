// lib/cron-db.ts — Phase III: عميل SQL للكرون على D1 (خارج getCloudflareContext)
// ═══════════════════════════════════════════════════════════════════════
// 🚨 درس معماري (مازال صحيح): getCloudflareContext كيخدم فقط داخل تدفق fetch
//    تاع OpenNext. داخل scheduled() الكونتكس ما كاينش — الـ cron كيتحصل على env
//    مباشرة من custom-worker.ts. هادا الوحيد اللي كيجيب env.DB من env المعطى.
//
// ⚠️ التحجير 2026-12-01 (Phase III): openRwSql/openRoSql كانوا postgres.js على
//    RW_DATABASE_URL/DIRECT_DATABASE_URL — عهد Supabase/Neon/Hyperdrive الميت
//    (السرّات اتحذفو من الـ Worker فـ 2b63aee). دابا الجوج = محوّل D1 واحد:
//    نفس واجهة CronSql (unsafe/end) باش الكرونات تخدم بلا ما تتبدل منطقياً.
//
// 🔧 المحوّل PG→SQLite (عبارات الكرون مُراجعة يدوياً كلها):
//   · $1..$9           → ?
//   · now() - interval 'X' → datetime('now', '-X')
//   · now()            → datetime('now')
//   · ::jsonb/::text[]/::timestamptz/::int/::uuid → حذف
//   · refresh_category_images() → no-op (proc تاع PG — D1 category_images كتحدث عبر السينك)
// ═══════════════════════════════════════════════════════════════════════

export interface CronSql {
  unsafe(query: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  end(opts?: { timeout?: number }): Promise<void>;
}

/** تحويل PG-isms → SQLite للعبارات المُراجعة تاع الكرونات */
export function pgToSqlite(query: string): string {
  let q = query;
  // interval arithmetic أولاً (قبل now() العادية)
  q = q.replace(/now\(\)\s*-\s*interval\s+'([^']+)'/gi, "datetime('now', '-$1')");
  q = q.replace(/now\(\)\s*\+\s*interval\s+'([^']+)'/gi, "datetime('now', '+$1')");
  q = q.replace(/now\(\)/gi, "datetime('now')");
  // casts تاع PG — حذف
  q = q.replace(/::(jsonb|text\[\]|timestamptz|int|uuid|bigint|smallint|numeric|text)\b/gi, '');
  // positional $N → ?
  q = q.replace(/\$\d+/g, '?');
  return q;
}

/** محوّل D1 كواجهة CronSql — للـ routes اللي كتمرر sql لhelpers الكرون */
export function d1CronSql(db: D1DatabaseLike): CronSql {
  return makeD1CronSql(db);
}

function makeD1CronSql(db: D1DatabaseLike): CronSql {
  return {
    async unsafe(query: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
      const q = pgToSqlite(query);
      // no-op مُدار: proc تاع PG ماكاينش في SQLite — القراءات الجاية فاضية
      if (/refresh_category_images\s*\(/i.test(q)) return [];
      const res = (await db.prepare(q).bind(...params).all<Record<string, unknown>>()) as {
        results?: Record<string, unknown>[];
      };
      return res?.results ?? [];
    },
    async end(): Promise<void> {
      /* no-op — D1 بلا pool */
    },
  };
}

/** env.DB — laclarc-catalog (الاسم openRwSql تاريخي — الكتابة ولى D1 حصراً) */
export async function openRwSql(env: CfCronEnv): Promise<CronSql | null> {
  const db = (env as unknown as { DB?: D1DatabaseLike }).DB;
  if (!db || typeof db.prepare !== 'function') {
    console.warn('[cron-db] env.DB missing — task skipped');
    return null;
  }
  return makeD1CronSql(db);
}

/** القراءة — نفس D1 (كان HYPERDRIVE/DIRECT_DATABASE_URL — عهد ميت) */
export async function openRoSql(env: CfCronEnv): Promise<CronSql | null> {
  return openRwSql(env);
}

/** سجل أحداث موحّد — system_events (D1) */
export async function logSystemEvent(
  sql: CronSql,
  eventType: string,
  details: Record<string, unknown>,
  severity: 'info' | 'warning' | 'error' = 'info',
  orderId: number | null = null,
): Promise<void> {
  try {
    await sql.unsafe(
      `INSERT INTO system_events (event_type, order_id, details, severity)
       VALUES (?, ?, ?, ?)`,
      [eventType.slice(0, 120), orderId, JSON.stringify(details), severity],
    );
  } catch (e) {
    console.warn('[cron-db] logSystemEvent failed:',
      e instanceof Error ? e.message : e);
  }
}

// أنواع بنية دنيا (نفس types/cf-worker.d.ts — بلا اعتماد على workers-types هنا)
interface D1PreparedStatementLike {
  bind(...values: unknown[]): {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    run(): Promise<unknown>;
  };
}
interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}
