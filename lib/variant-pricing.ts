// lib/variant-pricing.ts — [F107 variant-pricing sitewide] سعر لكل فاريانت — المصدر الوحيد للسياسة
// ═══════════════════════════════════════════════════════════════════════════════
// قرار المالك (2026-12-19/20 — fix_prices_20261219.py + variant_backfill_sitewide):
//   كل فاريانت كيبان بسعره الخاص — انتهى عهد "الفاريانتات كامل بسعر المنتج".
//
// السياسة (نفسها حرفياً فـ D1 و PG والاستيراد):
//   k        = price / max_cost        (معامل المنتج — الفاريانت الأغلى كيبقى على سعر المالك)
//   retail_i = ceil99(cost_i × k)      مع أرضية 9.99
//   ceil99(x) = floor(x)+0.99 إلا الجزء العشري ≤ 0.99، وإلا floor(x)+1.99
//
//   ceil99 هنا بالأعداد الصحيحة (scale ×10000، int64 حتى 9.2e18 — products
//   ≤ ~1e7×1e7 = 1e14) → نفس النتيجة حرفياً فالـ SQLite (D1) والـ PostgreSQL
//   (الماستر) — بلا انحراف double. الفاريانت المرتكز (max cost) كيطلع
//   exactly = products.price → الافتراضي فالـ PDP كيتقاحم مع سعر الكارت/الإعلانات.
//
// طبقات التطبيق (كلها نفس المعادلة):
//   · backfill 2026-12-20 — 59,681 صف D1 + 53,803 صف PG — retailPrice معمّر
//   · الاستيراد الجديد — lib/import-cj.ts (applyVariantRetails وقت mapping)
//   · تزامن CJ كل 6 ساعات — lib/price-sync.ts (SQLITE_VARIANT_RETAIL_RECALC كيما تبدل السعر)
//   · تعديل الأدمن — lib/admin-d1.ts (نفس الـ SQL بعد كتابة السعر)
//   · الماستر المحلي — scripts/pg-variant-retail-trigger.sql (BEFORE trigger قبل إشعار D1)
// ═══════════════════════════════════════════════════════════════════════════════
import type { D1DatabaseLike } from './d1';

export const MIN_VARIANT_RETAIL = 9.99;

/** retailPrice لفاريانت واحد — integer-exact (scale 1e-4). نفس دلالات SQL حرفياً. */
export function variantRetail(cost: number, price: number, costs: number[]): number {
  const c4 = Math.round(cost * 10000);
  const p4 = Math.round(price * 10000);
  const m4 = costs.length ? Math.max(...costs.map((c) => Math.round(c * 10000))) : 0;
  if (m4 === 0 || p4 <= 0) return Math.max(MIN_VARIANT_RETAIL, price);
  if (c4 === m4) return price;
  const A = c4 * p4;
  const B = m4 * 10000;
  const q = Math.floor(A / B);
  const r = A - q * B;
  return Math.max(MIN_VARIANT_RETAIL, q + (r * 100 <= 99 * B ? 0.99 : 1.99));
}

/** كيعمّر retailPrice داخل كل فاريانت (in-place) — يُنادى بعد ما يكون السعر النهائي معروف. */
export function applyVariantRetails(variants: Array<Record<string, unknown>>, price: number): void {
  const costs = variants.map((v) => Number(v.variantSellPrice ?? 0) || 0);
  for (const v of variants) {
    v.retailPrice = variantRetail(Number(v.variantSellPrice ?? 0) || 0, price, costs);
  }
}

// ─── SQLite (D1) — معايرة جماعية على مستوى الصف ───
// نفس تعبير الـ backfill (variant_backfill_sitewide_20261220.py) حرفياً.
// statement واحد، بلا لمس updated_at (حماية دورة price-sync oldest-first).
const S_C4 = "CAST(ROUND(CAST(json_extract(je.value,'$.variantSellPrice') AS REAL)*10000) AS INTEGER)";
const S_MC = "COALESCE((SELECT MAX(CAST(ROUND(CAST(json_extract(jj.value,'$.variantSellPrice') AS REAL)*10000) AS INTEGER)) FROM json_each(products.variants) jj), 0)";
const S_PX = "CAST(ROUND(CAST(products.price AS REAL)*10000) AS INTEGER)";
export const SQLITE_VARIANT_RETAIL_RECALC = `UPDATE products
SET variants = (SELECT json_group_array(json_set(je.value,'$.retailPrice',
    CASE
      WHEN ${S_MC} = 0 OR ${S_PX} <= 0 THEN MAX(9.99, products.price)
      WHEN ${S_C4} = ${S_MC} THEN products.price
      ELSE MAX(9.99,
           (${S_C4} * ${S_PX}) / (${S_MC} * 10000)
           + CASE WHEN ((${S_C4} * ${S_PX}) % (${S_MC} * 10000)) * 100 <= 99 * (${S_MC} * 10000)
                  THEN 0.99 ELSE 1.99 END)
    END))
  FROM json_each(products.variants) je)
WHERE id = ? AND variants IS NOT NULL AND variants NOT IN ('[]','') AND json_valid(variants)`;

/** معايرة retailPrice على صف واحد فـ D1 — fail-silent (المنتج بلا فاريانتات = 0 rows). */
export async function d1VariantRetailRecalc(db: D1DatabaseLike, id: number): Promise<void> {
  await db.prepare(SQLITE_VARIANT_RETAIL_RECALC).bind(id).run();
}
