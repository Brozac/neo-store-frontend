// lib/db-reads.ts — phase-3 D1-native (2026-12-01) — واجهة قراءات الكاتالوگ
// ═══════════════════════════════════════════════════════════════════════
// سابقاً (F106): كل دالة هنا كتجرّب D1 → Hyperdrive/PG (db-ro) → undefined.
// المسار PG انحذف نهائياً (تنظيف phase-3):
//   · HYPERDRIVE تحيّد من wrangler.jsonc (2026-11-29) — undefined دائماً
//   · DIRECT_DATABASE_URL مسح من secrets الـ Worker (2b63aee)
//   · إذن getRoSql() كانت كترجع null دائماً → كل فروع Postgres هنا كانوا
//     dead code (~650 سطر + نسخ مكررة لأدوات catalog-shared) — الإنتاج
//     كيخدم على d1-catalog من 28 نونبر (إثبات حي بالبايتات).
//
// التنظيف: lib/db-ro.ts + lib/variants-slim.ts محذوفين · كل دالة هنا =
// وكالة مباشرة على d1-catalog بنفس الاسم/التوقيع/العقد — كل المستوردين
// (routes · sitemaps · PDP · visibilityServer · categorySeo) ما تبدل
// عنهم حتى حاجة.
//
// العقد (tri-state) — كما كان:
//   undefined = D1 غير متوفرة/فشل → المنادي كيرجع للمسار البديل (500/fallback)
//   null      = جواب نهائي: غير موجود (404 صادقة)
//   value     = نفس شكل JSON ديال API الباك القديم (server.js)
// ═══════════════════════════════════════════════════════════════════════
import 'server-only';

export {
  d1Product as dbProduct,
  d1Related as dbRelated,
  d1ProductsLimit as dbProductsLimit,
  d1Settings as dbSettings,
  d1CategorySeo as dbCategorySeo,
  d1ProductsMinimal as dbProductsMinimal,
  d1CatalogPage as dbCatalogPage,
  d1CatalogCount as dbCatalogCount,
  d1CatalogSearch as dbCatalogSearch,
  d1CatalogFull as dbCatalogFull,
  d1Deals as dbDeals,
  d1Reels as dbReels,
  d1ProductsByIds as dbProductsByIds,
  d1CategoriesTree as dbCategoriesTree,
  d1Search as dbSearch,
} from './d1-catalog';
