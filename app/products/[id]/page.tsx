import { notFound } from 'next/navigation';
import ProductDetailsClient from './ProductDetailsClient';
import ProductViewBeacon from './ProductViewBeacon';
// 🆕 phase-3 D1-native — القراءات السيرفرية من D1 (env.DB)
// العقد: dbProduct → undefined (ما كاينش DB) / null (404) / الصف.
// أي فشل DB كيرجع أوتوماتيكياً لمسار الـ API الباك تحت — سلوك اليوم محفوظ بالكامل.
import { dbProduct, dbRelated, dbProductsLimit } from '@/lib/db-reads';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://api.laclarc.com';

// ═══ ⚡ PHASE 2 — ISR Beast (High-Performance UI Runtime) ═══
// v3.0 ISR-BUDGET — ساعة revalidate = 235K ISR writes/شهر (200K ديال Hobby) →
//       Vercel طفى المشروع كامل حتى 24 نوفمبر. المنتج كيتبدل غير في CJ sync
//       اليومي (03:00) → 24h كافية + webhook /api/revalidate (REVALIDATE_SECRET)
//       كيحدّث المنتوج فوراً بعد أي تغيير فالباك = ~96% من الكتابات طاحو (24/يوم → 1/يوم)
// أول 100 منتج: pre-rendered وقت الـ build — الباقي: ISR on-demand
// المراجعات: client-side حية (ProductDetailsClient useEffect)
//
// ═══ cpu-diet (2026-12-05) — revalidate: 86400 → 604800 (7 أيام) ═══
// الدليل (Workers Observability 100% · نافذة 24h): Googlebot = 81% ديال CPU
// (ASN 15169: 357 invocation · 114,648ms من 141,586ms) — الذيل الطويل ديال
// 54K منتج كيتعاود يتبنى كل نهار عبر SWR → render كامل 300-1100ms لكل URL
// متكاشا-ميس. بـ 7 أيام: الحافة كتخدم بلا Worker 6 أيام من 7، وre-render
// مرة فالأسبوع لكل URL. التعاش محفوظ بالأحداث كاملين: price-sync (كل 6h) ·
// CJ webhooks (فوري) · edge-cache-purge الأدمن — حيت purgeZoneFiles دابا
// كتغطي /products/{id} فالـ zone purge (قبل كانت غير /api/products/{id})
// + chunking 30 URL/طلب (حد CF) باش الـ purges ديال الدفعات الكبار ماتضيعوش.
export const revalidate = 604800;

// ═══ v2.1 (Task 15) — الفروق على v2.0 ═══
// FIX-SITEURL  — https://laclarc.com كانت مكتوبة بيدك ×7 (canonical · og:url · fallback · JSON-LD)
//                → مصدر واحد SITE_URL بنفس نمط layout.tsx (Task 13): env-driven + بلا trailing slash
// FIX-OGHTTPS  — DB فيها http:// URLs قديمة ديال CJ — WhatsApp كيرفض og:image بلا https
//                (المعاينة كتخرج خاوية) → ترقية للـ CDNs المعروفين قبل ما تمشي لأي وسم
// DOC-PRIORITY — توثيق مثبت بالبرهان الحي للتفاعل مع opengraph-image.tsx ديال الجذر + تحذير الحيد
// locale       — og:locale كان غايب من صفحات المنتوجات (shallow-merge كيبدل الـ openGraph كامل)

// ═══ v2.2 (Task 15-b) — الإضافة ═══
// FIX-OGWS     — أوصاف CJ متعددة الأسطر ('\n <p><br></p>\n'...) كانت كتوصل للوسوم كتبدا
//                بـ '\n Features:\n \n' (مثبت حي 2026-10-17: og:description ديال 78299/77003)
//                → التطبيع ديال whitespace قبل substring: 160 حرف كاملين مفيدين
//                فمعاينة الشار (WhatsApp/FB) و snippet ديال جوجل نقي بلا أسطر خاوية
//                + كيرجع وصف فقط-مسافات للـ fallback إلا كان الوصف كولشي HTML خاوي

// ✨ FIX-SITEURL — مصدر واحد للدومين (اتساق مع layout.tsx Task 13)
const SITE_URL = (process.env.NEXT_PUBLIC_FRONTEND_URL || 'https://laclarc.com').replace(/\/+$/, '');

