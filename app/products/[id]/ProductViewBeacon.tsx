'use client';

// app/products/[id]/ProductViewBeacon.tsx — phase-abc: product_view beacon (البند 9)
// ═══════════════════════════════════════════════════════════════════════
// مكوّن صغير client-side — كيطلق نبضة product_view → /api/analytics/collect
// → STORE_ANALYTICS.writeDataPoint (بلا أي صف في Supabase).
//
// ليش client-side وماشي server-side؟ الـ HTML تاع PDP كيتخدم من الحافة
// (zone cache s-maxage) — HIT ما كيوصلش للـ Worker أصلاً — إذن العد
// السيرفري كيغلط بالنقص. الـ beacon كيجري فالمتصفح دائماً = العد الحقيقي
// للزوار حتى على الـ HTML المتكاشي. المكون منفصل على ProductDetailsClient
// (ملف ~122KB) باش أي تعديل إضافي ما يلمسش الملف الكبير.
//
// 🆕 2026-12-09 — الإطلاق (فيسبوك أوروبا/أمريكا): زدنا Meta ViewContent
// (trackMeta من app/lib/meta-events.ts) — نفس الـ mount، نفس العقد
// (مرة وحدة لكل mount فعلي). props جداد: title + price (من page.tsx).
// ═══════════════════════════════════════════════════════════════════════
import { useEffect } from 'react';
import { sendAnalyticsBeacon } from '@/lib/beacon';
import { trackMeta, META_CURRENCY } from '@/lib/meta-events';

export default function ProductViewBeacon({
  productId,
  title,
  price,
}: {
  productId: number | string;
  title?: string;
  price?: number | string;
}) {
  useEffect(() => {
    const pid = Number(productId);
    if (Number.isFinite(pid) && pid > 0) {
      sendAnalyticsBeacon('product_view', { productId: Math.floor(pid) });
      // 🆕 Meta ViewContent — القيمة بالدولار (سعر المنتج) — parse tolerant
      const p =
        typeof price === 'number'
          ? price
          : Number(String(price ?? '').replace(/[^0-9.-]/g, ''));
      trackMeta('ViewContent', {
        content_ids: [String(productId)],
        content_type: 'product',
        content_name: title || '',
        value: Number.isFinite(p) ? p : 0,
        currency: META_CURRENCY,
      });
    }
    // مرة وحدة لكل mount فعلي — ركوب/هبوط الروت = view جديد (نفس عقد PDC mount)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
