// app/category/[...slug]/page.tsx - Server Wrapper (SEO Metadata + Content)
// Task 21-e: كيقرا seo_title / seo_h1 / seo_content / seo_faqs من القاعدة
// (عبر /api/categories/seo من الباكند) مع fallback كامل للسلوك القديم.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import CategoryClient from './CategoryClient';
import CategorySeoFooter from './CategorySeoFooter';
import { fetchCategorySeo } from '@/lib/categorySeo';
// 🆕 P0-SEO — أسماء الأجداد الحقيقية من شجرة D1 (نفس مصدر sitemap-categories.xml)
import { dbCategoriesTree } from '@/lib/db-reads';

// 🆕 P0-SEO (ISR-BUDGET 2026-12-05) — نفس عقد صفحة المنتوج (revalidate=86400)
// و sitemap-categories («الـ route ماعندوش داعي يخدم كل طلبية»):
// الـ shell كاملو server-cached — الـ SEO كيتجاب بكاش يومي أصلاً + شجرة
// الفئات إيقاعها يومي (CJ sync) — والـ feed ديال المنتوجات خدام client-side
// حي (الزائر ما كيشوف والو). بلا هادشي: كل pageview فئة = قراءة شجرة زايدة
// من D1 — نفس الدرس ديال idx-boost/mosaic-h (162M صف/24h): كل قراءة متكررة
// غير الضرورية = بار. الحفظ الإداري كيتفرّغ عبر /api/revalidate
// (tag: categories-tree) + revalidation يومي أوتوماتيكي.
// ⚡ cpu-diet v2 (2026-12-08) — 86400 → 1800: تحقق حي كتلاقى الصفحة كيصيفط
//   "private, no-cache, no-store" (Next 16 كيحسب catch-all بلا
//   generateStaticParams dynamic) → كل كليك = SSR كامل، والـ zone rule
//   ديال override_origin ما كتقدرش تعمر (no-store كيتحترم). الحل من
//   الجذره: revalidate=1800 (تعديل أدمن ≤30د) + generateStaticParams تحت
//   (الحضور ديالها هو اللي كيقلب الـ headers لـ s-maxage=1800 — حتى بلا
//   build-time prerender، نفس ما كيبان حي فصفحة المنتوج).
export const revalidate = 1800;

