import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { VISIBILITY_TAG } from '@/lib/visibilityServer';

// ═══ v28 [total-vanish] — تفريغ كاش الظهور بعد الحفظ الإداري ═══════════
// صفحة الأدمن (visibility) كتستدعي هاد المسار مباشرة بعد ما ينجح
// PUT /admin/settings/hidden_routes|hidden_sections عند الباك.
//
// علاش: كونفيگ الظهور ولّى كيتقرا في السيرفر (layout + sitemaps + hub)
// بكاش مُوَسْم `visibility`. بلا تفريغ، الصفحات الثابتة (هوم، السياسات…)
// كانت غادي تبقى كتخدم بالـ HTML القديم حتى يطيح الـ revalidate اليومي.
// هاد المسار كيفرّغ الوسم → أول طلبية جاية كتعاود التوليد بالكونفيگ الجديد
// = الانتشار فوري (ثواني) بعد Save.
//
// الأمان: نفس حرس site-config PUT — الجلسة كيتحقق منها عند الباك الحي
// (كوكي admin_token). /api مستثناة من الـ middleware (ما كتتصيدش).
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  // 1) الجلسة الإدارية — admin_token_next تحقق محلي (🩹 audit 2026-12-08:
  //   backendFetch بكوكي admin_token الميت كان كيرجع 401 صامت → التفريغ عمرو ما خدم)
  const denied = await adminGuard(req);
  if (denied) return denied;

  // 2) تفريغ وسم الظهور — الصفحات المتأثرة كتعاود التوليد عند أول طلب
  // (Next 16: revalidateTag(tag, profile) — 'max' = نفس نمط /api/revalidate)
  revalidateTag(VISIBILITY_TAG, 'max');

  return NextResponse.json({ ok: true, tag: VISIBILITY_TAG });
}
