import type { Metadata } from 'next';
import HomeClient from './HomeClient';
import SiteJsonLd from '../components/site-jsonld';

// ═══════════════════════════════════════════════════════════════════
// 🩹 SECTION 6 — canonical للهوم (route group (home))
// المشكل: app/page.tsx كانت 'use client' → ما كتقدرش تصدّر metadata، والهوم
//         كتقرا ?search= و ?category= (SearchBar كيدفع لـ /?search=...)
//         = نسخ بلا canonical كيقدر يدخلو للفهرسة
// الحل: route group — نفس الـ URL '/'، الـ client ولّى HomeClient.tsx
//       (نفس الكود حرفياً — diff = 4 أسطر ديال import)، والـ wrapper كيصدّر
//       canonical واحد: كل الـ params كيتوحّدو فـ /
// ⚠️ التوافق: title/description/OG كيتورثو من layout كما كانوا (ما تبدل والو)
// ═══════════════════════════════════════════════════════════════════
// ✨ P0-SEO (2026-12-04): SiteJsonLd رجع للرئيسية — كان يتيم من بعد refactor
//    (home) (التعليمات ديالو كتقول «رندر مرة وحدة فالصفحة الرئيسية» ولكن حتى
//    صفحة ما كانت كتستورده → JSON-LD كامل (OnlineStore + WebSite + SearchAction)
//    غايب من الـ HTML الحي — مثبت بالفحص 2026-12-04: ld+json صفر على /).
//    رندر مرة وحدة هنا برك — ما تستوردش من server component آخر (التكرار
//    موثق فـ vercel/next.js#66896 — شوف الهيدر ديال site-jsonld.tsx).
export const metadata: Metadata = {
  alternates: { canonical: '/' },
};

export default function HomePage() {
  return (
    <>
      <SiteJsonLd />
      <HomeClient />
    </>
  );
}