// ✨ FIX-OGHTTPS — mirror ديال imageOptimizer FIX-HTTP (Task 10) للـ server-side OG.
//    imageOptimizer كيدير الترقية داخل IMG builders ديال الكلاينت — هنا نفس القائمة للسيرفر.
//    Backlog (Tenet #31): استخراج lib/imageUrl.ts مشترك كيتقسم بيناتهم.
const OG_HTTPS_HOSTS = /(^|\.)cjdropshipping\.com$/i;
function httpsify(u: unknown): string {
  const s = String(u ?? '');
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' && OG_HTTPS_HOSTS.test(parsed.hostname)) {
      return s.replace(/^http:\/\//i, 'https://');
    }
  } catch {
    // ماشي URL صالح — كيرجعو كما هو (نفس السلوك ديال قبل، الفيلترة كتتم فالمسار ديال الـ fallback)
  }
  return s;
}

// ⚡ pre-generate أول 100 منتج وقت الـ build — الباقي on-demand
// ℹ️ الترتيب من السيرفر (غير موثق كـ "أحدث") — تحسين مستقبلي: ?minimal=1 (chunk خفيف ids فقط)
export async function generateStaticParams() {
  // 🆕 F106 — DB أولاً (نفس السقف 50 ديال الباك)، fallback للـ API كما هو
  const fromDb = await dbProductsLimit(100);
  if (fromDb) {
    return fromDb
      .slice(0, 100)
      .map((p) => ({ id: String(p.id) }));
  }
  try {
    const res = await fetch(`${API_URL}/api/products?limit=100`, {
      next: { revalidate: 86400 },
      signal: AbortSignal.timeout(10000), // F#63 — build ما يتعلقش على backend نائم
    });
    if (!res.ok) {
      console.warn('generateStaticParams: HTTP', res.status, '— ISR on-demand covers the rest');
      return [];
    }
    const products = await res.json();
    return (Array.isArray(products) ? products : [])
      .slice(0, 100)
      .map((p: { id: number | string }) => ({ id: String(p.id) }));
  } catch (e) {
    console.warn('generateStaticParams: backend unreachable — ISR on-demand covers the rest', e);
    return []; // build ما يطيحش أبداً لو backend نائم — ISR on-demand يمسك الباقي
  }
}

// ═══ 🩹 F#61 CRAWL-SAFE — فشل مؤقت = 500 مؤقت، ماشي 404 دائمي ═══
// القصة المثبتة بالأرقام (12/11): Merchant Center رفض 27.4K منتج (25.6%) بـ
// «Product page unavailable» — الكود القديم كان كيحوّل أي فشل مؤقت للباك
// (429 من AntiClone limiter · 5xx · timeout · شبكة) لـ null → notFound() →
// 404 دائمي. Google كيحسب الـ 404 «ميت للأبد» → المنتج كيتطرد من MC.
// العقد الجديد (عكسي مع F#62 تاع الباك — الـ limiter خرج من العنصر الواحد):
//   · 404 حقيقي من الباك برك = null → notFound() (المنتج محي فعلاً — صادق)
//   · أي فشل مؤقت = throw → 500 مؤقتة → Google كيحسبها «تعالي من بعد»
//     وكيعاود الزحفة — المنتج يبقى Under review بدل ما يتطرد للأبد
//   · retry وحدة بعد 700ms للفشل العابر — micro-burst ما كيقتلش الصفحة
class ProductUnavailableError extends Error {
  status: number;
  constructor(status: number) {
    super(`product backend HTTP ${status}`);
    this.status = status;
  }
}

// ═══ 🩹 F#63 MC-HANG-FIX — الزحفة كتعلّق، ماشي غير كتفشل ═══
// مثبت حي (12/11): صفحات باردة (أول توليد ISR فوق KV) كتعلّق 30-45s بلا جواب —
// fetch بلا timeout كيبقى مفتوح → Googlebot كيعطي timeout → نفس تصنيف
// «Product page unavailable» ديال الـ 500 فالميرشانت سنتر. الحد 6s = هامش
// 2-15× فوق زمن الاستجابة العادي (0.4-3s مباشر) — الطلب المعلّق كيتقطع بسرعة
// ويدخل لعقد F#61 (retry → 500 مؤقتة كتعاود الزحفة، ما كتطردش المنتج).
const PRODUCT_FETCH_TIMEOUT_MS = 6000;

