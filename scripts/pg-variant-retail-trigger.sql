-- ═══════════════════════════════════════════════════════════════════════════
-- scripts/pg-variant-retail-trigger.sql — [F107] سعر لكل فاريانت — الماستر المحلي
-- ═══════════════════════════════════════════════════════════════════════════
-- 📌 كيفاش تتستعمل: فpgAdmin → laclarc_db (الماستر المحلي تاع الـ PC) → Query
--    Tool → الصق الكل → Execute (F5). نفس الطريقة تاع pg-triggers-d1-sync.sql.
--
-- واش كيدير: قبل أي INSERT أو تغيير فـ price/variants على جدول products،
-- كيعاير retailPrice لكل الفاريانتات داخل NEW.variants بنفس سياسة الموقع:
--   k = price/max_cost · retail_i = ceil99(cost_i × k) بأعداد صحيحة (×10000) ·
--   أرضية 9.99 · الفاريانت الأغلى = سعر المنتج بالضبط.
-- هكذا كل صف كيمشي للـ D1 عبر d1_sync_notify/realtime-d1-watcher كيكون ديما
-- متسق — تعديل السعر من الـ PC عمرو ما يرجع مشكل "الفاريانتات بنفس السعر".
--
-- 🧮 لماذا أعداد صحيحة: نفس المعادلة حرفياً فالـ backfill (D1+PG، 2026-12-20)
--   وlib/variant-pricing.ts (الاستيراد/السينك/الأدمن) — لا انحراف double ولا
--   اختلاف بين المخازن. A = cost4×price4 ≤ ~1e14 ≪ int64.
--
-- ⚠️ الجري مرتين آمن (idempotent): CREATE OR REPLACE + DROP TRIGGER IF EXISTS
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION variant_retail_recalc() RETURNS trigger AS $$
DECLARE
    mc bigint;
    px bigint;
BEGIN
    IF NEW.variants IS NULL OR NEW.variants = '[]'::jsonb THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.price = OLD.price
       AND NEW.variants IS NOT DISTINCT FROM OLD.variants THEN
        RETURN NEW; -- لا تغيير فالسعر ولا الفاريانتات → ما كاين ما يتعاير
    END IF;

    SELECT COALESCE(MAX(ROUND(COALESCE((v->>'variantSellPrice')::numeric,0)*10000)::bigint), 0)
      INTO mc
      FROM jsonb_array_elements(NEW.variants) v;
    px := ROUND(NEW.price * 10000)::bigint;

    NEW.variants := (
      SELECT jsonb_agg(
               jsonb_set(e, '{retailPrice}', to_jsonb(
                 CASE
                   WHEN mc = 0 OR px <= 0 THEN GREATEST(9.99::numeric, NEW.price)
                   WHEN ROUND(COALESCE((e->>'variantSellPrice')::numeric,0)*10000)::bigint = mc
                     THEN NEW.price
                   ELSE GREATEST(9.99::numeric,
                        (ROUND(COALESCE((e->>'variantSellPrice')::numeric,0)*10000)::bigint * px)
                          / (mc * 10000)
                        + CASE WHEN ((ROUND(COALESCE((e->>'variantSellPrice')::numeric,0)*10000)::bigint * px)
                                    % (mc * 10000)) * 100 <= 99 * (mc * 10000)
                               THEN 0.99::numeric ELSE 1.99::numeric END)
                 END)) ORDER BY t.ord)
        FROM jsonb_array_elements(NEW.variants) WITH ORDINALITY t(e, ord)
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_products_variant_retail ON products;
CREATE TRIGGER trg_products_variant_retail
BEFORE INSERT OR UPDATE OF price, variants ON products
FOR EACH ROW EXECUTE FUNCTION variant_retail_recalc();

-- ═══════════════════════════════════════════════════════════════════════════
-- التحقق (من بعد الفعال):
--   SELECT tgname FROM pg_trigger WHERE tgrelid = 'products'::regclass
--          AND NOT tgisinternal;                       -- متوقع: trg_products_variant_retail
--   -- تجربة: بدل سعر منتوج فيه فاريانتات وشوف retailPrice تتعاير أوتوماتيكياً،
--   -- الـ watcher كيصيفط الصف المتسق لـ D1 بوحدو.
-- ═══════════════════════════════════════════════════════════════════════════
