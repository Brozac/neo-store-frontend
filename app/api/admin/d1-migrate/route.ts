// POST /api/admin/d1-migrate — Phase II: تطبيق سكيمة الإدارة على D1 (idempotent)
// ═══════════════════════════════════════════════════════════════════════
// حارس: adminGuard (نفس اللوحة) — التشغيل: بعد الديپلوى ولا يدوياً من اللوحة.
// CREATE TABLE IF NOT EXISTS كيمشي raw · ALTER ADD COLUMN كيتقبل "duplicate
// column" كنجاح (SQLite ما عندوش IF NOT EXISTS للـ ALTER) · البذور OR IGNORE.
// الرد: {ok, applied:[], skipped:[], errors:[]} — audit في system_events.
// ═══════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { getD1 } from '@/lib/d1';
import { d1LogEvent, d1Run, d1First } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

const ORDER_COLUMNS: [string, string][] = [
  ['customer_phone', 'TEXT'],
  ['receipt_url', 'TEXT'],
  ['cj_order_number', 'TEXT'],
  ['exchange_token', 'TEXT'],
  ['tracking_number', 'TEXT'],
  ['verified_amount', 'REAL'],
  ['declared_amount', 'REAL'],
  ['verification_mismatch', 'INTEGER DEFAULT 0'],
  ['reject_reason', 'TEXT'],
  ['halt_reason', 'TEXT'],
  ['halt_number', 'TEXT'],
  ['halt_probe_status', 'TEXT'],
  ['halt_probe_order_num', 'TEXT'],
  ['user_id', 'INTEGER'],
  ['utm_source', 'TEXT'],
  ['utm_medium', 'TEXT'],
  ['utm_campaign', 'TEXT'],
  ['click_id', 'TEXT'],
];

const CREATE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS payment_gateways (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    gateway_key  TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    enabled      INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS coupons (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    code           TEXT NOT NULL UNIQUE,
    discount_type  TEXT NOT NULL,
    discount_value REAL NOT NULL,
    is_active      INTEGER NOT NULL DEFAULT 1,
    expires_at     TEXT,
    max_uses       INTEGER,
    used_count     INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS reviews (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    author     TEXT NOT NULL,
    rating     INTEGER NOT NULL,
    content    TEXT NOT NULL,
    verified   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id, created_at)`,
  `INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled) VALUES ('stripe', 'Stripe', 1)`,
  `INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled) VALUES ('crypto', 'Crypto', 1)`,
  `INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled) VALUES ('baridimob', 'BaridiMob', 0)`,
  `INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('LACLARC10', 'percentage', 10)`,
  `INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('RECOVER10', 'percentage', 10)`,
  `INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('NEXT5', 'fixed', 5)`,
  `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('schema_version', '2')`,
];

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const db = await getD1();
  if (!db) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });

  const applied: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  for (const stmt of CREATE_STATEMENTS) {
    const label = stmt.replace(/\s+/g, ' ').slice(0, 60);
    try {
      await d1Run(db, stmt);
      applied.push(label);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already exists/i.test(msg)) skipped.push(label);
      else errors.push(`${label} → ${msg.slice(0, 120)}`);
    }
  }

  for (const [col, def] of ORDER_COLUMNS) {
    try {
      await d1Run(db, `ALTER TABLE orders ADD COLUMN ${col} ${def}`);
      applied.push(`orders.${col}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/duplicate column/i.test(msg)) skipped.push(`orders.${col}`);
      else errors.push(`orders.${col} → ${msg.slice(0, 120)}`);
    }
  }

  try {
    await d1Run(db, `ALTER TABLE system_events ADD COLUMN order_id INTEGER`);
    applied.push('system_events.order_id');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/duplicate column/i.test(msg)) skipped.push('system_events.order_id');
    else errors.push(`system_events.order_id → ${msg.slice(0, 120)}`);
  }

  const meta = await d1First(db, `SELECT v FROM d1_meta WHERE k = 'schema_version'`);
  const report = { ok: errors.length === 0, applied, skipped, errors, schema_version: meta?.v ?? null };
  await d1LogEvent(db, 'ADMIN_D1_MIGRATE', { applied: applied.length, skipped: skipped.length, errors: errors.length });
  return NextResponse.json(report);
}
