// GET /api/payment/crypto/countries — قائمة الدول للفورم الكريبتو (crypto-v2)
// الهدف: الزبون كيختار البلد قبل الفاتورة → customerCountry كيتخزن فـ
// shipping_address → CJ كيتوصل بمعلومات شحن كاملة (بلا 'ZZ' ولا تخمين).
// المصدر: سجل CJ Appendix B (lib/cf-cj) — نفس المرجع CJ-verified ديال
// Stripe checkout (PB_ALL_WORLD_COUNTRIES معفلتر بالسجل). ثابت فالكود →
// دائماً 200، بلا DB وبلا شبكة، قابل للتخزين 24h.
import { NextResponse } from 'next/server';
import { geoNormalize, geoIsSupported, geoCountryName } from '@/lib/cf-cj';
import { PB_ALL_WORLD_COUNTRIES } from '@/lib/pb/pb-secure-checkout';

export const dynamic = 'force-dynamic';

// أراضي بلا سكان — ما كاين لا زبون لا شحن
const EXCLUDE = new Set(['AQ', 'BV', 'GS', 'HM', 'TF', 'UM']);

// أسماء عرض نظيفة (سجل CJ كيقطع الاسم على 50 حرف — GB جاي مقطوع "Irela")
const NAME_FIX: Record<string, string> = {
  GB: 'United Kingdom',
  US: 'United States',
  YK: 'Kosovo',
};

export async function GET() {
  const seen = new Set<string>();
  const countries: Array<{ code: string; name: string }> = [];
  for (const raw of PB_ALL_WORLD_COUNTRIES) {
    const code = geoNormalize(raw);
    if (!code || seen.has(code) || EXCLUDE.has(code) || !geoIsSupported(code)) continue;
    seen.add(code);
    const rawName = geoCountryName(code);
    const name =
      NAME_FIX[code] ||
      rawName.replace(/\s*\(the\)\s*$/i, '').replace(/\*$/, '').trim() ||
      rawName;
    countries.push({ code, name });
  }
  countries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return NextResponse.json(
    { countries },
    { headers: { 'Cache-Control': 'public, max-age=86400, s-maxage=86400' } },
  );
}
