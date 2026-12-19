// lib/d1-checkout.ts — Phase II: هيلبرز الشيكاوت على D1 (بدل نسخ PG)
// ═══════════════════════════════════════════════════════════════════════
// نقل حرفي لمنطق lib/pb/pb-secure-checkout.ts على laclarc-catalog:
//   · الأسعار من DB حصراً (Tenet #1) — قيمة الكلاينت كتتجاهل تماماً
//   · الدوال النقية (calculateSellPrice/applyTieredDiscount) كتعاد من المصدر
//   · الفرق SQLite: IN (...?) بدل ANY($1::int[]) · datetime('now') بدل NOW()
//   · order_items كجدول ما كاينش في D1 — البنود كيتخزنو JSON في orders.items
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';
import type { D1DatabaseLike } from './d1';
import { d1All, d1Run, d1First } from './admin-d1';
import {
  calculateSellPrice,
  applyTieredDiscount,
  type SecureItem,
  type CouponRow,
  type CouponResult,
  PB_ALL_WORLD_COUNTRIES,
} from './pb/pb-secure-checkout';
import { stripeCreateCoupon } from './pb/pb-stripe';

const MAX_ITEM_QUANTITY = 50;

/**
 * نقل حرفي من utils/secureCheckout.js على D1 — الأسعار والـ vid من DB حصراً.
 * الفلترة: stock_status = 1 (shipping_blocked ما كاينش في سكيمة D1).
 */
export async function d1PrepareSecureItems(
  db: D1DatabaseLike,
  clientItems: unknown,
): Promise<{ secureItems: SecureItem[]; serverTotal: number }> {
  if (!clientItems || !Array.isArray(clientItems) || clientItems.length === 0) {
    throw new Error('Cart is empty');
  }

  // 1) تنظيف + دمج المكرر (id_vid)
  const consolidated = new Map<string, { id: number; vid: unknown; quantity: number }>();
  for (const item of clientItems as Record<string, unknown>[]) {
    const rawId = parseInt(String(item.id), 10);
    if (!rawId || isNaN(rawId) || rawId <= 0) continue;
    const rawVid = item.vid ? String(item.vid).trim() : 'DEFAULT';
    const rawQty = Math.min(MAX_ITEM_QUANTITY, Math.max(1, parseInt(String(item.quantity), 10) || 1));
    const key = `${rawId}_${rawVid}`;
    const existing = consolidated.get(key);
    if (existing) {
      existing.quantity = Math.min(MAX_ITEM_QUANTITY, existing.quantity + rawQty);
    } else {
      consolidated.set(key, { id: rawId, vid: item.vid ?? null, quantity: rawQty });
    }
  }
  if (consolidated.size === 0) throw new Error('No valid items found in the cart');

  const itemsToProcess = Array.from(consolidated.values());
  const productIds = [...new Set(itemsToProcess.map((i) => i.id))];

  // 2) استعلام واحد — IN (...?) بمعرفات مبيّنة (صفر SQL حر)
  const placeholders = productIds.map(() => '?').join(', ');
  const rows = await d1All(
    db,
    `SELECT id, title, price, image_url, variants FROM products
      WHERE id IN (${placeholders}) AND stock_status = 1`,
    productIds,
  );
  if (rows.length === 0) throw new Error('Requested products are currently unavailable');

  const productMap = new Map(rows.map((p) => [Number(p.id), p]));
  const secureItems: SecureItem[] = [];
  let serverTotal = 0;

  // 3) لكل عنصر: مطابقة المتغير + التسعير من DB
  for (const item of itemsToProcess) {
    const dbProduct = productMap.get(item.id);
    if (!dbProduct) throw new Error(`Product #${item.id} is out of stock or does not exist`);

    let productVariants: Record<string, unknown>[] = [];
    if (dbProduct.variants) {
      try {
        productVariants =
          typeof dbProduct.variants === 'string'
            ? (JSON.parse(dbProduct.variants) as Record<string, unknown>[])
            : (dbProduct.variants as Record<string, unknown>[]);
      } catch {
        productVariants = [];
      }
    }

    let safeVid: string | null = null;
    let finalItemPrice = parseFloat(String(dbProduct.price));

    if (Array.isArray(productVariants) && productVariants.length > 0) {
      const requestedVid = item.vid ? String(item.vid) : null;
      const exactMatch = requestedVid
        ? productVariants.find((v) => String(v.vid) === requestedVid)
        : undefined;
      let matched = exactMatch || productVariants[0];
      safeVid = (matched.vid as string) || null;
      // ═══ 💰 [variant-pricing F106 — 2026-12-20] سعر الفاريانت الصريح ═══
      // التناقض المبلّغ عليه (5869/5873/5880): كل الفاريانتات (كلوف CJ $2.67 → $76.36)
      // كانو كيتبيعو كلهم بسعر المنتج الواحد — باتري "1PC battery" كيتخلص سعر درون كاملة.
      // retailPrice = سعر تجزئة لكل فاريانت مكتوب فـ variants JSON من الأدمن:
      //   · إلا vid المطلوب طابق فاريانت فيه retailPrice → هو الحكم المطلق،
      //     بحال تماماً للعرض فـ PDP (displayPrice) — لا فجوة سلة/Stripe (Tenet #1 بقي).
      //   · بلا retailPrice → السلوك القديم حرفياً: سعر DB + floor ديال المعادلة.
      //   · vid قديم ما طابق حتى شي فاريانت → سعر DB (ما كتفرضش سعر فاريانت آخر).
      const explicitRetail = Number(matched.retailPrice);
      if (exactMatch && Number.isFinite(explicitRetail) && explicitRetail > 0) {
        finalItemPrice = explicitRetail;
      } else if (matched.variantSellPrice) {
        const variantCalculated = calculateSellPrice(matched.variantSellPrice);
        if (variantCalculated > finalItemPrice) finalItemPrice = variantCalculated;
      }
    }

    finalItemPrice = parseFloat(finalItemPrice.toFixed(2));
    const discountedUnitPrice = applyTieredDiscount(finalItemPrice, item.quantity);
    serverTotal += discountedUnitPrice * item.quantity;

    secureItems.push({
      id: Number(dbProduct.id),
      title: dbProduct.title,
      image_url: dbProduct.image_url,
      price: parseFloat(discountedUnitPrice.toFixed(2)),
      quantity: item.quantity,
      vid: safeVid,
    });
  }

  return { secureItems, serverTotal: parseFloat(serverTotal.toFixed(2)) };
}