// ⚡ cpu-diet v2 (2026-12-08) — نفس نمط صفحة المنتوج (generateStaticParams):
// بلاها Next 16 كيعامل catch-all الديناميكي no-store حتى مع revalidate.
// pre-generate أول 300 مسار من شجرة D1 وقت البيلد — الباقي on-demand —
// وفشل D1 وقت البيلد = [] = كامل on-demand (fail-open، الـ headers
// كيبانو حيت الدالة حاضرة).
export async function generateStaticParams(): Promise<{ slug: string[] }[]> {
  const paths: string[] = [];
  const walk = (nodes: CatNode[] | undefined, prefix = ''): void => {
    for (const node of nodes || []) {
      const slug = typeof node?.slug === 'string' ? node.slug : '';
      if (!slug) continue;
      const path = prefix ? `${prefix}/${slug}` : slug;
      paths.push(path);
      walk(node.children as CatNode[] | undefined, path);
    }
  };
  try {
    const tree = await dbCategoriesTree();
    if (Array.isArray(tree) && tree.length > 0) walk(tree as CatNode[]);
  } catch {
    // fail-open — [] = كامل on-demand (نفس سلوك اليوم، غير headers مزيانين)
  }
  return paths.slice(0, 300).map((p) => ({ slug: p.split('/') }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }): Promise<Metadata> {
  const { slug } = await params;
  const slugPath = slug.join('/');
  const name = (slug[slug.length - 1] || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  // 🎯 العنوان الحقيقي من القاعدة (681 قسم مُحقنين) — إلا فشل: السلوك القديم
  const seo = await fetchCategorySeo(slugPath);
  const title = seo?.seo_title || `${name} — Laclarc`;
  const description =
    seo?.seo_meta_description ||
    `Shop curated ${name} products at Laclarc with free worldwide insured shipping.`;
  return {
    // ✨ absolute = كيتجاوز template '%s | Laclarc' — بلا علامة مزدوجة
    title: { absolute: title },
    description,
    alternates: { canonical: `/category/${slugPath}` },
    openGraph: { title, description, type: 'website' },
  };
}

// ═══ 🆕 P0-SEO (2026-12-05) — JSON-LD للفئات: CollectionPage + BreadcrumbList ═══
// الفجوة المثبتة حي: صفحات الفئات كانت بلا structured data تاع الملاحة
// (FAQPage راه كيتصاوب فـ CategorySeoFooter — ما كنلمسوهش هنا بلا تكرار).
// الأسماء: الحقيقة أولاً — شجرة D1 (dbCategoriesTree — نفس SQL ديال الـ sitemap)
// كتعطي أسماء العقد الحقيقية؛ فشل ولا مسار ما لقيناش → أسماء مشتقة من slug
// (نفس المنطق المرئي ديال CategoryClient) — الصفحة عمرها ما تطيح (fail-open).

interface CatNode {
  name?: unknown;
  slug?: unknown;
  children?: unknown;
}

// DFS على الشجرة بالمسار الكامل (l1/l2/l3) — slug ديال الورقة وحدو ما كافيش:
// فروع متباينة ممكن يتقاسمو نفس slug (الـ URL الكامل هو الفارق)
function findCategoryChain(
  nodes: CatNode[] | undefined,
  targetPath: string,
  prefix = '',
  names: string[] = [],
): string[] | null {
  for (const node of nodes || []) {
    const slug = typeof node?.slug === 'string' ? node.slug : '';
    if (!slug) continue;
    const path = prefix ? `${prefix}/${slug}` : slug;
    const nextNames = [...names, String(node.name || slug)];
    if (path === targetPath) return nextNames;
    const deep = findCategoryChain(node.children as CatNode[] | undefined, targetPath, path, nextNames);
    if (deep) return deep;
  }
  return null;
}

// الأسماء المشتقة من slug — نفس التعبير المرئي حرفياً (CategoryClient.categoryName
// + generateMetadata فوق) — مصدر واحد للمنطق فالأحوال الثلاثة
const slugName = (s: string) => (s || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// ✨ الـ SEO كيتجاب مرة واحدة (React cache + Data Cache) وكيتمرر للعرض
export default async function CategoryPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const slugPath = slug.join('/');
  const seo = await fetchCategorySeo(slugPath);

  // 🩹 audit 2026-12-08 (soft-404 farm): فئة غير موجودة فعلاً = 404 حقيقي (بلا HTML خاوي
  //   كيتفهرس). الحسم من شجرة D1 — الشجرة فاشلة/خاوية (D1 down / fresh DB) = fail-open
  //   زيادة على السلوك القديم (200) باش ما نتغاشروش صفحات صحيحة وقت outage.
  const catTree = await dbCategoriesTree();
  if (Array.isArray(catTree) && catTree.length > 0) {
    const chain = findCategoryChain(catTree as CatNode[], slugPath);
    if (!chain) notFound();
  }

  // ═══ P0-SEO — بناء الـ JSON-LD (نفس النمط ديال صفحة المنتوج: @graph + escape) ═══
  // ✨ FIX-SITEURL — env-driven + بلا trailing slash (نفس نمط layout.tsx / site-jsonld.tsx)
  const SITE_URL = (process.env.NEXT_PUBLIC_FRONTEND_URL || 'https://laclarc.com').replace(/\/+$/, '');
  // الاسم المعروض — نفس أولوية الـ H1 المرئي (CategoryClient): seo_h1 من القاعدة → slug
  const leafName = (seo?.seo_h1 || '').trim() || slugName(slug[slug.length - 1]);

  // أسماء الأجداد: الشجرة أولاً (أسماء حقيقية) — fallback: مشتقة من كل جزء ديال المسار
  let ancestorNames: string[] | null = null;
  try {
    const tree = await dbCategoriesTree();
    if (tree) {
      const chain = findCategoryChain(tree as CatNode[], slugPath);
      if (chain && chain.length > 0) ancestorNames = chain.slice(0, -1); // الورقة عندنا من seo/H1
    }
  } catch {
    // fail-open — أسماء مشتقة من slug (نفس سلوك الصفحة المرئي)
  }

  const crumbs: { '@type': 'ListItem'; position: number; name: string; item?: string }[] = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
  ];
  const ancestors: string[] =
    ancestorNames ??
    (slug.length > 1 ? slug.slice(0, -1).map(slugName) : []);
  ancestors.forEach((name, i) => {
    crumbs.push({
      '@type': 'ListItem',
      position: crumbs.length + 1,
      name,
      item: `${SITE_URL}/category/${slug.slice(0, i + 1).join('/')}`,
    });
  });
  // الصفحة الحالية — بلا item (نفس النمط ديال صفحة المنتوج — Google pattern)
  crumbs.push({ '@type': 'ListItem', position: crumbs.length + 1, name: leafName });

  const collectionLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: leafName,
        url: `${SITE_URL}/category/${slugPath}`,
        // نفس وصف الـ meta حرفياً (اتساق HTML ↔ JSON-LD) — قيمة حقيقية بلا اختلاق
        description:
          seo?.seo_meta_description ||
          `Shop curated ${slugName(slug[slug.length - 1])} products at Laclarc with free worldwide insured shipping.`,
      },
      { '@type': 'BreadcrumbList', itemListElement: crumbs },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        // 🛡️ FIX-ESCAPE — نفس الحرس ديال صفحة المنتوج: < → \u003c — إغلاق </script>
        // مستحيل من جوّا الـ JSON (seo_h1/seo_meta_description كيجيو من القاعدة)
        dangerouslySetInnerHTML={{ __html: JSON.stringify(collectionLd).replace(/</g, '\\u003c') }}
      />
      <CategoryClient h1Text={seo?.seo_h1 || null} />
      {seo && <CategorySeoFooter content={seo.seo_content || null} faqs={seo.seo_faqs ?? null} />}
    </>
  );
}
