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

// ─── Phase III (2026-12-01): داتا الزبائن — auth/passkeys/shipment/heartbeats ───
// نفس سكيمة لقطة Supabase (download/supa_backup/20261201_0407) بلمسة SQLite:
// is_verified/backed_up/conditional كـ INTEGER 0/1 · timestamps TEXT datetime('now')
const PHASE3_CREATE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    email           TEXT NOT NULL UNIQUE,
    password_hash   TEXT,
    is_verified     INTEGER NOT NULL DEFAULT 0,
    profile_picture TEXT,
    provider        TEXT DEFAULT 'email',
    created_at      TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL,
    public_key  TEXT NOT NULL,
    counter     INTEGER NOT NULL DEFAULT 0,
    transports  TEXT NOT NULL DEFAULT '[]',
    device_type TEXT,
    backed_up   INTEGER NOT NULL DEFAULT 0,
    aaguid      TEXT,
    name        TEXT NOT NULL DEFAULT 'Passkey',
    created_at  TEXT DEFAULT (datetime('now')),
    last_used_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(user_id)`,
  `CREATE TABLE IF NOT EXISTS webauthn_challenges (
    id          TEXT PRIMARY KEY,
    challenge   TEXT NOT NULL UNIQUE,
    type        TEXT NOT NULL,
    user_id     INTEGER,
    uv          TEXT NOT NULL DEFAULT 'preferred',
    conditional INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS shipment_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id    INTEGER NOT NULL,
    event_type  TEXT NOT NULL,
    status_raw  TEXT,
    location    TEXT,
    description TEXT,
    event_time  TEXT DEFAULT (datetime('now')),
    created_at  TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_shipment_order ON shipment_events(order_id, event_time)`,
  // 🩹 ضمان تفرد رقم الطلب LC-YYYY-NNNNN على مستوى قاعدة البيانات (طلب المالك 2026-12-08) —
  //    NULLs القديمة مسموحة فSQLite UNIQUE · نفس الفهرس كيتخلق lazy فlib/order-number.ts
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_number ON orders(order_number)`,
  `CREATE TABLE IF NOT EXISTS cj_webhook_heartbeat (
    id        INTEGER PRIMARY KEY,
    last_at   TEXT NOT NULL,
    last_type TEXT
  )`,
  `INSERT OR IGNORE INTO cj_webhook_heartbeat (id, last_at, last_type) VALUES (1, datetime('now'), 'INIT')`,
];

const PHASE3_ORDER_COLUMNS: [string, string][] = [
  ['customer_city', 'TEXT'],
  ['customer_country', 'TEXT'],
  ['payment_status', "TEXT DEFAULT 'pending'"],
  ['payment_ref', 'TEXT'],
  ['stripe_session_id', 'TEXT'],
  ['manual_since', 'TEXT'],
  ['exchange_options', 'TEXT'],
  ['recovery_email_sent_at', 'TEXT'],
  ['delivered_at', 'TEXT'],
  ['shipped_at', 'TEXT'],
  ['review_token', 'TEXT'],
  ['review_invited_at', 'TEXT'],
  ['review_submitted_at', 'TEXT'],
  ['cogs_data', 'TEXT'],
  ['track_heal_checked_at', 'TEXT'],
  ['cj_parent_order_number', "TEXT DEFAULT ''"],
  ['parent_merged_at', 'TEXT'],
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

  // ─── Phase III: جداول الزبائن ───
  for (const stmt of PHASE3_CREATE_STATEMENTS) {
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

  // ─── Phase III: أعمدة orders الناقصة (لقطة Supabase كاملة) ───
  for (const [col, def] of PHASE3_ORDER_COLUMNS) {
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
    await d1Run(db, `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('schema_version', '3')`);
    applied.push('schema_version=3');
  } catch (e) {
    errors.push(`schema_version → ${e instanceof Error ? e.message : String(e)}`);
  }

  const meta = await d1First(db, `SELECT v FROM d1_meta WHERE k = 'schema_version'`);
  const report = { ok: errors.length === 0, applied, skipped, errors, schema_version: meta?.v ?? null };
  await d1LogEvent(db, 'ADMIN_D1_MIGRATE', { applied: applied.length, skipped: skipped.length, errors: errors.length });
  return NextResponse.json(report);
}