async function fetchProductOnce(id: string) {
  // 🆕 F106 — DB أولاً (undefined = ما كاينش DB → المسار القديم للـ API)
  const pid = parseInt(id, 10);
  if (Number.isInteger(pid) && pid > 0) {
    const fromDb = await dbProduct(pid);
    if (fromDb !== undefined) return fromDb; // null (404 صادقة) ولا الصف
  }
  const res = await fetch(`${API_URL}/api/products/${id}`, {
    next: { revalidate: 86400, tags: [`product-${id}`] },
    signal: AbortSignal.timeout(PRODUCT_FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) return null; // محي حقيقة من الكاطالوگ → 404 صادقة
  if (!res.ok) throw new ProductUnavailableError(res.status); // مؤقت → 500
  return res.json();
}

async function getProduct(id: string) {
  try {
    return await fetchProductOnce(id);
  } catch (e) {
    // 🛡️ بلا صمت — الفلسفة: العبرة فالسجل، الاستسلام هنا = 500 مؤقتة ماشي 404
    console.warn(`getProduct(${id}): transient — retry once`, e);
    if (
      e instanceof ProductUnavailableError ||
      e instanceof TypeError ||
      // F#63 — AbortSignal.timeout كيرمي TimeoutError (DOMException) — نعاودو حتّى هو
      (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'))
    ) {
      await new Promise((r) => setTimeout(r, 700));
      return await fetchProductOnce(id); // فشل تاني = 500 مؤقتة (Google كيعاود)
    }
    throw e; // JSON/أخطاء أخرى = 500 مؤقتة برك — عمرها ما تولي 404
  }
}

async function getRelatedProducts(id: string) {
  // 🆕 F106 — DB أولاً (undefined → المسار القديم للـ API)
  const pid = parseInt(id, 10);
  if (Number.isInteger(pid) && pid > 0) {
    const fromDb = await dbRelated(pid);
    if (fromDb !== undefined) return fromDb;
  }
  try {
    const res = await fetch(`${API_URL}/api/products/${id}/related`, {
      next: { revalidate: 86400, tags: ['products-index'] },
      // F#63 — الـ page كيتسنا بـ Promise.all(product, related) — معلّق هنا = معلّق الصفحة كاملة
      signal: AbortSignal.timeout(PRODUCT_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`getRelatedProducts(${id}): HTTP`, res.status);
      return [];
    }
    return res.json();
  } catch (e) {
    console.warn(`getRelatedProducts(${id}): fetch failed`, e);
    return [];
  }
}

// ✨ SEO-BLURB (v2.3 — طلب المالك 2026-11-07): الوصف القديم كان كيبدا بـ
// "Product information:Material:ABS..." (مواصفات خام مقطوعة) — قبيح فنتائج البحث.
// الجديد: جملة نظيفة دايماً — {title} | Free Worldwide Express Shipping from
// Laclarc — secure checkout, fast delivery.  (مولّد واحد لميتا + OG + JSON-LD)
function seoBlurb(title: unknown, max: number): string {
  const t = String(title || 'This product').replace(/\s+/g, ' ').trim() || 'This product';
  return `${t} | Free Worldwide Express Shipping from Laclarc — secure checkout, fast delivery.`.substring(0, max);
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await getProduct(id);

  if (!product) return { title: 'Product Not Found | Laclarc' };

  // ✨ SEO-BLURB (v2.3): الجملة النظيفة (≤160) — seo_meta_description تبقى الأولوية
  const cleanDescription = seoBlurb(product.title, 160);
  const primaryImage = httpsify(product.image_url || product.image || `${SITE_URL}/icon-512.png`);

  return {
    // 🩹 title.absolute — اتساق مع wrapper الفئة (تحياد template double-branding)
    title: { absolute: product.seo_title || `${product.title} | Laclarc` },
    description: product.seo_meta_description || cleanDescription,
    // ✨ canonical — 73,597 صفحة منتج بلا canonical = duplicate-content risk
    alternates: { canonical: `${SITE_URL}/products/${product.id}` },
    // ═══ DOC-PRIORITY (Task 15) — التفاعل مع opengraph-image.tsx ديال الجذر (Task 13) ═══
    // مثبت حي (2026-10-16 بـ UA ديال facebookexternalhit — بوت WhatsApp/Facebook):
    //   · صفحة منتج: og:image = صورة المنتج الحقيقية ← هاد الـ config كيربح file-convention ديال الجذر
    //   · الهوم: og:image = opengraph-image (البراند 1200×630) حيت ما كاينش config images فهاد الصفحة
    // 🚨 ما تحيدش ولا واحد من الجوج:
    //    حيدت هاد الـ images → 73,597 شير كيرجعو للصورة البراندية العامة
    //    حيدت ملف الجذر → باقي الصفحات (الهوم/الفئات/غ...) بلا صورة OG
    openGraph: {
      title: product.seo_title || `${product.title} | Laclarc`,
      description: product.seo_meta_description || cleanDescription,
      url: `${SITE_URL}/products/${product.id}`,
      siteName: 'Laclarc',
      // ✨ اتساق مع الهوم — shallow-merge كيبدل الـ openGraph كامل (DOC-INHERIT Task 13)
      locale: 'en_US',
      images: [{ url: primaryImage, width: 800, height: 800, alt: product.title }],
      // ℹ️ P3 موثقة: 'product' كان كيسمح بـ og:price... ولكن كيتطلب meta إضافية
      //    برا الأنواع المدعومة فـ Next — WhatsApp/FB خدامين مزيان بـ website
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title: product.title,
      description: product.seo_meta_description || cleanDescription,
      images: [primaryImage],
    },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const [product, relatedProducts] = await Promise.all([
    getProduct(id),
    getRelatedProducts(id),
  ]);

  if (!product) {
    notFound();
  }

  // ⚡ ISR-strict: المراجعات حية عبر client fetch (ProductDetailsClient useEffect
  //    يضرب /api/reviews/{id} أصلاً) — أي fetch no-store هنا كان يقتل الـ ISR
  const initialReviews: { id: number; author: string; rating: number; content: string; country: string; created_at: string; images?: string[] }[] = [];

  // ✨ Schema.org JSON-LD — @graph: Product + BreadcrumbList (SEO / Google)
  // 🩹 TRUST (M#45 × Google spam policy): aggregateRating المزيف (4.9/38) محذوف كلياً —
  //    كان كيتطعم لجوجل مباشرة بينما الواجهة الصادقة كتقول "be the first to review"
  //    (نفس عائلة "Inject Verified Review" المطهورة + تنضيف 237,627 مراجعة وهمية).
  //    جوجل كيعاقب review markup بلا مراجعات معروضة — manual action محتمل على الموقع كامل.
  //    الترقية الحقيقية (Backlog): aggregate من /api/reviews server-side — يتضمن فقط
  //    إلا كانت مراجعات حقيقية معروضة فنفس الـ ISR render.
  // ✨ SEO-BLURB (v2.3): نفس الجملة النظيفة للـ JSON-LD (≤200)
  const cleanDesc = seoBlurb(product.title, 200);
  const gallery: string[] = Array.isArray(product.images)
    ? product.images.filter((i: unknown): i is string => typeof i === 'string' && i.length > 0)
    : [];
  const productImages = Array.from(new Set([
    httpsify(product.image_url || product.image || `${SITE_URL}/icon-512.png`),
    ...gallery.map(httpsify),
  ])) as string[];
  // 🩹 Tenet #38-aware: product.category = مسار كامل (l1/l2/l3) —Breadcrumb متدرج عليه
  const categorySegments = String(product.category || '').split('/').filter(Boolean);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Product',
        name: product.title,
        image: productImages,
        description: cleanDesc,
        sku: `LACLARC-${product.id}`,
        // 🆔 GOOGLE-TRUST — brand متسق مع الفيد (g:brand=Generic): منتجات
        //    غير موسومة → "Generic" هي القيمة الرسمية ديال Google.
        brand: { '@type': 'Brand', name: 'Generic' },
        offers: {
          '@type': 'Offer',
          priceCurrency: 'USD',
          price: product.price,
          availability: product.stock_status !== false ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          url: `${SITE_URL}/products/${product.id}`,
          seller: { '@type': 'Organization', name: 'Laclarc' },
        },
      },
      ...(categorySegments.length > 0 ? [{
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
          ...categorySegments.map((seg: string, i: number) => ({
            '@type': 'ListItem',
            position: i + 2,
            name: seg.replace(/-/g, ' '),
            item: `${SITE_URL}/category/${categorySegments.slice(0, i + 1).join('/')}`,
          })),
          // الصفحة الحالية — بلا item (Google pattern للصفحة النهائية)
          { '@type': 'ListItem', position: categorySegments.length + 2, name: product.title },
        ],
      }] : []),
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        // 🛡️ escape < — عنوان منتج فيه </script> ما يقدرش يكسر ولا يحقن
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      <ProductDetailsClient
        product={product}
        initialReviews={initialReviews}
        relatedProducts={relatedProducts}
      />
      <ProductViewBeacon productId={product.id} title={product.title} price={product.price} />
    </>
  );
}
