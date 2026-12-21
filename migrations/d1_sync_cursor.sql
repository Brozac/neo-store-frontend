-- ═══════════════════════════════════════════════════════════════════════════
-- migrations/d1_sync_cursor.sql — [F109] كيرسور السينك + تصريف المنتجات الميتين
-- ═══════════════════════════════════════════════════════════════════════════
-- المشكل (تشخيص 2026-12-21): price-sync كيمشي بـ ORDER BY updated_at ASC —
-- المنتجات الميتين عند CJ (1602002 "removed from shelves") عمرو ما كيتبدل
-- updated_at تاعهم → كيبقاو دايماً فالراس → كل دورة كتعالج نفس 198 ميت
-- + 1-2 حي برك. cjFailures=198/200 فكل دورة → السينك فعلياً واقف.
--
-- الحل:
--   · synced_at — كيرسور دوران السينك (كيتحرك فكل محاولة: نجاح/فشل/بلا تغيير).
--     updated_at كيبقى بريء = دلالة "آخر تعديل فعلي" (أدمن/سكيمات).
--   · sync_fail_count — عداد فشل CJ حاسم (كود envelope؛ QPS/نقط/شبكة ما كيتحسبوش).
--     ≥ SYNC_MAX_FAILS (default 3، wrangler var) → يتقصى من الدفعات (صفر نقاط).
--     أي نجاح لاحق كيرجعو (sync_fail_count = 0 فالـ UPDATE تاع النجاح).
--
-- الجري على D1 الإنتاج (wrangler d1 execute laclarc-catalog --file ...) ولا REST.
-- ⚠️ ALTER TABLE ADD COLUMN ما عندوش IF NOT EXISTS فـ SQLite — عبارة "duplicate
--    column name" فالإعادة = آمنة، تجاهلها.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE products ADD COLUMN synced_at TEXT;
ALTER TABLE products ADD COLUMN sync_fail_count INTEGER DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_products_price_sync
  ON products(synced_at)
  WHERE cj_product_id IS NOT NULL AND cj_product_id <> '';

-- الباكفيل: الكيرسور يبدأ من آخر تحديث فعلي — نفس ترتيب الطابور القديم حرفياً
UPDATE products
SET synced_at = updated_at
WHERE cj_product_id IS NOT NULL AND cj_product_id <> '' AND synced_at IS NULL;