/**
 * نقل حرفي من utils/couponHelper.js على D1:
 * fail-closed · expires_at · max_uses/used_count · سقف $0.50 (Stripe min) · حجز ذري.
 */
export async function d1ApplyCouponToTotal(
  db: D1DatabaseLike,
  code: unknown,
  secureTotal: number,
  reserve = true,
): Promise<CouponResult> {
  const fail: CouponResult = { total: secureTotal, applied: false, discount: 0, clamped: false, coupon: null };
  if (!code || typeof secureTotal !== 'number' || secureTotal <= 0) return fail;
  const cleanCode = String(code).toUpperCase().trim().slice(0, 50);
  try {
    const rows = await d1All(
      db,
      `SELECT * FROM coupons
        WHERE code = ?
          AND is_active = 1
          AND (expires_at IS NULL OR expires_at > datetime('now'))
          AND (max_uses IS NULL OR used_count < max_uses)`,
      [cleanCode],
    );
    if (rows.length === 0) return fail;

    const coupon = rows[0] as CouponRow;
    let discount =
      coupon.discount_type === 'percentage'
        ? (secureTotal * Number(coupon.discount_value)) / 100
        : Number(coupon.discount_value);
    if (!Number.isFinite(discount) || discount <= 0) return fail;

    // 🛡️ الحد الأدنى للدفع: Stripe كيرفض أقل من $0.50
    const clamped = discount > secureTotal - 0.50;
    discount = Math.min(discount, Math.max(0, secureTotal - 0.50));

    // حجز ذري — واحد برك كيربح على آخر استعمال متاح
    // 🩹 audit 2026-12-08 (coupon burn): reserve=false (validate-coupon) = تحقق برك —
    //   بلا حرق. الحرق الوحيد عند إنشاء الطلب (checkout/manual/crypto).
    if (reserve && coupon.max_uses !== undefined && coupon.max_uses !== null) {
      const reserved = await d1First(
        db,
        `UPDATE coupons SET used_count = used_count + 1
          WHERE code = ? AND (max_uses IS NULL OR used_count < max_uses)
          RETURNING id`,
        [cleanCode],
      );
      if (!reserved) return fail;
    }

    return {
      total: parseFloat((secureTotal - discount).toFixed(2)),
      applied: true,
      discount: parseFloat(discount.toFixed(2)),
      clamped,
      coupon,
    };
  } catch (e) {
    console.warn('[d1-coupon] apply failed (fail-closed):', e instanceof Error ? e.message : e);
    return fail; // ✅ Fail-closed
  }
}

