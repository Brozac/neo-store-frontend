// geo-rules — قواعد العنوان ديال الشحن (CJ-aligned) — مشتركة بين الفورم والباك اند
//
// المرجع: CJ createOrderV2 (developers.cjdropshipping.cn — shopping.html):
//   shippingCustomerName / shippingProvince / shippingCity / shippingAddress =
//   required فالـ API. shippingZip = "optional" فالدوكيومونتيشن، ولكن آخر ميل
//   (USPS / Royal Mail / Deutsche Post...) ما كيطبعش ليبل بلا كود بريدي فالدول
//   ديال الكود البريدي → CJ كيحبس الطلب فالمانوال. الفورم هو المنبع — الزبون
//   كيدخل المعلومة مرة وحدة، صحيحة، وفوق هذا الرحتة: زرو تدخل يدوي.
//
// الجارد المزدوج: الفورم (PaymentModal) كيمنع قبل النداء، والـ API
//   (api/payment/crypto) كيمنع النداء المباشر / الكاش القديم. القاعدة وحدة.
//
// ملاحظة توافق: العملاء القدام (v1 بلا customerCountry) ما كيتسروش بالقواعد
//   اللي عليها شرط countryIso — Address Guard كيكفلهم كيف القديم.

// الدول اللي الكود البريدي (ZIP) إجباري فيها — نظام بريدي عالمي والليبل الوطني كيتطلبو
export const ZIP_REQUIRED_CODES = new Set([
  // الأمريكتان (+ الأقاليم الأمريكية اللي كتستعمل ZIP ديال الولايات)
  'US', 'CA', 'MX', 'BR', 'AR', 'CL', 'UY', 'PR', 'GU', 'BM', 'GL', 'FO',
  // أوروبا
  'GB', 'IE', 'FR', 'DE', 'AT', 'CH', 'NL', 'BE', 'LU', 'IT', 'ES', 'PT',
  'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'GR', 'HR', 'SI', 'EE', 'LV', 'LT',
  'DK', 'SE', 'NO', 'FI', 'IS', 'MT', 'CY', 'AL', 'BA', 'MK', 'ME', 'RS',
  'MD', 'UA', 'BY', 'RU', 'TR', 'YK', 'LI', 'SM', 'MC', 'AD', 'AX', 'GG', 'JE', 'IM',
  // آسيا والشرق الأوسط
  'JP', 'KR', 'CN', 'TW', 'IN', 'SG', 'MY', 'TH', 'ID', 'PH', 'VN', 'IL',
  'SA', 'PK', 'LK', 'BD', 'MV', 'KZ', 'UZ', 'AZ', 'AM', 'GE', 'KG',
  // أوقيانوسيا
  'AU', 'NZ', 'PF', 'NC', 'WF',
  // أفريقيا (أكواد بريدية وطنية مفعّلة)
  'ZA', 'EG', 'MA', 'DZ', 'TN', 'NG', 'KE', 'ZM', 'MU',
]);

// الدول ديال الولايات — CJ كيطلب shippingProvince والليبل الوطني كيطلب الولاية/المقاطعة
// (الدول الأخرى: الاختياري — الباكند كيدير fallback state||city نحو CJ)
export const STATE_REQUIRED_CODES = new Set(['US', 'CA', 'AU', 'MX', 'BR', 'IN', 'JP']);

// فورمات الكود البريدي المقبول (دولي: حروف/أرقام/فراغ/شرطة — UK "SW1A 1AA" · CA "K1A 0B1")
export const ZIP_PATTERN = /^[A-Za-z0-9][A-Za-z0-9\s-]{1,15}$/;

export function isZipRequired(countryIso2: string): boolean {
  return ZIP_REQUIRED_CODES.has(countryIso2.trim().toUpperCase());
}

export function isStateRequired(countryIso2: string): boolean {
  return STATE_REQUIRED_CODES.has(countryIso2.trim().toUpperCase());
}
