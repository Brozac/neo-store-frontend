// ═══ LC-YYYY-NNNNN — رقم الطلب الذكي الموحد (طلب المالك 2026-12-08) ═══
// الصيغة: LC-<سنة الإنشاء تلقائياً>-<رقم التسلسل بحشو 5 أرقام>
//   LC     = اختصار الموقع
//   YYYY   = سنة الإنشاء — "ذكي يعرف وش من عام راه فيه" (UTC، نفس
//            created_at = datetime('now') — على Workers المنطقة الزمنية UTC
//            فالسنة كتطابق دائماً سنة الطلب)
//   NNNNN  = رقم الطلب (id) بحشو 5 أرقام — كيتوسع تلقائياً فوق 99999
//            (padStart ما كيقطعش، كيزيد الأرقام على قد الرقم)
// التفرد ("كل زبون برقم طلبيتو بلا تداخل حتى كيكبر الموقع"):
//   1) البنية: مشتق من id (rowid ما كيتعاوش داخل عمر الجدول) → مستحيل الرياضياً
//   2) الضمان القانوني: UNIQUE INDEX على orders.order_number (DB-level —
//      كيتخلق lazy هنا + موجود تا فd1-migrate) — أي تداخل مستقبلي كيرمي خطأ
//      فالـ DB ماشي فالسيلنت
import { d1Run } from '@/lib/admin-d1';
import type { D1DatabaseLike } from '@/lib/d1';

let uniqueIndexReady = false;

/** LC-YYYY-NNNNN من id الطلب — السنة من ساعة الإنشاء تلقائياً */
export function orderNumberForId(orderId: number): string {
  const year = new Date().getUTCFullYear();
  return `LC-${year}-${String(orderId).padStart(5, '0')}`;
}

/** التخزين في DB + ضمان الفهرس الفريد (lazy، مرة لكل isolate) — best-effort:
 *  فشل التخزين ما كيكسرش الشيكاوت (العرض كيرجع للإشتقاق من id فtrack-order/my-orders) */
export async function assignOrderNumber(db: D1DatabaseLike, orderId: number): Promise<string> {
  const orderNumber = orderNumberForId(orderId);
  try {
    if (!uniqueIndexReady) {
      await d1Run(
        db,
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_number ON orders(order_number)',
      );
      uniqueIndexReady = true;
    }
    await d1Run(db, 'UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber, orderId]);
  } catch (e) {
    console.warn(
      '[order-number] persist failed (display falls back to id):',
      e instanceof Error ? e.message : e,
    );
  }
  return orderNumber;
}