/**
 * 🩹 audit 2026-12-08 (coupon burn) — رجّع الحرق إلا فشل إنشاء الطلب من بعد
 * (Stripe session / NP invoice / INSERT). MAX(...,0) = آمن حتى للكوبونات
 * بلا سقف (ما كتحرقش أصلاً).
 */
export async function d1ReleaseCoupon(db: D1DatabaseLike, code: unknown): Promise<void> {
  if (!code || typeof code !== 'string') return;
  const cleanCode = code.toUpperCase().trim().slice(0, 50);
  if (!cleanCode) return;
  try {
    await d1Run(
      db,
      `UPDATE coupons SET used_count = MAX(used_count - 1, 0) WHERE code = ? AND used_count > 0`,
      [cleanCode],
    );
  } catch (e) {
    console.warn('[d1-coupon] release failed (best-effort):', e instanceof Error ? e.message : e);
  }
}

// ─── Stripe coupon cache — DB-backed على store_settings (كيعيش عبر deploys) ───
const couponCache = new Map<string, string>();

export async function d1GetOrCreateStripeCoupon(
  db: D1DatabaseLike,
  stripeSecret: string,
  waitUntil: (p: Promise<unknown>) => void,
  couponData: Record<string, unknown>,
): Promise<string | null> {
  const key = JSON.stringify(couponData);
  const cached = couponCache.get(key);
  if (cached) return cached;

  // DB cache أول الشي (كيعيش عبر deploys)
  try {
    const persisted = await d1First(
      db,
      'SELECT value FROM store_settings WHERE key = ?',
      ['stripe_coupon_' + key],
    );
    const v = persisted?.value;
    if (typeof v === 'string' && v) {
      couponCache.set(key, v);
      return v;
    }
  } catch (e) {
    console.warn('[d1] coupon cache read failed:', e instanceof Error ? e.message : e);
  }

  const created = await stripeCreateCoupon(stripeSecret, couponData);
  if (!created.ok || !created.id) return null;
  couponCache.set(key, created.id);
  if (couponCache.size > 200) {
    couponCache.delete(couponCache.keys().next().value as string);
  }
  // persist — ما عادش يتيم
  waitUntil(
    d1Run(
      db,
      `INSERT INTO store_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['stripe_coupon_' + key, created.id],
    ).catch(() => {}),
  );
  return created.id;
}

/** live_pid → مطابقة محلية بـ cj_product_id (بلا CJ calls هنا) */
export async function d1ResolveLivePid(
  db: D1DatabaseLike,
  livePid: string,
): Promise<number | null> {
  try {
    const found = await d1First(
      db,
      'SELECT id FROM products WHERE cj_product_id = ? LIMIT 1',
      [String(livePid).trim().slice(0, 100)],
    );
    return found ? Number(found.id) : null;
  } catch {
    return null;
  }
}

/** الدول المسموحة — shipping_matrix ما كاينش في D1 → fallback دائم (222 دولة) */
export function d1AllowedCountries(): string[] {
  // fallback PB_ALL_WORLD_COUNTRIES — نفس سلوك الـ try/catch تاع مسار PG
  return PB_ALL_WORLD_COUNTRIES;
}
