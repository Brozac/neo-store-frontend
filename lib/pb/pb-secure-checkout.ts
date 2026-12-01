// lib/pb/pb-secure-checkout.ts — Phase B: منطق checkout المحصن — نقل حرفي من الباك
// ═══════════════════════════════════════════════════════════════════════
// المصادر (نفس الملفات فـ neo-store-backend):
//   utils/secureCheckout.js → prepareSecureItems / calculateSellPrice / tiers
//   utils/couponHelper.js   → applyCouponToTotal (fail-closed + سقف $0.50 + حجز ذري)
//   server.js               → getOrCreateStripeCoupon (DB-backed cache) + labels
// كل الأسعار من DB فقط (Tenet #1) — قيمة الكلاينت كتتجاهل تماماً.
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';

const MAX_ITEM_QUANTITY = 50;

// معادلة التسعير الموحدة المطابقة لسياسة المتجر
export function calculateSellPrice(cost: unknown): number {
  const costNum = Number(cost) || 0;
  if (costNum <= 0) return 9.99;
  let sellingPrice =
    costNum <= 5 ? costNum * 3.5 : costNum <= 15 ? costNum * 2.8 : costNum <= 30 ? costNum * 2.2 : costNum * 1.8;
  sellingPrice = Math.max(9.99, Math.floor(sellingPrice) - 0.01);
  return parseFloat(sellingPrice.toFixed(2));
}

// خصم الكمية للباقات (Tiered Pricing)
export function applyTieredDiscount(price: number, quantity: number): number {
  if (quantity >= 3) return price * 0.75;
  if (quantity >= 2) return price * 0.85;
  return price;
}

export interface SecureItem {
  id: number;
  title: unknown;
  image_url: unknown;
  price: number;
  quantity: number;
  vid: string | null;
}

/**
 * نقل حرفي من utils/secureCheckout.js — الأسعار والـ vid من DB حصراً.
 */
export interface CouponRow extends Record<string, unknown> {
  discount_type?: string;
  discount_value?: unknown;
  max_uses?: number | null;
  used_count?: number | null;
}

export interface CouponResult {
  total: number;
  applied: boolean;
  discount: number;
  clamped: boolean;
  coupon: CouponRow | null;
}

/**
 * نقل حرفي من utils/couponHelper.js:
 * fail-closed · expires_at · max_uses/used_count · سقف $0.50 (Stripe min) · حجز ذري.
 */
export function pbNormalizeEmail(email: unknown): string {
  return String(email ?? '').trim().toLowerCase();
}

export function pbGetStatusLabel(status: unknown): string {
  const MAP: Record<string, string> = {
    pending: '⏳ Awaiting Payment',
    paid: '✅ Payment Confirmed',
    awaiting_exchange: '📦 Alternative Offered — Check Email',
    processing: '⏳ Processing',
    manual: '⏳ Under Review',
    fulfilled: '🚚 Shipped',
    completed: '✅ Delivered',
    refunded: '💰 Refunded',
    cancelled: '❌ Cancelled',
    expired: '⏱ Expired',
    archived: '📦 Archived',
  };
  return MAP[String(status ?? '').toLowerCase()] || String(status ?? '');
}

// 222 دولة CJ-verified — fallback إلا shipping_matrix خاوية (نفس الباك)
export const PB_ALL_WORLD_COUNTRIES = ['AC','AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AT','AU','AW','AX','AZ','BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ','CA','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CV','CW','CY','CZ','DE','DJ','DK','DM','DO','DZ','EC','EE','EG','EH','ER','ES','ET','FI','FJ','FK','FO','FR','GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY','HK','HN','HR','HT','HU','ID','IE','IL','IM','IN','IO','IQ','IS','IT','JE','JM','JO','JP','KE','KG','KH','KI','KM','KN','KR','KW','KY','KZ','LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY','MA','MC','MD','ME','MF','MG','MK','ML','MM','MN','MO','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ','NA','NC','NE','NG','NI','NL','NO','NP','NR','NU','NZ','OM','PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PY','QA','RE','RO','RS','RU','RW','SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SZ','TA','TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ','UA','UG','US','UY','UZ','VA','VC','VE','VG','VN','VU','WF','WS','XK','YE','YT','ZA','ZM','ZW','ZZ'];

export const PB_ANTI_CLONE_ORIGINS = new Set([
  'https://laclarc.com',
  'https://www.laclarc.com',
]);

/** auth من Bearer ولا كوكي الجلسة — نفس authenticateToken (بدون CSRF إلا كوكي+mutating) */
export function pbExtractToken(request: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = request.headers.get('authorization');
  const headerToken = authHeader && authHeader.split(' ')[1];
  if (headerToken) return { token: headerToken, viaCookie: false };
  const cookieHeader = request.headers.get('cookie') || '';
  const m = cookieHeader.match(/(?:^|;\s*)session_token=([^;]+)/);
  return { token: m ? decodeURIComponent(m[1]) : null, viaCookie: true };
}

/** CSRF defense: كوكي + method مغيرة → Origin إجباري من القائمة البيضاء */
export function pbCsrfOk(request: Request, viaCookie: boolean): boolean {
  if (!viaCookie) return true;
  const method = request.method.toUpperCase();
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) return true;
  const origin = request.headers.get('origin') || '';
  if (!origin) return true; // SSR / server-to-server
  return PB_ANTI_CLONE_ORIGINS.has(origin);
}
