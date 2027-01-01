import './globals.css';
import { Providers } from './providers';
import Script from 'next/script';
import type { Metadata, Viewport } from 'next';
import { Marcellus } from 'next/font/google';
import { getServerVisibility } from '@/lib/visibilityServer';
import GlobalImgFallback from './components/GlobalImgFallback';

// ✨ SERENE V2 — خط البراند Marcellus (mockup .brandname/.brandtag)
// next/font = self-hosted في البناء — بلا FOUT وبلا طلب خارجي وقت التشغيل
const marcellus = Marcellus({
  weight: '400',
  subsets: ['latin'],
  variable: '--font-marcellus',
  display: 'swap',
});

// ═══════════════════════════════════════════════════════════════════
// 🩹 AUDIT v2.0 — Task 13 (app/layout.tsx)
// FIX-SLASH   — SITE_URL بلا trailing slash → og:url / JSON-LD ما فيهمش // مزدوجة
// FIX-ESCAPE  — JSON-LD كيتحرس < → إغلاق </script> مستحيل (حماية مستقبلية)
// FIX-SEARCH  — SearchAction تحيّد مؤقتاً (target ما متحققش منه + Google حيّدو
//               من 2024) — طريقة الرجوع موثقة فـ README-layout-og-fix.md #2
// DOC-INHERIT — openGraph/twitter كيمرجو shallow — كل صفحة خاصها url ديالها
// ═══════════════════════════════════════════════════════════════════

// ✨ Tenet #4 — مصدر واحد للحقيقة (متسق مع sitemap.ts و robots.ts)
// 🩹 FIX-SLASH — إلا env جات فيها "/" فالآخر → metadataBase والـ JSON-LD
//    كانوا يولّدو example.com//icon-512.png (URL مزدوج = canonical مشوش)
const SITE_URL = (
  process.env.NEXT_PUBLIC_FRONTEND_URL || 'https://laclarc.com'
).replace(/\/+$/, '');

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'Laclarc | Curated Lifestyle, Electric Grooming & Trending Essentials',
    template: '%s | Laclarc',
  },
  description: 'Discover curated trending gear, electric grooming innovations, and lifestyle essentials at Laclarc Store. Pay with crypto (BTC, ETH, USDT & 300+ coins) and enjoy free worldwide express shipping with 100% secure checkout.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
  },
  // ✨ الإعداد الرسمي المدمج لـ Apple PWA
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Laclarc',
  },
  openGraph: {
    title: 'Laclarc | Pay with Crypto — Premium Lifestyle & Grooming Drops',
    description: 'Trending gear & lifestyle essentials with free worldwide shipping. Checkout with Bitcoin, Ethereum, USDT & 300+ coins — instant, secure, card-free.',
    url: SITE_URL,
    siteName: 'Laclarc',
    // 🆕 الصورة الديناميكية — app/opengraph-image.tsx كيرجعها تلقائياً (Next convention)
    // (لا hero-image.jpg — كان غايب من public، والـ dynamic كيولد بلا صيانة)
    locale: 'en_US',
    type: 'website',
    // 📋 DOC-INHERIT (Task 13) — هاد الـ block كيتورث بـ shallow-merge لكل الصفحات:
    // أي صفحة كتعرّف openGraph ديالها وما كتحددش `url` → غادي تاخد SITE_URL (الهوم)!
    // ⚠️ صفحات المنتوجات خاصها openGraph.url + openGraph.images ديالها
    //    (المشاركة فـ WhatsApp/فيسبوك بلا هادشي = كارت الهوم العام — README #4)
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Laclarc | Pay with Crypto — Premium Lifestyle Store',
    description: 'Curated trending items, free worldwide shipping. Pay with BTC, ETH, USDT & 300+ coins.',
    // 🆕 كيورث من opengraph-image تلقائياً — بلا تكرار
    // 📋 DOC-INHERIT — نفس المنطق: الصفحة اللي كتحدد twitter خاصها تحدد الحقول ديالها
    // (اختياري: site: '@handle' — إلا عندك حساب رسمي — README #5)
  },
};

