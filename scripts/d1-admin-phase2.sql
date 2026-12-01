-- ═══════════════════════════════════════════════════════════════════════
-- scripts/d1-admin-phase2.sql — Phase II: سكيمة الإدارة على D1 (laclarc-catalog)
-- ═══════════════════════════════════════════════════════════════════════
-- الهدف: لوحة الإدارة + الشيكاوت على D1 (التحجير 2026-12-01 — بلا Supabase).
-- التطبيق: POST /api/admin/d1-migrate (idempotent — adminGuard) ولا يدوياً:
--   npx wrangler d1 execute laclarc-catalog --remote --file scripts/d1-admin-phase2.sql
-- ملاحظة: ALTER TABLE ADD COLUMN ما عندوش IF NOT EXISTS في SQLite — الـ route
--   كيتعامل مع "duplicate column" كنجاح. CREATE TABLE كاملين بـ IF NOT EXISTS.
-- ═══════════════════════════════════════════════════════════════════════

-- ─── orders +18 عمود (عقد اللوحة + الشيكاوت + الويبهوك) ───
-- customer_phone · receipt_url · cj_order_number · exchange_token ·
-- tracking_number · verified_amount · declared_amount · verification_mismatch ·
-- reject_reason · halt_*×4 · user_id · utm_*×3 · click_id
ALTER TABLE orders ADD COLUMN customer_phone TEXT;
ALTER TABLE orders ADD COLUMN receipt_url TEXT;
ALTER TABLE orders ADD COLUMN cj_order_number TEXT;
ALTER TABLE orders ADD COLUMN exchange_token TEXT;
ALTER TABLE orders ADD COLUMN tracking_number TEXT;
ALTER TABLE orders ADD COLUMN verified_amount REAL;
ALTER TABLE orders ADD COLUMN declared_amount REAL;
ALTER TABLE orders ADD COLUMN verification_mismatch INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN reject_reason TEXT;
ALTER TABLE orders ADD COLUMN halt_reason TEXT;
ALTER TABLE orders ADD COLUMN halt_number TEXT;
ALTER TABLE orders ADD COLUMN halt_probe_status TEXT;
ALTER TABLE orders ADD COLUMN halt_probe_order_num TEXT;
ALTER TABLE orders ADD COLUMN user_id INTEGER;
ALTER TABLE orders ADD COLUMN utm_source TEXT;
ALTER TABLE orders ADD COLUMN utm_medium TEXT;
ALTER TABLE orders ADD COLUMN utm_campaign TEXT;
ALTER TABLE orders ADD COLUMN click_id TEXT;

-- ─── system_events.order_id (audit trail مربوط بالطلب) ───
ALTER TABLE system_events ADD COLUMN order_id INTEGER;

-- ─── payment_gateways (بذرة: stripe·crypto ON — baridimob OFF) ───
CREATE TABLE IF NOT EXISTS payment_gateways (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  gateway_key  TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled)
  VALUES ('stripe', 'Stripe', 1);
INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled)
  VALUES ('crypto', 'Crypto', 1);
INSERT OR IGNORE INTO payment_gateways (gateway_key, display_name, enabled)
  VALUES ('baridimob', 'BaridiMob', 0);

-- ─── coupons (عقد الشيكاوت: expires_at/max_uses/used_count — fail-closed) ───
CREATE TABLE IF NOT EXISTS coupons (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL UNIQUE,
  discount_type  TEXT NOT NULL,           -- 'percentage' | 'fixed'
  discount_value REAL NOT NULL,
  is_active      INTEGER NOT NULL DEFAULT 1,
  expires_at     TEXT,
  max_uses       INTEGER,
  used_count     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('LACLARC10', 'percentage', 10);
INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('RECOVER10', 'percentage', 10);
INSERT OR IGNORE INTO coupons (code, discount_type, discount_value) VALUES ('NEXT5', 'fixed', 5);

-- ─── reviews (الريفايو الموثق من اللوحة + invites) ───
CREATE TABLE IF NOT EXISTS reviews (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  author     TEXT NOT NULL,
  rating     INTEGER NOT NULL,
  content    TEXT NOT NULL,
  verified   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id, created_at);

-- ─── نسخة السكيما ───
INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('schema_version', '2');