// ✨ zoom متاح — WCAG accessibility
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#5B7EA6',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // 🆓 v28 [total-vanish] — القراءة السيرفرية لكونفيگ الظهور:
  // الـ SSR كيخرج من أول HTML بلا الأقسام المخفية (بلا فلاش، بلا SEO)،
  // والفروع المخفية كيصدهم الـ middleware بـ 404 حقيقية قبل أي render.
  // كاش مُوسم visibility — الحفظ الإداري كيفرّغو فوراً عبر
  // /api/visibility-revalidate. فشل؟ → fail-open (كلشي ظاهر).
  const visibility = await getServerVisibility();

  // 🆕 2026-12-09 — وضع الاختبار ديال Meta Test Events — عمرو ما كيخدم فالإنتاج:
  //   كيتفعل غير بـ ?meta_test=1 فالـ URL ديال المتصفح. القيمة كتجي من GitHub
  //   variable NEXT_PUBLIC_META_TEST_EVENT_CODE (خطوة البناء فـ deploy.yml).
  //   بلا قيمة فالبناء = السطر ما كيتولدش أصلاً. الـ gate هو اللي كيحمي:
  //   الزوار الحقيقيين (بلا ?meta_test=1) الأحداث ديالهم كتمشي للتقارير الحقيقية عادي.
  // 🔧 2027-01-01 [pixel-restore] — fallback مقود بالكود: النشر بلا NEXT_PUBLIC_META_PIXEL_ID
  // فالبناء كان كيخلي السكريبت ما يتحملش → صفر أحداث → 0% catalog match rate.
  // الـ ID هنا هو المربوط رسمياً بالكاتالوغ 1498892889066767 + CAPI (META_CAPI_PIXEL_ID).
  const META_PIXEL_ID = String(process.env.NEXT_PUBLIC_META_PIXEL_ID || '1011930368535433')
    .replace(/[^\d]/g, '');
  const metaTestCode = String(process.env.NEXT_PUBLIC_META_TEST_EVENT_CODE || '')
    .replace(/[^0-9a-zA-Z]/g, '');
  const metaTestLine = metaTestCode
    ? `if (/meta_test=1/.test(location.search)) fbq('init', '${META_PIXEL_ID}', {}, {testEventCode: '${metaTestCode}'});`
    : '';

  return (
    <html lang="en" className={`scroll-smooth ${marcellus.variable}`}>
      <body className="bg-temu-offwhite font-sans antialiased text-gray-900" suppressHydrationWarning>

        {/* 📋 JSON-LD خريطة (P0-SEO 2026-12-05) — الكود ماشي هنا:
            · الهوم (OnlineStore + WebSite + SearchAction) → components/site-jsonld.tsx
              (mount مرة وحدة فـ (home)/page.tsx — القصة فالهيدر ديالو)
            · صفحة المنتوج (Product + BreadcrumbList) → products/[id]/page.tsx
            · الفئات (CollectionPage + BreadcrumbList) → category/[...slug]/page.tsx
            · FAQPage → category/[...slug]/CategorySeoFooter.tsx
            كل واحد كيهرب </script> بـ \u003c (FIX-ESCAPE) */}

        <Providers initialCfg={visibility}>
          {children}
        </Providers>

        {/* 🩹 F108 — الحارس الكلي ديال الصور: كيبدل أي صورة CJ ميتة بـ placeholder
            + كيبلّغ /api/img-report — fail-safe، كيrender null */}
        <GlobalImgFallback />

        {/* Meta Pixel — ⚡ Phase 3: lazyOnload — التتبع لا يزاحم تفاعل الزبون الأول (INP) */}
        {/* ✓ Task 13: الـ ID منقّى بأرقام فقط [^\d] — ما فيهاش XSS */}
        {META_PIXEL_ID && (
          <Script id="meta-pixel" strategy="lazyOnload">
            {`
              !function(f,b,e,v,n,t,s)
              {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
              n.callMethod.apply(n,arguments):n.queue.push(arguments)};
              if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
              n.queue=[];t=b.createElement(e);t.async=!0;
              t.src=v;s=b.getElementsByTagName(e)[0];
              s.parentNode.insertBefore(t,s)}(window, document,'script',
              'https://connect.facebook.net/en_US/fbevents.js');
              fbq('init', '${META_PIXEL_ID}');
              ${metaTestLine}
              fbq('track', 'PageView');
            `}
          </Script>
        )}

        {/* TikTok Pixel — ⚡ Phase 3: lazyOnload (نفس المبدأ) — مجمد فعلياً بلا env */}
        {/* ✓ Task 13: الـ ID منقّى بـ [\w-] — ما فيهاش XSS */}
        {process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID && (
          <Script id="tiktok-pixel" strategy="lazyOnload">
            {`
              !function (w, d, t) {
                w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){var i="https://analytics.tiktok.com/i18n/pixel/events.js";ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=i,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._t[e]=n||{};var o=document.createElement("script");o.type="text/javascript",o.async=!0,o.src=i+"?sdkid="+e+"&lib="+t;var a=document.getElementsByTagName("script")[0];a.parentNode.insertBefore(o,a)};
                ttq.load('${String(process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID).replace(/[^\w-]/g, '')}');
                ttq.page();
              }(window, document, 'ttq');
            `}
          </Script>
        )}
      </body>
    </html>
  );
}
