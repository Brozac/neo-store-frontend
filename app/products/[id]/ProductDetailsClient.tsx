'use client';

import { useEffect, useState, useRef, useMemo } from 'react';
import type { SyntheticEvent } from 'react';

// F#105 — fallback ديال الصورة الحقيقية فقط: error-bag كيبان غير ملي فشل التحميل (onError)
// — عمرو ما كان placeholder فالتحميل (F#105 حيدو من Skeleton/Hero)
const imgFallback = (e: SyntheticEvent<HTMLImageElement>) => {
  const el = e.currentTarget;
  if (el.dataset.fbk === '1') return; // حماية من loop إلا error-bag نفسها فشلت
  el.dataset.fbk = '1';
  el.src = '/error-bag.png';
};
import { flushSync } from 'react-dom'; // F#72 · MWG scoped-component-transitions — مزامنة DOM داخل update callback
import { metaTrack } from '../../../lib/metaTrack'; // 🆕 [pixel-restore] ViewContent/AddToCart — نفس ids الكاتالوغ
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';                                    // 🆕 Phase 3
import { useCart } from '../../context/CartContext';
import CountdownTimer from '../../components/CountdownTimer';
import BuyButton from '../../components/BuyButton';
// ✨ F#36-notilt (مطبق مع F#38 2026-11-08): TiltCard ما بقا لومر — مرجع واحد كان فقسم YMAL وحيد
import DeliveryEstimator from '../../components/DeliveryEstimator';
import { IMG } from '../../../lib/imageOptimizer';
import { getColorHex } from '@/lib/colorHex'; // 🎨 F#101 — أسماء CJ → hex حقيقي
import { GlobeShippingIcon, ReturnsIcon, LockIcon } from '@/components/icons/LaclarcIcons';
import GlassIcon from '@/components/ui/GlassIcon';
import './pd.css'; // 📱 Task 17 — SERENE product mockup (mobile) — كلاسات pd-* معزولة بالكامل

// ════════════════════════════════════════════════════════════════
// ProductDetailsClient v1.1 — مراجعة عميقة سطر بسطر (Task 9)
//
// 🩹 P0 مالي: tiers الخصم (15%/25%) كانوا client-only — prepareSecureItems كيجيب
//    الأسعار من DB (client price مهمل كلياً — Bank-Grade) → السلة كتعرض خصم
//    والـ checkout كيحسب كامل = mismatch مالي. نفس فئة M#15 (applyWheelDiscount
//    المحذوف — "تسرب مالي ميت"). دابا: الكمية فقط · السعر دايماً DB.
//    الخصم الحقيقي = توسعة سيرفر-side (Backlog: qty-tier pricing فـ prepareSecureItems).
// 🩹 P0 Trust×Google: aggregateRating المزيف (4.9/38) من page.tsx محذوف — Google spam policy.
// 🛡️ P1: reviews بلا Array.isArray guard كان يكسر الصفحة البيضاء على error shape
// 🛡️ P2: regex-escape للحجم · parse-safe للمفضلة + cap 100 · noopener · أبواب صامتة
// 🧹: spans خاويين حيدو (نفس نمط HeroSection — إيموجيات طايحة)
// ⚠️ M#45 موثق (ما تبدلش — قرار المالك): "insured delivery" · "30-Day Guarantee"
// ════════════════════════════════════════════════════════════════
//
// 🆕 v1.2 [variant-truth] Kit 29j — محرّك الفاريانت الحقيقي (من قراءة معمّقة لتوثيق CJ Product API)
//
// 🔴 P0 مالي مصلّح: الماتشر القديم كان كيقارن hex اللون بـ variantKey بـ includes → فاشل دائماً
//    ("Black-XS") — والألوان مخزّنة hex ("#000000") → مطابقة مستحيلة → exact-match كيفشل
//    دايماً → كيرجع لـ size-only match → الزبون يختار "Army Green+XXXL" والسيرفر يطلب
//    أول "XXXL" فاللائحة (Yellow-XXXL!) — vid خاطئ = بضاعة خاطئة = ريفونات.
//    مثبت على الداتا الحية: 96917 فيه 8 عائلات لون و colors[] فيها 6 برك.
// 🆕 الحل: مجموعات اللون كتشتق من variantKey نفسو (strip الحجم) — كل مجموعة عندها:
//    صورة variantImage الحقيقية (526/526 معمّرين فالداتا الحية) + مقاساتها الفعلية
//    (2XL/3XL الناقصة من DB sizes[] كيبانو دابا).
// 🛡️ بلا تجاوز للون: الفاريانت كيتلقا داخل المجموعة فقط — size-match عابر للألوان ممنوع.
// 🖼️ اختيار اللون كيقاد للصورة الحقيقية تاع ذاك اللون فالمعرض (Temu/Shein pattern).
// ⚠️ درس اللايف (96814): variantSellPrice = كلفة CJ (wholesale) ماشي سعر البيع —
//    DB فيها retail (20.99) والـ variants فيهم كلفة (4.90/6.59). عرض الكلفة للزبون
//    = تسريب هامش → العرض كيبقى safePrice (DB) والـ checkout Bank-Grade كيما كان.
//    (variantSellPrice كيتخزن فالمحرك للـ admin/backlog — ما كيتعرضش للزبون أبداً)
//
// 🆕 v1.3 [variant-pricing F106 — 2026-12-20] سعر التجزئة لكل فاريانت ═══
//
// 🔴 التناقض المبلّغ عليه من المالك (5869/5873/5880): استيراد CJ كيطحّ كل الفاريانتات
//    فـ colors[] (كيظهروا swatches ألوان) — والموقع عندو سعر واحد للمنتج كامل:
//    باتري "1PC battery" (كلفة $5.36) كيتبيع بسعر درون كاملة ($134.99). زايد على هادشي:
//    checkout كان كيطبق floor المعادلة على الفاريانت الغالي — الـ PDP كيقول $54.99
//    والـ Stripe كيخصم $63.99 (White keyboard: كلوف 36.08 × 1.8 = 63.99).
// 🆕 الحل: retailPrice صريح داخل variants JSON (كتكتب من الأدمن لكل فاريانت):
//    · displayPrice = retailPrice تاع الفاريانت المختار (fallback: سعر DB) —
//      نفس الرقم فالـ PDP والسلة والـ checkout (d1PrepareSecureItems كيحترم retailPrice
//      على vid مطابق — مصدر الحقيقة واحد، Tenet #1 بقي من D1 حصراً).
//    · صفحة كتفتح على الفاريانت المرتكز (سعره == سعر DB) — نفس سعر الكارت/الإعلانات.
//    · بلا retailPrice → السلوك القديم حرفياً (صفر تغيير على باقي الكاطالوگ).

// 🩹 TRUST — LivePurchaseNotification محذوف نهائياً (social-problem وهمي: أسماء/مدن عشوائية)
// 🆕 Phase 3 — مكونات ما تشافش في أول paint — تُحمّل عند الحاجة فقط
const FrequentlyBoughtTogether = dynamic(
  () => import('../../components/FrequentlyBoughtTogether'),
  {
    ssr: false,
    loading: () => <div className="h-48 animate-pulse bg-gray-50 rounded-2xl my-8" />, // skeleton — لا layout jump
  }
);
const ReviewForm = dynamic(() => import('../../components/ReviewForm'), {
  ssr: false,
  loading: () => <div className="h-32 animate-pulse bg-gray-50 rounded-2xl" />,
});

interface Product {
  id: string | number;
  title: string;
  price: number | string;
  original_price?: number | string;
  category?: string;
  image?: string;
  image_url?: string;
  description?: string;
  images?: string[];
  colors?: string[];
  sizes?: string[];
  variants?: any[];
  rating?: number;
  sales_count?: number;
  is_sourced?: boolean;      // 🩹 — flash-deal timer gating (honest edition)
  composition?: string;
  material?: string;
  chest_pad?: string;
  wires?: string;
  pattern?: string;
  support?: string;
  instruction?: string;
  origin?: string;
  store_name?: string;
  store_followers?: number;
  store_sales?: string;
  video_url?: string;
}

interface Review {
  id: number | string; // [cj-reviews v2] صفوف CJ بمعرفات نصية cj-…
  author: string;
  rating: number;
  content: string;
  country: string;
  created_at: string;
  images?: string[];
}

// ═══ ⭐ F#103 [reviews-fix] — تنضيف العرض ديال التقييمات ═══
// بلاغ المالك (سكرينشوت): "Russian Federation (the)" — الـ article ديال ISO كيبان كأنه خطأ.
// خريطة أسماء ISO الطويلة → عرض نظيف (ماشي اختراع — نفس الدولة بسمية مقروءة)
const COUNTRY_DISPLAY: Record<string, string> = {
  'russian federation': 'Russia',
  'russian federation (the)': 'Russia',
  'korea (the republic of)': 'South Korea',
  'republic of korea': 'South Korea',
  'korea, republic of': 'South Korea',
  'united states of america (the)': 'USA',
  'united states of america': 'USA',
  'united states (the)': 'USA',
  'united kingdom (the)': 'UK',
  'united kingdom': 'UK',
  'czech republic (the)': 'Czechia',
  'czechia': 'Czechia',
  'viet nam': 'Vietnam',
  'netherlands (the)': 'Netherlands',
  'philippines (the)': 'Philippines',
  'bahamas (the)': 'Bahamas',
  'gambia (the)': 'Gambia',
  'sudan (the)': 'Sudan',
  'central african republic (the)': 'Central African Rep.',
  'dominican republic (the)': 'Dominican Republic',
  'united arab emirates (the)': 'UAE',
};

/** اسم الدولة للعرض — كينضّف articles ديال ISO: "Russian Federation (the)" → "Russia" */
const cleanCountry = (c?: string | null): string => {
  if (!c) return '';
  const s = String(c).trim();
  if (!s) return '';
  const fixed = COUNTRY_DISPLAY[s.toLowerCase()];
  if (fixed) return fixed;
  // fallback عام: حيّد " (the)" فالآخر و"the " فالبداية
  return s.replace(/\s*\(the\)\s*$/i, '').replace(/^the\s+/i, '').trim();
};

/**
 * 🩹 F#103: CJ كيرجع التقييمات مكرّرين (نفس النص حرفياً + نفس التاريخ + نفس الدولة،
 * authors مختلفين masked) — الزبون كيشوف تقييم واحد مرتين = شك في المصداقية.
 * المفتاح: النص المُطبّع + النجوم + الدولة + اليوم (بلا author — نفس النص حرفياً = مكرر).
 */
const dedupeReviews = (list: Review[]): { list: Review[]; removed: number } => {
  if (!Array.isArray(list) || list.length < 2) return { list: Array.isArray(list) ? list : [], removed: 0 };
  const seen = new Set<string>();
  const out: Review[] = [];
  for (const r of list) {
    const key = [
      String(r?.content || '').toLowerCase().replace(/\s+/g, ' ').trim(),
      Math.round(Number(r?.rating) || 0),
      String(r?.country || '').toLowerCase().trim(),
      String(r?.created_at || '').slice(0, 10),
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return { list: out, removed: list.length - out.length };
};

/**
 * 🩹 F#103b [display-stability] — بيانات CJ الخاوية (rating ناقص، 0، سالب، >5) ما خاصهاش تهزّ العرض:
 * repeat(NaN)→فراغ · repeat(سالب)→RangeError كيطيح شبكة المراجعات كاملة (صفحة بيضاء).
 * حصر 1..5 — نفس العقد فالكارتين (موبايل + سطحية).
 */
const clampStars = (n: unknown): number => Math.max(1, Math.min(5, Math.round(Number(n) || 0)));

/** متوسط آمن — قيم تالفة (null/string/undefined) ما كتولّدش NaN مكشوف ("NaN" فالواجهة) */
const safeAvg = (list: Review[]): number => {
  if (!Array.isArray(list) || list.length === 0) return 0;
  let sum = 0;
  for (const r of list) sum += Number(r?.rating) || 0;
  return sum / list.length;
};

/** تاريخ مقروء — "Invalid Date" عمرو ما كيبان فالواجهة (فراغ بدل نص مكسور) */
const fmtDate = (v?: string): string => {
  const d = new Date(v || '');
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString();
};

const TABS = [
  { key: 'details', label: 'Details' },
  { key: 'materials', label: 'Materials' },
  { key: 'size', label: 'Size & Fit' },
  { key: 'shipping', label: 'Shipping & Returns' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

// ⭐ [cj-reviews v2] — «Load more» كيزيد بـ 6 كل ضغطة (نفس حجم الشبكة، نفس بداية v1)
const REVIEWS_PAGE = 6;

// 🛡️ [variant-truth] escape regex — مقاسات فيها رموز خاص ("S/M", "4 (Kids)") ما يرميوش
const escRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ═══ 🧩 F#99 — التفاصيل المنظمة (Details parsed) ═══
// وصف CJ الخام (البنية الحقيقية فالـ HTML: «Overview:» / «Product information:» / «Packing list:» /
// «Product Image:» + مخلفات <img> مكررة مع المعرض) كيتحول لـ blocks منظمة:
// Specifications (صفوف key/value) · لائحات · فقرات — بدل wall-of-text واحد.
// مبني ومثبت على 6 أوصاف حية (97772/97771/97770/97769/97768/97650): headers بـ ":" و "："،
// صفوف specs، لائحات مرقمة، Packing list غير مرقمة، Note متعدد الأسطر، أوصاف بلا بنية، وأوصاف خاوية.
type DetailRow = { k: string; v: string };
type DetailBlock =
  | { kind: 'specs'; title: string; rows: DetailRow[] }
  | { kind: 'list'; title: string; items: string[] }
  | { kind: 'para'; title: string; text: string };

const DETAIL_ENT: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'", apos: "'", eacute: 'é', egrave: 'è', agrave: 'à', deg: '°', hellip: '…' };

// أسطر نظيفة من HTML: <br> = السطر الحقيقي (بنية CJ) · الصور محذوفة · خلايا الجداول → "a | b"
const htmlToLines = (html?: string): string[] => {
  if (!html) return [];
  return html
    .replace(/<img[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|ul|ol|table)>/gi, '\n')
    .replace(/<\/td>/gi, ' | ')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;([a-zA-Z]+|#\d+);/g, (_m, e: string) => DETAIL_ENT[e] ?? ' ')
    .replace(/&(nbsp|amp|quot|lt|gt|#39|apos);/gi, (_m, e: string) => DETAIL_ENT[e.toLowerCase()] ?? ' ')
    .replace(/&([a-zA-Z]+|#\d+);/g, ' ')
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
};

// عناوين معروفة → labels canon — CJ كيبدل الشكل («Product information:» / «Product Information :» / «Packing List:»)
const DETAIL_SECTION_MAP: [RegExp, string][] = [
  [/^overview$/i, 'Overview'],
  [/^(product\s*(information|info|details?)|specifications?|specs?|parameters?|attributes)$/i, 'Specifications'],
  [/^(packing\s*list|package\s*(included|includes|list)|what.?s\s+included)$/i, 'Package Includes'],
  [/^(features?|highlights?)$/i, 'Features'],
  [/^(notes?|warm\s*tips?|caution|notice)$/i, 'Notes'],
];
const canonDetailSection = (t: string): string => {
  for (const [rx, canon] of DETAIL_SECTION_MAP) if (rx.test(t)) return canon;
  return t.replace(/[:：]\s*$/, '').trim();
};

const DETAIL_HEADER_RX = /^(.{2,48}?)\s*[:：]\s*$/;   // سطر قصير كيسالي بكولون (عادي ":" ولا كامل "：")
const DETAIL_NUM_RX = /^\d{1,2}\s*[.)]\s*/;
const DETAIL_BUL_RX = /^[•·●▪★✦✧]\s*/;
// "Key: value" — مفتاح قصير (≤40 حرف، ≤4 كلمات، بلا أرقام/نهاية جملة) باش جُمل الـ prose فيها ":" ما يتفلتوش
const detailSpecSplit = (line: string): DetailRow | null => {
  const i = line.search(/[:：]/);
  if (i < 0) return null;
  const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
  if (k.length < 2 || k.length > 40 || !v || v.length > 240) return null;
  if (/\d/.test(k) || /[.!?]$/.test(k) || k.split(/\s+/).length > 4) return null;
  return { k, v };
};

const parseDetailBlocks = (html: string | undefined, fieldRows: DetailRow[] = []): DetailBlock[] => {
  const lines = htmlToLines(html);
  const blocks: DetailBlock[] = [];
  const cur = () => blocks[blocks.length - 1];
  const push = (b: DetailBlock) => { blocks.push(b); return b; };
  let skipImages = false;

  for (const line of lines) {
    if (skipImages) break;
    const hm = line.match(DETAIL_HEADER_RX);
    // «Product Image:» = معرض CJ مكرر مع المعرض الرئيسي — من هنا لتحت كله مخلفات
    if (hm && /^product\s*images?$/i.test(hm[1])) { skipImages = true; break; }

    if (hm) {
      const title = canonDetailSection(hm[1]);
      const kind: DetailBlock['kind'] = title === 'Package Includes' ? 'list'
        : (title === 'Overview' || title === 'Notes') ? 'para'
        : 'specs';
      const last = cur();
      if (last && last.title === title && last.kind === kind) continue; // قسم مكرر في نفس الوصف
      push(kind === 'list' ? { kind, title, items: [] } : kind === 'para' ? { kind, title, text: '' } : { kind, title, rows: [] });
      continue;
    }

    const num = line.match(DETAIL_NUM_RX);
    const bul = line.match(DETAIL_BUL_RX);
    const clean = num ? line.replace(DETAIL_NUM_RX, '') : bul ? line.replace(DETAIL_BUL_RX, '') : line;
    const b = cur();

    if (b && b.kind === 'list') { b.items.push(clean); continue; } // Packing list ما مرقموش بـ "." — أي سطر فقسم لائحة = عنصر

    if (num || bul) {
      // لائحة مرقمة وسط فقرة → لائحة مستقلة بنفس العنوان
      if (b && b.kind === 'para' && b.text) { push({ kind: 'list', title: b.title, items: [clean] }); b.title = ''; continue; }
      push({ kind: 'list', title: b ? b.title : '', items: [clean] });
      continue;
    }

    const row = detailSpecSplit(line);
    if (row && (!b || b.kind === 'specs' || (b.kind === 'para' && !b.text))) {
      if (b && b.kind === 'specs') {
        if (!b.rows.some(r => r.k.toLowerCase() === row.k.toLowerCase())) b.rows.push(row); // 🩹 CJ كيعاود المفاتيح (Style ×2 فـ 97772)
        continue;
      }
      push({ kind: 'specs', title: b ? b.title : '', rows: [row] });
      continue;
    }
    if (b && b.kind === 'para') { b.text = b.text ? `${b.text} ${line}` : line; continue; }
    if (b && b.kind === 'specs' && b.rows.length > 0) { b.rows[b.rows.length - 1].v += ` ${line}`; continue; } // value متعدد الأسطر (Note...)
    push({ kind: 'para', title: '', text: line });
  }

  // فقرات متتالية بلا عنوان → فقرة واحدة
  const merged: DetailBlock[] = [];
  for (const b of blocks) {
    const p = merged[merged.length - 1];
    if (p && p.kind === 'para' && b.kind === 'para' && p.title === b.title) { p.text = `${p.text} ${b.text}`.trim(); continue; }
    merged.push(b);
  }
  const out = merged.filter(b => b.kind === 'specs' ? b.rows.length > 0 : b.kind === 'list' ? b.items.length > 0 : b.text.length > 0);

  // specs ديال الـ DB (material/composition/pattern/origin) — موثوقة قبل المكتشفة، بلا تكرار
  const surviving = fieldRows.filter(fr => !out.some(b => b.kind === 'specs' && b.rows.some(r => r.k.toLowerCase() === fr.k.toLowerCase())));
  if (surviving.length > 0) {
    const specsBlock = out.find((b): b is Extract<DetailBlock, { kind: 'specs' }> => b.kind === 'specs' && /^Specifications$/.test(b.title));
    if (specsBlock) specsBlock.rows.unshift(...surviving);
    else out.unshift({ kind: 'specs', title: 'Specifications', rows: surviving });
  }
  return out;
};

// ═══ 📏 F#100 — Size & Fit حقيقي ═══
// جداول المقاسات الحقيقية تاع CJ ما راهمش جداول HTML — راهي صورة شارت جوة وصف المورد
// تحت عنوان «Size:» / «Size Information:» (مثبت على 97753/97766/97751/97754)، والملاحظات
// («Asian sizes are 1 to 2 sizes smaller...» / «allow 2-3cm differences») نص مكتوب فالوصف.
// الـ extractor كيلتقط غير اللي مكتوب فعلاً — بلا اختراع ولا جداول قياسية مصطنعة (M#45 محترم).
// مبني ومتحقق على 50 وصف حي: 4 charts كلهم تحت عناوين size صريحة · 4 notes · بلا false positives.
type SizeFitData = { chartImg: string; notes: string[] };

// ملاحظات القياس/المقاس — نصوص المورد الحقيقية فقط (ملاحظة الألوان «computers display colors» ما تدخلش)
const SIZE_NOTE_RX = /(asian\s*sizes?|size\s*chart|manual\s*measurement|\d\s*[-–~]\s*\d\s*cm|choose\s+the\s+larger|between\s+two\s+sizes|true\s+to\s+size|runs?\s+(?:small|large)|1\s*to\s*2\s*sizes|smaller\s+than\s+european)/i;
// توكنات مقاس حقيقية (chips) — الأبعاد بوحدات (35cm / 15.2x17.8cm) ما هيش chips — بقات فجدول Specifications
const SIZE_TOKEN_RX = /^(?:xxx?l|xx?[sml]|[sml]\d?|one[- ]?size|free[- ]?size|custom|\d{1,3}|\d{1,2}\s*years?|\d{1,2}\s*\(kids\))$/i;

const extractSizeFit = (html?: string): SizeFitData => {
  const out: SizeFitData = { chartImg: '', notes: [] };
  if (!html) return out;
  // نفس استراتيجية htmlToLines تاع F#99 — ولكن <img> كيبقى token باش نلقطو شارت المقاس
  const toks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|ul|ol|table)>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .split(/(<img[^>]*>)/i);
  let inSize = false;
  let stop = false;
  for (const t of toks) {
    if (stop) break;
    if (/^<img/i.test(t)) {
      if (inSize && !out.chartImg) {
        const src = t.match(/src=["']([^"']+)["']/i)?.[1];
        if (src && !/\.svg(\?|$)/i.test(src)) out.chartImg = src.trim();
      }
      continue;
    }
    for (const line of t.replace(/<[^>]*>/g, ' ').split('\n')) {
      const l = line.replace(/\s+/g, ' ').trim();
      if (!l) continue;
      const hm = l.match(DETAIL_HEADER_RX);
      if (hm) {
        // «Product Image:» = منطقة المخلفات (معرض CJ مكرر) — مثل F#99 كنحبسو هنا
        if (/^product\s*images?$/i.test(hm[1])) { stop = true; break; }
        inSize = /^(sizes?|size\s*(information|chart|guide|details?)|measurements?|fit)\b/i.test(hm[1]);
        continue;
      }
      const clean = l.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
      if (SIZE_NOTE_RX.test(clean) && clean.length <= 400 && !out.notes.some(n => n.toLowerCase() === clean.toLowerCase())) {
        out.notes.push(clean);
      }
    }
  }
  return out;
};

// ═══ 🎨 F#101 — سكة الألوان (ColorRail) ═══
// بلاغ المالك (48433 غطاء صوفا): 82+ swatch فشبكة wrap كيحشرو الصفحة ويطولوها.
// الحل: سكة أفقية وحدة بـ scroll-snap + شيفرونات جانبيين + تلاشي الحواف (كاشفين غير ملي كاين
// زيادة) + توسيط اللون المختار آلياً (scrollTo يدوي — scrollIntoView كيهز الصفحة عمودياً) +
// «See all N colors» كيفتح الشبكة الكاملة فالمنتجات المتعددة (>12). الحالات الصغيرة كيما كان.
// 🎨 F#101 [color-swatches]: SWATCH_HEX القديم كان كيرجع #888888 لأي اسم → سواتش رمادي موحد.
// دابا getColorHex (من lib/colorHex): hex صالح كيدوز كما هو، الاسم كيتطابق مع خريطة CJ
// معايرة (أطول كلمة أولاً)، fallback موثق للمجهول. SWATCH_HEX بقى كـ alias للنداءات الحية.
const SWATCH_HEX = (c?: string | null) => getColorHex(c);

const ColorRail = ({ groups, selected, onSelect, variant }: {
  groups: { name: string; image: string; hex: string | null }[];
  selected?: string;
  onSelect: (name: string) => void;
  variant: 'mobile' | 'desktop';
}) => {
  const railRef = useRef<HTMLDivElement>(null);
  const [canL, setCanL] = useState(false);
  const [canR, setCanR] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const many = groups.length > 12;

  // قياس overflow — يتحكم فالشيفرونات والتلاشي (الشبكة الموسعة ديما بلا chevrons)
  useEffect(() => {
    const el = railRef.current;
    if (!el || expanded) { setCanL(false); setCanR(false); return; }
    const m = () => {
      setCanL(el.scrollLeft > 2);
      setCanR(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    };
    m();
    el.addEventListener('scroll', m, { passive: true });
    window.addEventListener('resize', m);
    return () => { el.removeEventListener('scroll', m); window.removeEventListener('resize', m); };
  }, [groups.length, expanded]);

  // توسيط المختار آلياً — scrollTo حسابي (بلا scrollIntoView باش ما يهزّش الصفحة)
  const activeIdx = groups.findIndex(g => g.name === selected);
  useEffect(() => {
    if (expanded || activeIdx < 0) return;
    const el = railRef.current;
    const chipEl = el?.querySelector<HTMLElement>(`[data-cidx="${activeIdx}"]`);
    if (!el || !chipEl) return;
    const target = Math.max(0, Math.min(
      chipEl.offsetLeft - el.clientWidth / 2 + chipEl.offsetWidth / 2,
      el.scrollWidth - el.clientWidth
    ));
    if (Math.abs(el.scrollLeft - target) > 4) el.scrollTo({ left: target, behavior: 'smooth' });
  }, [activeIdx, expanded, groups.length]);

  const nudge = (dir: 1 | -1) => {
    const el = railRef.current;
    if (el) el.scrollBy({ left: dir * Math.round(el.clientWidth * 0.6), behavior: 'smooth' });
  };

  const renderChip = (g: { name: string; image: string; hex: string | null }, idx: number) => {
    const on = g.name === selected;
    if (variant === 'mobile') {
      return (
        <button
          key={g.name}
          type="button"
          data-cidx={idx}
          onClick={() => onSelect(g.name)}
          title={g.name}
          aria-label={`Color ${g.name}`}
          aria-pressed={on}
          className={`pd-swatch ${on ? 'on' : ''}`}
        >
          {g.image ? (
            <img src={IMG.thumb(g.image)} alt={g.name} loading="lazy" decoding="async" />
          ) : (
            <i style={{ backgroundColor: SWATCH_HEX(g.hex || g.name) }}></i>
          )}
        </button>
      );
    }
    return (
      <button
        key={g.name}
        type="button"
        data-cidx={idx}
        onClick={() => onSelect(g.name)}
        title={g.name}
        aria-label={`Color ${g.name}`}
        aria-pressed={on}
        className={`relative w-11 h-11 rounded-full overflow-hidden transition cursor-pointer border-2 active:scale-90 shrink-0 ${on ? 'border-temu-orange scale-110 shadow ring-2 ring-temu-orange/30' : 'border-gray-200 hover:border-gray-300'}`}
      >
        {g.image ? (
          <img src={IMG.thumb(g.image)} alt={g.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
        ) : (
          <span style={{ backgroundColor: SWATCH_HEX(g.hex || g.name) }} className="block w-full h-full rounded-full border border-black/10"></span>
        )}
      </button>
    );
  };

  return (
    <div className="pd-railwrap">
      <div ref={railRef} className={expanded ? 'pd-swatches' : 'pd-rail'}>
        {groups.map((g, idx) => renderChip(g, idx))}
      </div>
      {!expanded && canL && (
        <button type="button" className="pd-railbtn left" onClick={() => nudge(-1)} aria-label="Scroll colors left">
          <svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"></polyline></svg>
        </button>
      )}
      {!expanded && canR && (
        <button type="button" className="pd-railbtn right" onClick={() => nudge(1)} aria-label="Scroll colors right">
          <svg viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>
        </button>
      )}
      {!expanded && <div className={`pd-fade l ${canL ? 'on' : ''}`} />}
      {!expanded && <div className={`pd-fade r ${canR ? 'on' : ''}`} />}
      {many && (
        <button type="button" onClick={() => setExpanded(e => !e)} className="pd-seeall" aria-expanded={expanded}>
          {expanded ? 'Show fewer colors' : `See all ${groups.length} colors`}
          <svg viewBox="0 0 24 24" className={expanded ? 'up' : ''}><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
      )}
    </div>
  );
};

export default function ProductDetailsClient({
  product,
  initialReviews,
  relatedProducts
}: {
  product: Product;
  initialReviews: Review[];
  relatedProducts: Product[];
}) {
  const router = useRouter();
  const { addToCart, totalItemsCount, isMounted } = useCart(); // 🆕 IMMERSIVE — badge السلة الزاجاج فوق المعرض

  // 🆕 [pixel-restore] ViewContent — content_ids = retailer_id ديال الكاتالوغ (D1 id كسلسلة).
  // metaTrack كيصبر على lazyOnload pixel باش ما يضيعش الحدث فأول mount.
  useEffect(() => {
    metaTrack('ViewContent', {
      content_name: product.title,
      content_type: 'product',
      content_ids: [String(product.id)],
      value: Number(product.price) || 0,
      currency: 'USD',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [showVideo, setShowVideo] = useState(false);
  const [quantity, setQuantity] = useState(1);
  // 🎯 [variant-pricing F106] الافتراضي المرتكز من أول paint (حتى فالـ SSR): الفاريانت
  //    اللي retailPrice تاعو == سعر الـ DB — الصفحة كتفتح على سعر الكارت/الإعلانات
  //    (نفس قاعدة anchor effect تحت — هان نحسبوها مبكراً بلا انتظار الـ hydration).
  //    بلا retailPrice → '' → المحرك كيختار أول مجموعة كيما كان.
  const [selectedColorName, setSelectedColorName] = useState(() => {
    try {
      const parsed = typeof product.variants === 'string' ? JSON.parse(product.variants) : product.variants;
      if (!Array.isArray(parsed)) return '';
      const base = Number(product.price) || 0;
      if (!(base > 0)) return '';
      for (const v of parsed) {
        const r = v?.retailPrice != null ? Number(v.retailPrice) : null;
        if (r != null && Number.isFinite(r) && Math.abs(r - base) < 0.01) {
          const key = String(v?.variantKey || v?.variantNameEn || '').trim();
          if (key) return key; // المنتجات بلا مقاسات → variantKey = اسم مجموعة اللون
        }
      }
      return '';
    } catch { return ''; }
  });   // 🆕 [variant-truth] اسم عائلة اللون (من variantKey) — hex بقى legacy فقط
  const [selectedSize, setSelectedSize] = useState('');             // 🆕 بلا افتراض 'M' — المحرك كيشتق المقاس الفعلي (effectiveSize)
  const [activeTab, setActiveTab] = useState<TabKey>('details');
  // ⭐ F#103 [reviews-fix] — الـ SSR payload كيتنضّف من الدوبليكونات قبل الحالة
  const initialDedup = useMemo(() => dedupeReviews(initialReviews), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [reviews, setReviews] = useState<Review[]>(initialDedup.list);
  const [dupesRemoved, setDupesRemoved] = useState(initialDedup.removed);
  // ⭐ [cj-reviews v2] — فلتر النجوم + Load more + الإجمالي الحقيقي (meta.total من CJ)
  const [starFilter, setStarFilter] = useState(0); // 0 = الكل · 1..5 فلتر نجمي
  const [visibleReviews, setVisibleReviews] = useState(REVIEWS_PAGE);
  const [reviewsMeta, setReviewsMeta] = useState<{ total: number; loaded: number; hasMore: boolean } | null>(null);

  // ⭐ [cj-reviews v2] — الإجمالي الحقيقي مع fallback للشكل القديم (array بلا meta)
  // F#103: الصدق الرقمي — المجموع المزعوم من الباك نقص منه المكررين المحذوفين (9→7 مثلاً)
  const realTotal = reviewsMeta?.total != null
    ? Math.max(reviews.length, reviewsMeta.total - dupesRemoved)
    : reviews.length;

  const starCounts = useMemo(() => {
    const c: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of reviews) {
      const k = Math.round(r.rating);
      if (k >= 1 && k <= 5) c[k]++;
    }
    return c;
  }, [reviews]);

  const filteredReviews = useMemo(
    () => (starFilter === 0 ? reviews : reviews.filter(r => Math.round(r.rating) === starFilter)),
    [reviews, starFilter]
  );
  const shownReviews = filteredReviews.slice(0, visibleReviews);

  // 🛡️ [cj-reviews v2] — شكلين مقبولين: array (backend قديم) ولا {reviews, meta} (v2)
  //    → التركيب آمن مهما كان ترتيب deploy تاع الفرونت/الباك.
  const applyReviewsPayload = (data: unknown) => {
    const clean = (arr: Review[]) => {
      const d = dedupeReviews(arr);
      setReviews(d.list);
      setDupesRemoved(d.removed);
      return d.list.length;
    };
    if (Array.isArray(data)) {
      clean(data as Review[]);
      setReviewsMeta(null);
      return;
    }
    if (data && typeof data === 'object' && Array.isArray((data as { reviews?: unknown }).reviews)) {
      const payload = data as { reviews: Review[]; meta?: { total?: number; loaded?: number; hasMore?: boolean } };
      const loaded = clean(payload.reviews);
      const m = payload.meta;
      setReviewsMeta(m
        ? { total: Number(m.total) || loaded, loaded: Number(m.loaded) || loaded, hasMore: Boolean(m.hasMore) }
        : null);
      return;
    }
    setReviews([]); // 🛡️ error shape غير-array كان يكسر الصفحة كاملة (نفس حماية v1)
    setDupesRemoved(0);
    setReviewsMeta(null);
  };
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [showStickyBar, setShowStickyBar] = useState(false);
  const [stickyAdded, setStickyAdded] = useState(false);
  const [mainAdded, setMainAdded] = useState(false);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);

  // 🆕 REVIEWS LIGHTBOX (Task 24) — صور المشترين كينبثقو فنافذة داخل الموقع
  // (كانت كتفتح فتاب جديد) — سكرول/سوايب/أسهم بين صور المشترين كاملين
  const [revLightbox, setRevLightbox] = useState<{ photos: string[]; index: number } | null>(null);
  const revTouchX = useRef(0);

  // 📱 Task 17 — الأكورديونات تاع الموبايل (mockup: أول واحدة مفتوحة دايماً)
  const [openAcc, setOpenAcc] = useState<string | null>('details');
  const sizeAccRef = useRef<HTMLDivElement>(null);
  const openSizeGuide = () => {
    setOpenAcc('size');
    setTimeout(() => sizeAccRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
  };

  const touchStartX = useRef(0);
  const thumbnailsRef = useRef<HTMLDivElement>(null);
  const mainCtaRef = useRef<HTMLDivElement>(null);
  const mobileCtaRef = useRef<HTMLDivElement>(null); // 📱 Task 17 — هدف الموبايل (الديسكتوب مخفي display:none → IO ما يخدمش عليه)

  const defaultImage = '/icon-512.png';

  const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'https://api.laclarc.com';

  const scrollThumbnails = (direction: 'left' | 'right') => {
    if (thumbnailsRef.current) {
      const scrollAmount = direction === 'left' ? -180 : 180;
      thumbnailsRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  // ═══ 🆕 [variant-truth] Kit 29j — محرّك الفاريانت الحقيقي ═══
  // الحقيقة من variantKey نفسو ("Black-XS" → لون Black + حجم XS) — colors[] من DB مش موثوقة.
  const variantEngine = useMemo(() => {
    const dbSizes: string[] = Array.isArray(product.sizes)
      ? product.sizes.filter((s): s is string => typeof s === 'string')
      : [];
    let vars: any[] = [];
    try {
      const parsed = typeof product.variants === 'string' ? JSON.parse(product.variants) : product.variants;
      if (Array.isArray(parsed)) vars = parsed;
    } catch { /* 🩹 parse-safe — variants فاسدة ما تكسرش الصفحة */ }

    const SIZE_RX = /^(xxs|xs|s|m|l|xl|2xl|xxl|3xl|xxxl|4xl|xxxxl|5xl|one[- ]?size|free[- ]?size|custom)$/i;
    // 🎨 F#101 — «Beige-180x130cm» = أبعاد ماشي لون — تفرّك اللون من الأبعاد
    // (48433 غطاء صوفا: 85 فاريانت «Color-الأبعاد» كانوا كيتقراو 85 لون → شبكة swatch تطول الصفحة)
    const DIMENSION_RX = /^\d{1,3}(?:\.\d+)?\s*[x×]\s*\d{1,3}(?:\.\d+)?(?:\s*[x×]\s*\d{1,3}(?:\.\d+)?)?\s*(?:cm|mm|m)?$/i;

    // "Black-XS" → [Black, XS] · "Rose Red" → [Rose Red, ''] · "One-Size" آمن (SIZE_RX)
    // 🎨 F#101: "Beige-180x130cm" → [Beige, 180x130cm] · "Green-3x3m" → [Green, 3x3m]
    const splitKey = (key: string): [string, string] => {
      const i = key.lastIndexOf('-');
      if (i <= 0) return [key, ''];                      // 🩹 i===0 كان كيخلي color خاوي → الفاريانت كيتحيد بلا سبب
      const right = key.slice(i + 1);
      if (dbSizes.some(s => s.toLowerCase() === right.toLowerCase()) || SIZE_RX.test(right) || DIMENSION_RX.test(right)) {
        return [key.slice(0, i), right];
      }
      return [key, ''];
    };

    interface VariantItem { raw: any; vid: string; size: string; price: number | null; retail: number | null; }
    interface ColorGroup { name: string; image: string; items: VariantItem[]; sizes: string[]; hex: string | null; }
    const groups: ColorGroup[] = [];
    const byName = new Map<string, ColorGroup>();
    const flat: VariantItem[] = [];
    for (const v of vars) {
      const vid = v?.vid != null ? String(v.vid) : '';
      if (!vid) continue;                                  // 🛡️ بلا vid ما كيتطلبش من CJ
      const key = String(v?.variantKey || v?.variantNameEn || '').trim();
      const [color, size] = splitKey(key);
      if (!color) continue;
      let g = byName.get(color.toLowerCase());
      if (!g) {
        g = { name: color, image: '', items: [], sizes: [], hex: null };
        byName.set(color.toLowerCase(), g);
        groups.push(g);
      }
      if (!g.image && v?.variantImage) g.image = String(v.variantImage);
      // 💰 [variant-pricing F106] retailPrice = سعر التجزئة الصريح (من الأدمن) —
      //    variantSellPrice بقا كلفة CJ داخلية. retail=null → العرض كيرجع لسعر الـ DB.
      const retailRaw = v?.retailPrice != null ? Number(v.retailPrice) : null;
      const retail = retailRaw != null && Number.isFinite(retailRaw) && retailRaw > 0 ? retailRaw : null;
      const item: VariantItem = { raw: v, vid, size, price: v?.variantSellPrice != null ? Number(v.variantSellPrice) : null, retail };
      g.items.push(item);
      flat.push(item);
      if (size && !g.sizes.includes(size)) g.sizes.push(size);
    }

    // ترتيب canon — ظهور CJ ماشي مرتّب (شفت Pink: 2XL,3XL,L,M,S,XL فالداتا الحية)
    // 🎨 F#101 — الأبعاد كيترتبو بالأرقام ("95x190cm" قبل "180x130cm" — localeCompare كان كيغلط: '1'<'9')
    const CANON = ['xxs','xs','s','m','l','xl','2xl','xxl','3xl','xxxl','4xl','xxxxl','5xl','one size','one-size'];
    const canonIdx = (s: string) => {
      const i = CANON.indexOf(s.toLowerCase());
      return i === -1 ? 99 : i;
    };
    const dimVal = (s: string): [number, number] | null => {
      const m = s.toLowerCase().match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/);
      return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
    };
    for (const g of groups) {
      g.sizes.sort((a, b) => {
        const c = canonIdx(a) - canonIdx(b);
        if (c) return c;
        const da = dimVal(a), dbb = dimVal(b);
        if (da && dbb && (da[0] !== dbb[0] || da[1] !== dbb[1])) return da[0] - dbb[0] || da[1] - dbb[1];
        return a.localeCompare(b);
      });
    }

    // hex mapping — غير إلا العدد متطابق معقول (96854: 2=2 ✓) · colors[] ناقصة (96917: 6 مقابل 8)
    const cols = Array.isArray(product.colors)
      ? product.colors.filter((c): c is string => typeof c === 'string')
      : [];
    if (groups.length > 1 && groups.length === cols.length) {
      groups.forEach((g, i) => { g.hex = cols[i]; });
    }

    return { groups, flat };
  }, [product]);

  // اللون المختار — الافتراضي أول مجموعة · المجموعة هي مصدر الحقيقة
  const selectedGroup = useMemo(() => {
    const gs = variantEngine.groups;
    if (gs.length === 0) return null;
    return gs.find(g => g.name.toLowerCase() === selectedColorName.toLowerCase()) || gs[0];
  }, [variantEngine, selectedColorName]);

  // المقاسات المتاحة = مقاسات المجموعة الحقيقية (2XL/3XL الناقصة من DB كيبانو دابا)
  const availableSizes = useMemo(() => {
    if (selectedGroup && selectedGroup.sizes.length > 0) return selectedGroup.sizes;
    return Array.isArray(product.sizes)
      ? product.sizes.filter((s): s is string => typeof s === 'string')
      : [];
  }, [selectedGroup, product.sizes]);

  // المقاس الفعلي: المختار إلا كاين فالمجموعة، وإلا أول مقاس متاح — كيمنع "مقاس غير موجود"
  const effectiveSize = useMemo(() => {
    if (!selectedGroup || selectedGroup.sizes.length === 0) return '';
    return selectedGroup.sizes.includes(selectedSize) ? selectedSize : selectedGroup.sizes[0];
  }, [selectedGroup, selectedSize]);

  // 🎯 الفاريانت المطابق — داخل المجموعة فقط (P0: ما بقاش size-match عابر للألوان)
  const matchedVariant = useMemo(() => {
    const { groups, flat } = variantEngine;
    if (groups.length === 0) return flat[0] || null;        // fallback قديم: أول variant بـ vid
    const g = selectedGroup || groups[0];
    if (!effectiveSize) return g.items[0] || null;
    const rx = new RegExp(`^${escRx(effectiveSize)}$`, 'i');
    return g.items.find(it => it.size && rx.test(it.size)) || g.items[0] || null;
  }, [variantEngine, selectedGroup, effectiveSize]);

  // 🖼️ صورة اللون المختار كتزول قدام فالمعرض (variantImage معمّرة 526/526 فالداتا الحية)
  const variantImage = selectedGroup?.image || '';
  const galleryImages = useMemo(() => {
    const base = (product.images && Array.isArray(product.images) && product.images.length > 0)
      ? product.images.filter(img => img && typeof img === 'string')
      : [product.image_url || product.image || defaultImage];
    if (variantImage && !base.includes(variantImage)) return [variantImage, ...base];
    return base;
  }, [product, defaultImage, variantImage]);

  const mainImageSrc = galleryImages[currentImageIndex] || galleryImages[0] || defaultImage;

  // قفزة تلقائية للصورة تاع اللون (كيتبدل غير الـ index المشتق — السوايب اليدوي باقي)
  const variantImageIdx = variantImage ? galleryImages.indexOf(variantImage) : -1;
  useEffect(() => {
    if (variantImageIdx >= 0) setCurrentImageIndex(variantImageIdx);
  }, [variantImageIdx]);

  // 🩹 F#98 — ملي كيتبدل طول المعرض (صورة الفاريانت كتزول قدام → 15↔14) الـ index القديم
  //    يقدر يخرج من المدى (عداد "15/14" وصورة غالطة) — نرجعوه دائماً لآخر index صالح
  useEffect(() => {
    setCurrentImageIndex(prev => Math.min(Math.max(prev, 0), Math.max(galleryImages.length - 1, 0)));
  }, [galleryImages]);

  // 🛡️ parse-safe للمفضلة — localStorage فاسد ما يكسرش الزر (نفس نمط CartContext v1.1)
  //    + cap 100 = مطابق لـ by-ids LIMIT 100 (API)
  const parseFavorites = (): string[] => {
    try {
      const favs = JSON.parse(localStorage.getItem('favorites') || '[]');
      return Array.isArray(favs) ? favs.map(String).slice(0, 100) : [];
    } catch (e) {
      console.warn('favorites: corrupted localStorage — reset', e);
      return [];
    }
  };

  useEffect(() => {
    const controller = new AbortController();

    setFavoriteIds(parseFavorites());

    fetch(`${API_BASE_URL}/api/reviews/${product.id}?v2=1`, { signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => { applyReviewsPayload(data); }) // 🛡️ [cj-reviews v2] شكلين مقبولين — array قديم ولا {reviews, meta}
      .catch((err) => { if (err?.name !== 'AbortError') console.warn('reviews: fetch failed', err); });

    return () => {
      controller.abort();
    };
  }, [product.id, API_BASE_URL]);

  useEffect(() => {
    // 📱 Task 17: نراقبو زوج الأهداف — ديابا الكتلة الديسكتوب display:none فالموبايل،
    // والكتلة الموبايل display:none فالديسكتوب — اللي يبان هو اللي يقدّر الإشارة
    const targets = [mainCtaRef.current, mobileCtaRef.current].filter(Boolean) as HTMLElement[];
    if (targets.length === 0) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setShowStickyBar(!entry.isIntersecting && window.scrollY > 400);
      },
      { threshold: 0.1 }
    );

    targets.forEach(t => observer.observe(t));
    return () => observer.disconnect();
  }, []);


  const parsePrice = (price: any) => Number(price) || 0;
  // 🎨 F#101: getColorHex جاية من lib/colorHex (import الفوق) — النسخة المحلية الرمادية حيدت

  const safePrice = parsePrice(product.price);
  const safeOriginalPrice = parsePrice(product.original_price);

  // ═══ 💰 [variant-pricing F106] السعر المعروض = سعر الفاريانت المختار ═══
  // نفس المصدر اللي كيحسب بيه السيرفر (retailPrice على vid مطابق) — لا فجوة PDP/Stripe.
  const variantRetail = matchedVariant?.retail ?? null;
  const displayPrice = variantRetail && variantRetail > 0 ? variantRetail : safePrice;
  const retailMin = useMemo(() => {
    const rs = variantEngine.flat.map(it => it.retail).filter((r): r is number => r != null && r > 0);
    return rs.length > 0 ? Math.min(...rs) : null;
  }, [variantEngine]);
  const showFromHint = retailMin != null && retailMin + 0.005 < displayPrice;
  const discountPct = safeOriginalPrice > displayPrice
    ? Math.round(((safeOriginalPrice - displayPrice) / safeOriginalPrice) * 100)
    : 0;

  // 🎯 الافتراضي = الفاريانت المرتكز (سعره == سعر الـ DB) — الصفحة كتفتح على نفس سعر
  //    الكارت/الإعلانات/JSON-LD، وبعد الاختيار الأسعار الأرخص كتبان بصدق.
  useEffect(() => {
    if (selectedColorName) return;
    const anchor = variantEngine.groups.find(g =>
      g.items.some(it => it.retail != null && Math.abs(it.retail - parsePrice(product.price)) < 0.01));
    if (anchor) setSelectedColorName(anchor.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variantEngine]);

  // 💰 [variant-truth] درس اللايف: variantSellPrice = كلفة CJ — العرض للزبون كيبقى
  //    displayPrice (retailPrice تاع الفاريانت أو سعر الـ DB) — عمرها ما الكلفة.
  //    (الـ checkout أصلاً Bank-Grade من d1PrepareSecureItems). الفاريانت الحقيقي = vid صحيح فقط.

  // 🩹 P0 مالي: discountedUnitPrice (×0.85/×0.75) محذوف — خصم client-only ما كيتطبقش
  //    فالـ checkout (prepareSecureItems من DB) — تفاصيل فالهيدر. Backlog: qty-tier سيرفر-side.

  const handleToggleFavorite = (productId: string | number) => {
    const idStr = String(productId);
    const favorites = parseFavorites();
    const newFavorites = favorites.includes(idStr)
      ? favorites.filter((f: string) => f !== idStr)
      : [...favorites, idStr];
    localStorage.setItem('favorites', JSON.stringify(newFavorites.slice(0, 100)));
    setFavoriteIds(newFavorites);
  };

  const handleAddToCart = () => {
    // 🆕 [pixel-restore] AddToCart — نفس ids الكاتالوغ (D1 id كسلسلة)
    metaTrack('AddToCart', {
      content_name: product.title,
      content_type: 'product',
      content_ids: [String(product.id)],
      value: Number(displayPrice) || 0,
      currency: 'USD',
    });

    const resolvedVid = matchedVariant?.vid || '';

    addToCart({
      id: product.id,
      title: product.title,
      name: product.title,
      price: displayPrice, // 💰 [F106] سعر الفاريانت المختار — نفس الحساب سيرفر-side (retailPrice على vid)
      quantity,
      image: mainImageSrc,
      image_url: mainImageSrc,
      color: selectedGroup?.name || selectedColorName || '',   // 🩹 اسم مقروء عوض hex خام
      size: effectiveSize || '',
      vid: resolvedVid
    }, quantity);

    // 🎯 Mission #15 — feedback فوري
    setMainAdded(true);
    setTimeout(() => setMainAdded(false), 1500);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };

  // 🧭 F#98 — تنقل دائري آمن: modulo حقيقي بدل الـ ternary wrap. الجذر الحقيقي لبلاغ
  //    "-20 / 14": سهم Next تاع الـ lightbox كان فيه prev - 1 بالغلط — عند prev=0
  //    ما كانش كيرجع لـ length-1، كان كينقص لـ -1 ثم -2... بلا نهاية. الـ modulo
  //    هنا مقاوم حتى لو الـ index خرج من المدى (طول المعرض كيتبدل مع الفاريانت)
  const navImage = (dir: 1 | -1) =>
    setCurrentImageIndex(prev => {
      const len = Math.max(galleryImages.length, 1);
      return (((prev + dir) % len) + len) % len;
    });

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (isZoomed) return;
    const touchEndX = e.changedTouches[0].clientX;
    const diffX = touchStartX.current - touchEndX;
    if (Math.abs(diffX) > 40) {
      if (diffX > 0) {
        navImage(1);
      } else {
        navImage(-1);
      }
    }
  };

  const isCurrentProductFavorited = favoriteIds.includes(String(product.id));

  // F#72 · MWG scoped-component-transitions — تبديل الصورة الرئيسية (الديسكتوب) بـ view transition
  // scoped على جذر المعرض (element.startViewTransition): الصفحة كتبقى تفاعلية وبلا snapshot للـroot.
  // الفallback: element.startViewTransition → document.startViewTransition → تحديث مباشر.
  // MWG إلزامي: ready.catch() — إعادة الإطلاق كتسكّي الtransition كتخلق unhandled rejection
  //             + prefers-reduced-motion فالـCSS (pd.css)
  const galleryScopeRef = useRef<HTMLDivElement | null>(null);
  const withGalleryTransition = (update: () => void) => {
    type SvtHost = { startViewTransition?: (cb: () => void) => { ready?: Promise<void> } };
    const scope = galleryScopeRef.current as unknown as SvtHost | null;
    const doc = document as unknown as SvtHost;
    const svt = scope?.startViewTransition ?? doc.startViewTransition;
    if (!svt) { update(); return; }
    const t = svt.call(scope ?? (document as unknown as SvtHost), () => { flushSync(update); });
    t.ready?.catch(() => {});
  };

  // 🧩 F#99 — التفاصيل المنظمة: وصف CJ الخام → blocks (specs/list/para) — نفس المحرك للموبايل والديسكتوب
  //    (يحل محل detailBullets + stripHtml — الـ DB fields كيدخلو specs موثوقين بلا تكرار مع الوصف)
  const detailBlocks = useMemo<DetailBlock[]>(() => {
    const fieldRows: DetailRow[] = [];
    if (product.material) fieldRows.push({ k: 'Material', v: product.material });
    if (product.composition) fieldRows.push({ k: 'Composition', v: product.composition });
    if (product.pattern) fieldRows.push({ k: 'Pattern', v: product.pattern });
    if (product.origin) fieldRows.push({ k: 'Origin', v: product.origin });
    return parseDetailBlocks(product.description, fieldRows);
  }, [product.description, product.material, product.composition, product.pattern, product.origin]);

  // 🧩 Materials من الوصف إلا الـ DB خاوي — نفس الأمانة: كنعرضو غير اللي مكتوب فالوصف
  const materialFromDesc = useMemo(() => {
    for (const b of detailBlocks) if (b.kind === 'specs') {
      const r = b.rows.find(x => /^(material|composition|fabric)$/i.test(x.k));
      if (r) return r.v;
    }
    return '';
  }, [detailBlocks]);

  // ═══ 📏 F#100 — Size & Fit حقيقي ═══
  // شارت المقاس الحقيقي (صورة المورد) + ملاحظات القياس المكتوبة فالوصف — بلا اختراع (M#45)
  const sizeFit = useMemo<SizeFitData>(() => extractSizeFit(product.description), [product.description]);

  // توكنات المقاس من صف «Size:» تاع الوصف (نفس مصدر جدول Specifications) — chips عرض فقط إلا ما كايناش variants
  const sizeLabelsFromDesc = useMemo(() => {
    for (const b of detailBlocks) if (b.kind === 'specs') {
      const r = b.rows.find(x => /^sizes?$/i.test(x.k));
      if (r) {
        const toks = r.v.split(/[,，、/|]+|\s+/).map(s => s.replace(/[.;]+$/, '').trim()).filter(Boolean);
        return toks.filter(t => SIZE_TOKEN_RX.test(t) && t.length <= 12);
      }
    }
    return [];
  }, [detailBlocks]);

  const [isChartZoom, setIsChartZoom] = useState(false);

  // 🧩 Renderer مشترك — تاب Details (الديسكتوب) + أكورديون Details (الموبايل) بنفس البنية
  const renderDetailBlocks = () => (
    <div className="space-y-5">
      {detailBlocks.length === 0 && (
        <p className="text-xs sm:text-sm text-temu-gray-text leading-relaxed">Full specifications available — contact support for any question.</p>
      )}
      {detailBlocks.map((b, i) => (
        <div key={i}>
          {b.title && (
            <p className="text-[11px] font-black uppercase tracking-wider text-temu-black mb-2">{b.title}</p>
          )}
          {b.kind === 'specs' && (
            <div className="rounded-xl border border-temu-gray-border-light overflow-hidden divide-y divide-temu-gray-border-light bg-white">
              {b.rows.map((r, j) => (
                <div key={j} className="flex gap-3 px-3 py-2">
                  <span className="w-28 sm:w-36 shrink-0 text-xs font-bold text-temu-black leading-relaxed">{r.k}</span>
                  <span className="flex-1 text-xs text-temu-gray-text leading-relaxed break-words">{r.v}</span>
                </div>
              ))}
            </div>
          )}
          {b.kind === 'list' && (
            <ul className="space-y-1.5">
              {b.items.map((it, j) => (
                <li key={j} className="flex gap-2 text-xs sm:text-sm text-temu-gray-text leading-relaxed">
                  <span className="text-temu-orange font-bold shrink-0">•</span>
                  <span>{it}</span>
                </li>
              ))}
            </ul>
          )}
          {b.kind === 'para' && (
            <p className="text-xs sm:text-sm text-temu-gray-text leading-relaxed">{b.text}</p>
          )}
        </div>
      ))}
    </div>
  );

  // ═══ 📏 F#100 — Renderer مشترك Size & Fit (تاب ديسكتوب + أكورديون موبايل) ═══
  // المكونات: شارت المورد الحقيقي (صورة قابلة للتكبير) · chips المقاسات (تفاعلية إلا كاين variants) ·
  // ملاحظات المورد · دليل القياس المحايد — والفallback صادق ملي ما كاين حتى معلومة مقاس.
  const HOW_TO_MEASURE: [string, string][] = [
    ['Chest', 'Measure around the fullest part of your chest, keeping the tape level and snug.'],
    ['Waist', 'Measure around your natural waistline — the narrowest part of your torso.'],
    ['Hips', 'Measure around the fullest part of your hips, keeping your feet together.'],
    ['Length', 'Measure from the highest point of the shoulder straight down to the hem.'],
  ];

  const renderSizeChips = (labels: string[], clickable: boolean) => (
    <div className="flex flex-wrap gap-2">
      {labels.map(l => clickable ? (
        <button
          key={l}
          type="button"
          onClick={() => setSelectedSize(l)}
          aria-pressed={effectiveSize === l}
          className={`h-9 min-w-[44px] px-3 rounded-lg border-2 text-xs font-bold transition cursor-pointer active:scale-95 ${effectiveSize === l ? 'border-temu-orange bg-temu-orange text-white' : 'border-gray-200 bg-white text-temu-black hover:border-gray-400'}`}
        >
          {l}
        </button>
      ) : (
        <span key={l} className="h-9 min-w-[44px] px-3 rounded-lg border border-gray-200 bg-white text-xs font-bold text-temu-black inline-flex items-center justify-center">{l}</span>
      ))}
    </div>
  );

  const hasSizeInfo = !!(sizeFit.chartImg || sizeFit.notes.length > 0 || availableSizes.length > 0 || sizeLabelsFromDesc.length >= 2);

  const renderSizeFit = () => {
    // الفallback الصادق — المورد ما وفّرش حتى معلومة مقاس (سوايع، ديكور، إلكترونيات...)
    if (!hasSizeInfo) {
      return (
        <p className="text-xs sm:text-sm text-temu-gray-text leading-relaxed">
          The supplier didn&apos;t provide a size chart for this product. Need exact measurements? Contact support and we&apos;ll get them for you.
        </p>
      );
    }
    return (
      <div className="space-y-4">
        {/* شارت المقاس الحقيقي — صورة المورد من قسم Size فالوصف */}
        {sizeFit.chartImg && (
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-temu-black mb-2">Supplier size chart</p>
            <button
              type="button"
              onClick={() => setIsChartZoom(true)}
              aria-label="Enlarge size chart"
              className="block w-full max-w-md mx-auto rounded-xl border border-temu-gray-border-light bg-white overflow-hidden cursor-zoom-in"
            >
              <img src={IMG.detail(sizeFit.chartImg)} alt="Supplier size chart" loading="lazy" decoding="async" className="w-full h-auto" />
            </button>
            <p className="text-[10px] text-temu-gray-light text-center mt-1.5">Tap the chart to enlarge</p>
          </div>
        )}

        {/* المقاسات — تفاعية من variants الحقيقية، وإلا عرض فقط من وصف المورد */}
        {(availableSizes.length > 0 || sizeLabelsFromDesc.length >= 2) && (
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-temu-black mb-2">
              {availableSizes.length > 0 ? 'Available sizes' : 'Supplier size range'}
            </p>
            {availableSizes.length > 0 ? renderSizeChips(availableSizes, true) : renderSizeChips(sizeLabelsFromDesc, false)}
            <p className="text-[10px] text-temu-gray-light mt-1.5">
              {availableSizes.length > 0
                ? `Currently viewing: ${effectiveSize || availableSizes[0]} — pick your size here or in the buy box.`
                : 'Sizes listed by the supplier — availability may vary by color.'}
            </p>
          </div>
        )}

        {/* ملاحظات المورد الحقيقية — نص الوصف نفسه (Asian sizes / 2-3cm / size chart) */}
        {sizeFit.notes.length > 0 && (
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-temu-black mb-2">Supplier fit notes</p>
            <ul className="space-y-1.5">
              {sizeFit.notes.slice(0, 4).map((n, i) => (
                <li key={i} className="flex gap-2 text-xs sm:text-sm text-temu-gray-text leading-relaxed">
                  <span className="text-temu-orange font-bold shrink-0">•</span>
                  <span>{n}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* دليل القياس المحايد — تعليمات قياس عامة، بلا أي وعد على المنتج */}
        <div>
          <p className="text-[11px] font-black uppercase tracking-wider text-temu-black mb-2">How to measure</p>
          <div className="rounded-xl border border-temu-gray-border-light overflow-hidden divide-y divide-temu-gray-border-light bg-white">
            {HOW_TO_MEASURE.map(([k, v]) => (
              <div key={k} className="flex gap-3 px-3 py-2">
                <span className="w-20 sm:w-24 shrink-0 text-xs font-bold text-temu-black leading-relaxed">{k}</span>
                <span className="flex-1 text-xs text-temu-gray-text leading-relaxed">{v}</span>
              </div>
            ))}
            <div className="px-3 py-2 text-[10px] text-temu-gray-light">Supplier charts use centimeters — 1 inch = 2.54 cm.</div>
          </div>
        </div>
      </div>
    );
  };

  // ═══ 🆕 REVIEWS LIGHTBOX (Task 24) ═══
  // صور المشترين كاملين من المراجعات المعروضة (flat list) + بداية كل مراجعة
  const revPhotoIdx = useMemo(() => {
    const list: string[] = [];
    const starts = new Map<string, number>();
    shownReviews.forEach((r) => {
      if (Array.isArray(r.images)) {
        r.images.forEach((u, i) => {
          starts.set(`${r.id}:${i}`, list.length);
          list.push(u);
        });
      }
    });
    return { list, starts };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviews, visibleReviews, starFilter]);

  const revNav = (dir: 1 | -1) =>
    setRevLightbox((l) => (l ? { photos: l.photos, index: (l.index + dir + l.photos.length) % l.photos.length } : l));

  // سوايب أفقي داخل النافذة (موبايل) — handlers مستقلين على المعرض الرئيسي
  const handleRevTouchStart = (e: React.TouchEvent) => { revTouchX.current = e.touches[0].clientX; };
  const handleRevTouchEnd = (e: React.TouchEvent) => {
    const dx = e.changedTouches[0].clientX - revTouchX.current;
    if (Math.abs(dx) > 48) revNav(dx < 0 ? 1 : -1);
  };

  // 🔒 body scroll lock + كيبورد (سهم يمين/يسار · Escape) ملي النافذة محلولة
  useEffect(() => {
    if (!revLightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRevLightbox(null);
      else if (e.key === 'ArrowRight') revNav(1);
      else if (e.key === 'ArrowLeft') revNav(-1);
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revLightbox !== null]);

  return (
    <main className="min-h-screen bg-temu-offwhite pb-48 font-sans">

      {/* ══════════════════════════════════════════════════════════
          📱 MOBILE — SERENE mockup port (Task 17 «ديرو في الهاتف يبان كيما هاك»)
          float-head زاجاج + معرض كينزلق + شيت أبيض بـ -26px + أكورديونات
          الكلاسات pd-* من pd.css — نفس القيم الحيّة (fog-500 #5b7ea6 …)
          🆕 IMMERSIVE (Task 23) — pd-immersive: المنتج كامل من فوق الصفحة
             في بلاصة الـ navbar وشريط الثقة (موبايل برك — التفاصيل فـ pd.css)
          ══════════════════════════════════════════════════════════ */}
      <div className="md:hidden pd-scope pd-immersive pb-10">
        <div className="max-w-[560px] mx-auto">

          {/* المعرض — سلايدر كامل بلا إطار */}
          <div
            className="pd-gallery touch-pan-y"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {/* float head: رجوع + (فيديو) + قلب — زجاج 38px */}
            <div className="pd-float">
              <div className="pd-float-side">
                <button type="button" onClick={() => router.back()} className="pd-gbtn" aria-label="Back">
                  <svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
              </div>
              <div className="pd-float-side">
                {product.video_url && (
                  <button type="button" onClick={() => setShowVideo(v => !v)} className="pd-gbtn" aria-label="Product video">
                    <svg viewBox="0 0 24 24"><polygon points="10 8 16 12 10 16 10 8" strokeLinejoin="round"></polygon></svg>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleToggleFavorite(product.id)}
                  className={`pd-gbtn ${isCurrentProductFavorited ? 'on' : ''}`}
                  aria-label="Save to Wishlist"
                >
                  <svg viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"></path></svg>
                </button>
                {/* 🆕 IMMERSIVE — سلة زاجاج بـ badge (نفس mockup الحقيبة):
                    الـ navbar مخفي فالموبايل → السلة دايماً في متناول اليد */}
                <Link href="/cart" className="pd-gbtn pd-gcart" aria-label="Shopping Cart" title="Shopping Cart">
                  <svg viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
                  {isMounted && totalItemsCount > 0 && (
                    <span className="pd-gbadge">{totalItemsCount > 99 ? '99+' : totalItemsCount}</span>
                  )}
                </Link>
              </div>
            </div>

            {/* المسار المنزلق — نفس انتقال mockup cubic-bezier(.22,.8,.28,1)
                🩹 Task 26 — تحياد التدرجات الزرقاء inline (كانت هي «الصندوق الأبيض»:
                صورة بخلفية بيضاء فوق تدرج أزرق = مربع أبيض عائم) — الخلفية البيضاء
                المدمجة جاية من pd.css (.pd-slide{background:#fff}) والصورة contain كامل */}
            <div
              className="pd-track"
              style={{ transform: `translateX(-${currentImageIndex * 100}%)` }}
              onClick={() => { if (!showVideo) { setIsLightboxOpen(true); setIsZoomed(false); } }}
            >
              {showVideo && product.video_url ? (
                <div className="pd-slide vid">
                  <video src={product.video_url} controls autoPlay playsInline />
                </div>
              ) : (
                galleryImages.map((img, idx) => (
                  <div key={idx} className="pd-slide">
                    <img
                      src={IMG.detail(img)}
                      srcSet={`${IMG.card(img)} 400w, ${IMG.detail(img)} 800w`}
                      sizes="100vw"
                      fetchPriority={idx === 0 ? 'high' : undefined}
                      loading={idx === 0 ? undefined : 'lazy'}
                      decoding="async"
                      onError={imgFallback}
                      alt={product.title}
                    />
                  </div>
                ))
              )}
            </div>

            {/* النقاط — النشطة تتفرد وطويلة بيضاء (mockup gdots) */}
            {!showVideo && galleryImages.length > 1 && (
              <div className="pd-dots">
                {galleryImages.map((_, idx) => (
                  <i key={idx} className={currentImageIndex === idx ? 'on' : ''} onClick={() => setCurrentImageIndex(idx)} />
                ))}
              </div>
            )}

            {/* 🆕 IMMERSIVE — عداد «1/5» يمين تحت (نفس mockup الحقيبة) */}
            {!showVideo && galleryImages.length > 1 && (
              <div className="pd-count">{currentImageIndex + 1}/{galleryImages.length}</div>
            )}
          </div>

          {/* الشيت الأبيض اللي يركب على المعرض بـ -26px */}
          <div className="pd-sheet">
            <div className="pd-toprow">
              <span className="pd-brand">LACLARC</span>
              <span className="pd-sku">REF-{product.id}</span>
            </div>

            <h1 className="pd-title">{product.title}</h1>

            <div className="pd-meta">
              {reviews.length > 0 ? (
                <>
                  <span className="pd-stars">
                    <svg viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                    {safeAvg(reviews).toFixed(1)}
                  </span>
                  <span>({realTotal} verified rating{realTotal !== 1 ? 's' : ''})</span>
                </>
              ) : (
                <span>New in catalog — be the first to review</span>
              )}
            </div>

            <div className="pd-pricerow">
              <b>${displayPrice.toFixed(2)}</b>
              {showFromHint && <span className="pd-from">From ${retailMin!.toFixed(2)}</span>}
              {safeOriginalPrice > displayPrice && (
                <>
                  <s>${safeOriginalPrice.toFixed(2)}</s>
                  <span className="pd-off">-{discountPct}%</span>
                </>
              )}
            </div>

            {/* 🩹 TRUST — الكاونتر فقط للعروض الممولة الحقيقية */}
            {product.is_sourced === true && <div className="mt-3"><CountdownTimer /></div>}

            {/* الألوان — سكة أفقية F#101 (chevrons + fades + توسيط المختار) — نفس محرك الفاريانت */}
            {variantEngine.groups.length > 1 && (
              <div className="pd-opt">
                <p>
                  Color: <b>{selectedGroup?.name}</b>
                  {variantEngine.groups.length > 12 && <span className="pd-cnt"> · {variantEngine.groups.length} colors</span>}
                </p>
                <ColorRail
                  groups={variantEngine.groups}
                  selected={selectedGroup?.name}
                  onSelect={setSelectedColorName}
                  variant="mobile"
                />
              </div>
            )}

            {/* fallback قديم — دوائر hex بلا variants صالحين */}
            {variantEngine.groups.length <= 1 && product.colors && product.colors.length > 0 && (
              <div className="pd-opt">
                <p>Color: <b>{selectedColorName || product.colors[0]}</b></p>
                <div className="pd-swatches">
                  {product.colors.map((col, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedColorName(col)}
                      aria-label={`Color ${col}`}
                      aria-pressed={selectedColorName === col}
                      className={`pd-swatch ${selectedColorName === col ? 'on' : ''}`}
                    >
                      <i style={{ backgroundColor: getColorHex(col) }}></i>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* المقاسات — شيبات mockup + دليل المقاسات يهز الأكورديون */}
            {availableSizes.length > 0 && (
              <div className="pd-opt">
                <p>Size: <b>{effectiveSize}</b></p>
                <div className="pd-sizes">
                  {availableSizes.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setSelectedSize(sz)}
                      aria-pressed={effectiveSize === sz}
                      className={`pd-size ${effectiveSize === sz ? 'on' : ''}`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={openSizeGuide} className="mt-2.5 text-[11px] font-bold text-temu-orange cursor-pointer">
                  Size Guide ↗
                </button>
              </div>
            )}

            {/* الكمية — ستيبر حبة (1..9) كيما mockup */}
            <div className="pd-qtyrow">
              <p>Quantity</p>
              <div className="pd-stepper">
                <button type="button" onClick={() => setQuantity(q => Math.max(1, q - 1))} aria-label="Decrease quantity">−</button>
                <b>{quantity}</b>
                <button type="button" onClick={() => setQuantity(q => Math.min(9, q + 1))} aria-label="Increase quantity">+</button>
              </div>
            </div>

            {/* Buy Now المباشر — نفس الـ PaymentModal (الإيراد محفوظ) */}
            <div className="mt-3" ref={mobileCtaRef}>
              <BuyButton
                product={{
                  id: product.id,
                  title: product.title,
                  name: product.title,
                  price: displayPrice,
                  image: mainImageSrc,
                  color: selectedGroup?.name || selectedColorName || '',
                  size: effectiveSize || '',
                  quantity: quantity,
                  vid: matchedVariant?.vid || ''
                }}
              />
            </div>

            <div className="mt-3">
              <DeliveryEstimator productId={product.id} />
            </div>

            {/* الثقة الحقيقية */}
            <div className="grid grid-cols-3 gap-2 mt-4 text-[10px] font-semibold" style={{ color: 'var(--ink-soft)' }}>
              <div className="flex flex-col items-center gap-1"><GlobeShippingIcon size={16} active /> Free Shipping</div>
              <div className="flex flex-col items-center gap-1"><ReturnsIcon size={16} active /> 30-Day Guarantee</div>
              <div className="flex flex-col items-center gap-1"><LockIcon size={16} active /> Secure Checkout</div>
            </div>

            {/* الأكورديونات — mockup: أول وحدة مفتوحة + شيفرونة تلف */}
            {[
              { key: 'details', label: 'Details', body: renderDetailBlocks() },
              { key: 'materials', label: 'Materials', body: <p>{product.material || materialFromDesc || 'Material specifications not provided by the supplier — contact support for details.'}</p> },
              { key: 'size', label: 'Size & Fit', body: renderSizeFit() },
              { key: 'shipping', label: 'Shipping & Returns', body: (
                <>
                  <p>Worldwide insured delivery. Shipped in 24–48 hours directly via CJ Dropshipping.</p>
                  <p style={{ fontSize: 11, marginTop: 4, opacity: .85 }}>Typical transit time: 7–15 business days depending on destination country.</p>
                </>
              )},
            ].map(acc => (
              <div key={acc.key} ref={acc.key === 'size' ? sizeAccRef : undefined} className={`pd-acc ${(acc.key === 'details' || acc.key === 'size') ? 'pd-acc-tall ' : ''}${openAcc === acc.key ? 'open' : ''}`}>
                <button type="button" className="pd-acc-head" onClick={() => setOpenAcc(o => o === acc.key ? null : acc.key)}>
                  {acc.label}
                  <svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
                <div className="pd-acc-body"><div className="pd-acc-inner">{acc.body}</div></div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════
          🖥️ DESKTOP — نفس التصميم المعتمد (REPLICA v3/v4/v5) بلا أي تبدال
          ══════════════════════════════════════════════════════════ */}
      <div className="hidden md:block max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-12">

        {/* Breadcrumbs */}
        <div className="flex flex-col gap-2 mb-6">
          <button
            onClick={() => router.back()}
            className="flex items-center gap-2 text-temu-gray-light hover:text-temu-black font-medium text-sm transition cursor-pointer active:scale-95 w-fit"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
            Back
          </button>
          <div className="text-sm text-temu-gray-light flex items-center gap-2 flex-wrap">
            <Link href="/" className="hover:text-temu-orange cursor-pointer">Home</Link>
            <span>/</span>
            <Link href={`/category/${product.category?.split('/')[0] || 'all'}`} className="hover:text-temu-orange cursor-pointer capitalize">
              {product.category?.split('/')[0] || 'Catalog'}
            </Link>
            <span>/</span>
            <span className="text-temu-black font-medium truncate max-w-[200px] sm:max-w-none">{product.title}</span>
          </div>
        </div>

        {/* Product Section */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-10 md:gap-16 items-start">

          {/* Visual Gallery */}
          <div className="flex flex-col gap-4">
            <div
              ref={galleryScopeRef}
              className="relative w-full aspect-square sm:min-h-[440px] rounded-2xl overflow-hidden bg-white border border-temu-gray-border-light group touch-pan-y cursor-zoom-in shadow-sm flex items-center justify-center"
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
              onClick={() => { setIsLightboxOpen(true); setIsZoomed(false); }}
            >
              {showVideo && product.video_url ? (
                <video src={product.video_url} controls autoPlay className="w-full h-full object-cover" />
              ) : (
                <img
                  src={IMG.detail(mainImageSrc)}
                  srcSet={`${IMG.card(mainImageSrc)} 400w, ${IMG.detail(mainImageSrc)} 800w`}
                  sizes="(max-width: 768px) 100vw, 50vw"
                  fetchPriority="high"
                  decoding="async"
                  onError={imgFallback}
                  alt={product.title}
                  className="pd-vt-main w-full h-full object-contain p-3 transition-transform duration-500 group-hover:scale-105"
                />
              )}

              {galleryImages.length > 1 && !showVideo && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      withGalleryTransition(() => navImage(-1));
                    }}
                    className="absolute left-3 top-1/2 -translate-y-1/2 bg-white/90 hover:bg-white text-temu-black p-2.5 rounded-full shadow-md transition cursor-pointer z-10 active:scale-90"
                    aria-label="Previous Image"
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      withGalleryTransition(() => navImage(1));
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 bg-white/90 hover:bg-white text-temu-black p-2.5 rounded-full shadow-md transition cursor-pointer z-10 active:scale-90"
                    aria-label="Next Image"
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                  </button>
                </>
              )}

              {!showVideo && (
                <div className="absolute bottom-3 right-3 bg-black/60 backdrop-blur-md text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-md pointer-events-none">
                  Tap to Zoom
                </div>
              )}
            </div>

            <div className="relative w-full flex items-center group/thumbs">

              {galleryImages.length > 4 && (
                <button
                  type="button"
                  onClick={() => scrollThumbnails('left')}
                  className="absolute -left-2 z-10 bg-white/90 hover:bg-white text-black w-8 h-8 rounded-full shadow-md border border-gray-200 flex items-center justify-center cursor-pointer transition-all opacity-80 hover:opacity-100 active:scale-90"
                  aria-label="Scroll Left"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
              )}

              <div
                ref={thumbnailsRef}
                className="flex gap-2.5 w-full overflow-x-auto p-2 scrollbar-hide touch-pan-x items-center scroll-smooth"
              >
                {product.video_url && (
                  <div
                    onClick={() => setShowVideo(true)}
                    className={`relative aspect-square w-16 sm:w-20 rounded-xl overflow-hidden cursor-pointer border-2 transition flex items-center justify-center bg-black shrink-0 ${showVideo ? 'border-temu-orange' : 'border-transparent opacity-70'}`}
                  >
                    <span className="text-white text-xl"><GlassIcon ch="▶" size="xs" /></span>
                  </div>
                )}
                {galleryImages.map((img, idx) => (
                  <div
                    key={idx}
                    onClick={() => withGalleryTransition(() => { setCurrentImageIndex(idx); setShowVideo(false); })}
                    className={`relative aspect-square w-16 sm:w-20 rounded-xl overflow-hidden cursor-pointer border-2 transition-all duration-200 bg-white shrink-0 ${
                      !showVideo && currentImageIndex === idx
                        ? 'border-[#46648A] shadow-md ring-2 ring-[#46648A]/30 scale-95'
                        : 'border-gray-200 opacity-60 hover:opacity-100 hover:border-gray-300'
                    }`}
                  >
                    <img
                      src={IMG.thumb(img)}
                      alt="Thumbnail"
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-contain p-1"
                    />
                  </div>
                ))}
              </div>

              {galleryImages.length > 4 && (
                <button
                  type="button"
                  onClick={() => scrollThumbnails('right')}
                  className="absolute -right-2 z-10 bg-white/90 hover:bg-white text-black w-8 h-8 rounded-full shadow-md border border-gray-200 flex items-center justify-center cursor-pointer transition-all opacity-80 hover:opacity-100 active:scale-90"
                  aria-label="Scroll Right"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
              )}
            </div>
          </div>

          {/* Pricing & Customization Box */}
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl md:text-3xl font-extrabold text-temu-black tracking-tight mb-3 leading-tight">
                {product.title}
              </h1>

              <div className="flex items-center gap-2 mb-4">
                {reviews.length > 0 ? (
                  <>
                    <span className="text-temu-orange text-sm">
                      {'★'.repeat(clampStars(safeAvg(reviews)))}
                    </span>
                    <span className="text-sm font-bold text-temu-black">
                      {safeAvg(reviews).toFixed(1)}
                    </span>
                    <span className="text-xs text-temu-gray-light">
                      ({realTotal} verified rating{realTotal !== 1 ? 's' : ''})
                    </span>
                  </>
                ) : (
                  <span className="text-xs font-bold text-temu-gray-text"><GlassIcon ch="✨" size="xs" /> New in catalog — be the first to review</span>
                )}
              </div>

              <div className="flex items-baseline gap-3 mb-6 flex-wrap">
                <span className="text-3xl font-black text-temu-error">${displayPrice.toFixed(2)}</span>
                {showFromHint && (
                  <span className="text-xs font-bold text-fog-600">From ${retailMin!.toFixed(2)}</span>
                )}
                {safeOriginalPrice > displayPrice && (
                  <>
                    <span className="text-lg text-temu-gray-light line-through">${safeOriginalPrice.toFixed(2)}</span>
                    <span className="bg-temu-black text-white text-xs font-black px-2.5 py-1 rounded-temu-sm">{discountPct}% OFF</span>
                  </>
                )}
              </div>

              {variantEngine.groups.length > 1 && (
                <div className="mb-6">
                  <label className="block text-xs uppercase font-extrabold text-temu-black mb-2">
                    Color: <span className="text-temu-gray-text font-semibold">{selectedGroup?.name}</span>
                    {variantEngine.groups.length > 12 && <span className="text-temu-gray-light font-semibold normal-case"> · {variantEngine.groups.length} colors</span>}
                  </label>
                  <ColorRail
                    groups={variantEngine.groups}
                    selected={selectedGroup?.name}
                    onSelect={setSelectedColorName}
                    variant="desktop"
                  />
                </div>
              )}

              {/* fallback قديم — بلا variants صالحين: دوائر hex كيما قبل (بلا أثر على الـ vid) */}
              {variantEngine.groups.length <= 1 && product.colors && product.colors.length > 0 && (
                <div className="mb-6">
                  <label className="block text-xs uppercase font-extrabold text-temu-black mb-2">
                    Color: <span className="text-temu-gray-text font-semibold">{selectedColorName || product.colors[0]}</span>
                  </label>
                  <div className="flex gap-2.5 flex-wrap">
                    {product.colors.map((col, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedColorName(col)}
                        className={`w-9 h-9 rounded-full transition cursor-pointer border-2 active:scale-90 ${selectedColorName === col ? 'border-temu-orange scale-110 shadow' : 'border-gray-200'}`}
                      >
                        <span style={{ backgroundColor: getColorHex(col) }} className="block w-full h-full rounded-full border border-black/10"></span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {availableSizes.length > 0 && (
                <div className="mb-6">
                  <div className="flex justify-between items-center mb-2">
                    <label className="text-xs uppercase font-extrabold text-temu-black">Size</label>
                    <button type="button" onClick={() => setActiveTab('size')} className="text-xs text-temu-orange font-bold cursor-pointer hover:underline">
                      Size Guide <GlassIcon ch="↗" size="xs" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {availableSizes.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setSelectedSize(sz)}
                        className={`h-11 px-4 rounded-temu-sm font-bold text-xs transition cursor-pointer border-2 active:scale-95 ${effectiveSize === sz ? 'border-temu-orange bg-temu-orange text-white' : 'border-gray-200 text-temu-black hover:border-gray-400 bg-white'}`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* CTA Controls */}
            <div ref={mainCtaRef} className="space-y-4 pt-2 border-t border-gray-200">
              {/* 🩹 TRUST — Flash timer فقط للعرضات الممولة الحقيقية (is_sourced) — لا إلحاح وهمي على كل منتج */}
              {product.is_sourced === true && <CountdownTimer />}
              <DeliveryEstimator productId={product.id} />

              <div className="space-y-2.5 my-6">
                {/* 🩹 P0 مالي: "Bundle Savings" كان خصم وهمي — كيتعرض فالسلة ويختفى فالـ checkout */}
                <label className="block text-xs uppercase font-black text-gray-800 tracking-wider">
                  <GlassIcon i="zap" size="xs" /> Quantity:
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div
                    onClick={() => setQuantity(1)}
                    className={`p-3 rounded-2xl border-2 cursor-pointer transition active:scale-95 flex flex-col justify-between text-left ${
                      quantity === 1
                        ? 'border-[#46648A] bg-fog-50/50 shadow-sm'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex justify-between items-center mb-1">
                      <span className="font-extrabold text-xs text-gray-900">Standard</span>
                      <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${quantity === 1 ? 'border-[#46648A] bg-[#46648A]' : 'border-gray-300'}`}>
                        {quantity === 1 && <span className="w-1.5 h-1.5 bg-white rounded-full"></span>}
                      </span>
                    </div>
                    <span className="text-xs font-bold text-gray-600">Buy 1 Unit</span>
                    <span className="text-sm font-black text-gray-900 mt-1">${safePrice.toFixed(2)}</span>
                  </div>

                  <div
                    onClick={() => setQuantity(2)}
                    className={`relative p-3 rounded-2xl border-2 cursor-pointer transition active:scale-95 flex flex-col justify-between text-left ${
                      quantity === 2
                        ? 'border-[#46648A] bg-fog-50/50 shadow-sm'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex justify-between items-center mb-1">
                      <span className="font-extrabold text-xs text-[#46648A]">Duo</span>
                      <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${quantity === 2 ? 'border-[#46648A] bg-[#46648A]' : 'border-gray-300'}`}>
                        {quantity === 2 && <span className="w-1.5 h-1.5 bg-white rounded-full"></span>}
                      </span>
                    </div>
                    <span className="text-xs font-bold text-gray-600">Buy 2 Units</span>
                    <span className="text-sm font-black text-coral-600 mt-1">${(safePrice * 2).toFixed(2)}</span>
                  </div>

                  <div
                    onClick={() => setQuantity(3)}
                    className={`relative p-3 rounded-2xl border-2 cursor-pointer transition active:scale-95 flex flex-col justify-between text-left ${
                      quantity >= 3
                        ? 'border-[#46648A] bg-fog-50/50 shadow-sm'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex justify-between items-center mb-1">
                      <span className="font-extrabold text-xs text-maroccan-tea-600">Trio</span>
                      <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${quantity >= 3 ? 'border-[#46648A] bg-[#46648A]' : 'border-gray-300'}`}>
                        {quantity >= 3 && <span className="w-1.5 h-1.5 bg-white rounded-full"></span>}
                      </span>
                    </div>
                    <span className="text-xs font-bold text-gray-600">Buy 3 Units</span>
                    <span className="text-sm font-black text-maroccan-tea-600 mt-1">${(safePrice * 3).toFixed(2)}</span>
                  </div>
                </div>
              </div>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={handleAddToCart}
                  className={`flex-1 text-white font-black py-4 px-6 rounded-temu-sm transition flex items-center justify-center gap-3 text-base cursor-pointer active:scale-95 shadow-lg ${
                    mainAdded
                      ? 'bg-maroccan-tea-600 shadow-maroccan-tea-600/20'
                      : 'bg-temu-orange hover:bg-temu-orange-bright shadow-temu-orange/20'
                  }`}
                >
                  {mainAdded ? (
                    <><span><GlassIcon i="check" size="xs" /></span> Added to Cart — View Cart <GlassIcon i="arrowRight" size="xs" /></>
                  ) : (
                    <>Add to Cart</>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleFavorite(product.id)}
                  className={`w-14 h-14 shrink-0 flex items-center justify-center border-2 rounded-temu-sm transition cursor-pointer active:scale-90 ${isCurrentProductFavorited ? 'border-temu-error bg-temu-error text-white' : 'border-temu-gray-border bg-white text-temu-gray-text hover:text-temu-error'}`}
                  aria-label="Save to Wishlist"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill={isCurrentProductFavorited ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"></path></svg>
                </button>
              </div>

              <BuyButton
                product={{
                  id: product.id,
                  title: product.title,
                  name: product.title,
                  price: displayPrice, // 💰 [F106] سعر الفاريانت المختار — السيرفر كيحترم retailPrice على vid مطابق
                  image: mainImageSrc,
                  color: selectedGroup?.name || selectedColorName || '',
                  size: effectiveSize || '',
                  quantity: quantity,
                  vid: matchedVariant?.vid || ''
                }}
              />

              {/* 🩹 TRUST — بلوك "48 shoppers" المحذوف نهائياً (كان purchaseCount عشوائي 18-120 متقلب
                  + Static Avatars من Unsplash) — البديل الحقيقي: sold_count من DB — Backlog */}

              <div className="grid grid-cols-3 gap-2 pt-2 text-[10px] text-temu-gray-text font-semibold border-t border-temu-gray-border-light">
                <div className="flex flex-col items-center gap-1">
                  <GlobeShippingIcon size={18} active />
                  Free Shipping
                </div>
                <div className="flex flex-col items-center gap-1">
                  <ReturnsIcon size={18} active />
                  30-Day Guarantee
                </div>
                <div className="flex flex-col items-center gap-1">
                  <LockIcon size={18} active />
                  Secure Checkout
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Tabbed Specifications */}
        <div className="border-t border-temu-gray-border-light pt-8">
          <div className="flex gap-6 border-b border-temu-gray-border-light mb-6 overflow-x-auto scrollbar-hide">
            {TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`pb-3 text-xs uppercase font-extrabold whitespace-nowrap transition border-b-2 -mb-px cursor-pointer ${activeTab === tab.key ? 'border-temu-orange text-temu-orange' : 'border-transparent text-temu-gray-light hover:text-temu-black'}`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="text-sm text-temu-gray-text leading-relaxed">
            {activeTab === 'details' && (
              <div>{renderDetailBlocks()}</div>
            )}

            {/* 🩹 M#45: "hypoallergenic" = وعد صحي بلا مصدر على منتجات بلا بيانات */}
            {activeTab === 'materials' && (
              <p>{product.material || materialFromDesc || 'Material specifications not provided by the supplier — contact support for details.'}</p>
            )}

            {/* 📏 F#100 — Size & Fit حقيقي: شارت المورد + chips + notes + دليل القياس */}
            {activeTab === 'size' && renderSizeFit()}

            {activeTab === 'shipping' && (
              <div className="space-y-2">
                {/* ⚠️ M#45 backlog (توثيق — قرار المالك): "insured" بلا سند + "24–48h"
                    خاصو يتقاطع مع predictDelivery الحقيقي (shipTruth median) */}
                <p>Worldwide insured delivery. Shipped in 24–48 hours directly via CJ Dropshipping.</p>
                <p className="text-xs text-temu-gray-light">Typical transit time: 7–15 business days depending on destination country.</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════
          🔄 SHARED — FBT + مقترحات + المراجعات (زوج المستويات — كلاسات pd-scope للمراجعات)
          ══════════════════════════════════════════════════════════ */}
      <div className="pd-scope max-w-6xl mx-auto px-4 md:px-8 pb-6 space-y-12">

        {relatedProducts.length > 0 && (
          <FrequentlyBoughtTogether
            currentProduct={product}
            relatedProducts={relatedProducts}
          />
        )}

        {/* You May Also Like */}
        {relatedProducts.length > 0 && (
          <div className="border-t border-temu-gray-border-light pt-10">
            <h2 className="text-lg font-black text-temu-black mb-6">You May Also Like</h2>
            {/* ✨ YMAL-SCROLL (F#38 — طلب المالك 2026-11-08): موبايل = كاروسيل أفقي
                بالسحب (snap + بلا scrollbar + كروت كتبزق من الحواف) — ديسكتوب
                كيبقى نفس الغريد 4 أعمدة ما تبدل والو.
                + F#36-notilt كتطبق هنا (TiltCard كان باقي فالوك — حيدناه). */}
            <div className="-mx-4 px-4 md:mx-0 md:px-0 flex md:grid md:grid-cols-4 gap-3 md:gap-4 overflow-x-auto md:overflow-visible snap-x snap-mandatory md:snap-none pb-2 md:pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [scroll-padding-inline:1rem]">
              {relatedProducts.map((p) => (
                <Link key={p.id} href={`/products/${p.id}`} className="group flex flex-col h-full bg-white border border-temu-gray-border-light rounded-temu-sm overflow-hidden active:scale-95 transition shrink-0 w-[168px] md:w-auto snap-start">
                  <div className="relative aspect-square overflow-hidden bg-gray-50">
                    <img
                      src={IMG.card(p.image_url || p.image || defaultImage)}
                      alt={p.title}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-contain p-2 transition group-hover:scale-105"
                    />
                  </div>
                  <div className="p-3 pt-2 flex flex-col justify-between flex-1">
                    <h3 className="text-xs font-bold text-temu-black line-clamp-2 mb-1 group-hover:text-temu-orange">{p.title}</h3>
                    <p className="text-temu-error font-extrabold text-sm">${parsePrice(p.price).toFixed(2)}</p>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* Customer Reviews — 🩹 TRUST: مراجعات حقيقية فقط (بعد تنضيف 237,627 وهمية) */}
        <div className="border-t border-temu-gray-border-light pt-10">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-lg font-black text-temu-black">Customer Reviews ({realTotal})</h2>
            {reviews.length > 0 && (
              <span className="text-xs font-bold text-temu-green"><GlassIcon i="check" size="xs" /> Verified Purchases</span>
            )}
          </div>

          {/* ⭐ [cj-reviews v2] — فلتر النجوم بعدادات حية (الكل + 5★…1★) */}
          {reviews.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 mb-6">
              <button
                onClick={() => { setStarFilter(0); setVisibleReviews(REVIEWS_PAGE); }}
                className={starFilter === 0
                  ? 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-gradient-to-r from-[#5B7EA6] to-coral-600 text-white shadow-sm transition-all duration-200'
                  : 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-white text-gray-600 border border-gray-200 hover:border-[#5B7EA6]/50 hover:text-[#5B7EA6] transition-all duration-200'}
              >
                All ({realTotal})
              </button>
              {[5, 4, 3, 2, 1].map(s => (
                <button
                  key={s}
                  onClick={() => { setStarFilter(s); setVisibleReviews(REVIEWS_PAGE); }}
                  className={starFilter === s
                    ? 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-gradient-to-r from-[#5B7EA6] to-coral-600 text-white shadow-sm transition-all duration-200'
                    : 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-white text-gray-600 border border-gray-200 hover:border-[#5B7EA6]/50 hover:text-[#5B7EA6] transition-all duration-200'}
                >
                  {s}★ ({starCounts[s]})
                </button>
              ))}
            </div>
          )}

          <div className="md:grid md:grid-cols-2 md:gap-4 mb-8">
            {shownReviews.map((rev) => (
              <div key={rev.id} className="min-w-0">
                {/* 📱 mockup rev — أفاتار دائري fog + نجوم ذهبية + نص 11.5 */}
                <div className="pd-rev md:hidden">
                  <div className="pd-rava">{(rev.author || '?').charAt(0).toUpperCase()}</div>
                  <div className="pd-rmain">
                    <div className="pd-rname">
                      {rev.author}
                      {cleanCountry(rev.country) ? (
                        <span style={{ fontWeight: 500, fontSize: 10.5, color: 'var(--ink-soft)' }}> · {cleanCountry(rev.country)}</span>
                      ) : null}
                    </div>
                    <div className="pd-rstars">{'★'.repeat(clampStars(rev.rating))}</div>
                    <p className="pd-rtext">{rev.content}</p>

                    {rev.images && Array.isArray(rev.images) && rev.images.length > 0 && (
                      <div className="pd-rphotos">
                        {rev.images.map((photoUrl, pIdx) => (
                          <img
                            key={pIdx}
                            src={IMG.thumb(photoUrl)}
                            alt="Buyer proof photo"
                            loading="lazy"
                            className="cursor-pointer transition active:scale-90"
                            title="View photo"
                            onClick={() => {
                              const gi = revPhotoIdx.starts.get(`${rev.id}:${pIdx}`);
                              if (gi !== undefined) setRevLightbox({ photos: revPhotoIdx.list, index: gi });
                            }}
                          />
                        ))}
                      </div>
                    )}

                    <span className="pd-rdate">{fmtDate(rev.created_at)}</span>
                  </div>
                </div>

                {/* 🖥️ الكارت المعتمد — بلا تبدال · F#103: min-w-0+overflow-hidden ضد طيحان النص خارج الحدود */}
                <div className="hidden md:block min-w-0 overflow-hidden p-4 bg-white rounded-2xl border border-gray-200 shadow-sm space-y-2">
                  <div className="flex justify-between items-center gap-2">
                    <span className="font-bold text-xs text-gray-900 truncate">
                      {rev.author}{cleanCountry(rev.country) ? ` (${cleanCountry(rev.country)})` : ' (Verified Buyer)'}
                    </span>
                    <span className="text-butter-up-400 text-xs shrink-0">{'★'.repeat(clampStars(rev.rating))}</span>
                  </div>
                  <p className="text-xs text-gray-600 leading-relaxed break-words">{rev.content}</p>

                  {rev.images && Array.isArray(rev.images) && rev.images.length > 0 && (
                    <div className="flex gap-2 pt-1">
                      {rev.images.map((photoUrl, pIdx) => (
                        <div
                          key={pIdx}
                          className="relative w-14 h-14 rounded-xl overflow-hidden border border-gray-200 bg-gray-50 cursor-pointer hover:scale-105 transition"
                          onClick={() => {
                            const gi = revPhotoIdx.starts.get(`${rev.id}:${pIdx}`);
                            if (gi !== undefined) setRevLightbox({ photos: revPhotoIdx.list, index: gi });
                          }}
                          title="Click to view full photo"
                        >
                          <img
                            src={IMG.thumb(photoUrl)}
                            alt="Buyer proof photo"
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <span className="text-[10px] text-gray-400 block font-mono">
                    {fmtDate(rev.created_at)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* ⭐ [cj-reviews v2] — حالة خاوية للفلتر النشيط */}
          {reviews.length > 0 && filteredReviews.length === 0 && (
            <div className="text-center py-10 mb-8 border border-dashed border-gray-200 rounded-2xl text-sm text-gray-400">
              No reviews with this star rating yet.
            </div>
          )}

          {/* ⭐ [cj-reviews v2] — Load more + العدد المتبقي */}
          {filteredReviews.length > shownReviews.length && (
            <div className="flex flex-col items-center gap-2 mb-8">
              <button
                onClick={() => setVisibleReviews(c => c + REVIEWS_PAGE)}
                className="px-8 py-3 rounded-full text-sm font-black bg-gradient-to-r from-[#5B7EA6] to-coral-600 text-white hover:opacity-90 shadow-[0_4px_14px_rgba(91,126,166,0.3)] transition-all duration-300"
              >
                Load more reviews ({filteredReviews.length - shownReviews.length} more)
              </button>
              {reviewsMeta?.hasMore && (
                <span className="text-[11px] text-gray-400">
                  Showing {reviews.length} of {realTotal} reviews
                </span>
              )}
            </div>
          )}

          <ReviewForm
            productId={product.id}
            onReviewAdded={() => {
              fetch(`${API_BASE_URL}/api/reviews/${product.id}?v2=1`)
                .then(r => r.json())
                .then(data => applyReviewsPayload(data))
                .catch(() => {});
            }}
          />
        </div>

      </div>
      {/* Lightbox Modal */}
      {isLightboxOpen && (
        <div
          className="fixed inset-0 bg-black/95 z-[200] flex flex-col justify-between p-4 sm:p-6 backdrop-blur-md animate-fade-in select-none"
          onClick={() => { setIsLightboxOpen(false); setIsZoomed(false); }}
        >
          <div className="flex justify-between items-center w-full max-w-6xl mx-auto z-20" onClick={e => e.stopPropagation()}>
            <div className="bg-white/10 backdrop-blur-md text-white font-mono text-xs px-3.5 py-1.5 rounded-full border border-white/10 shadow-sm">
              {currentImageIndex + 1} / {galleryImages.length}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsZoomed(!isZoomed)}
                className="bg-white/10 hover:bg-white/20 text-white px-3.5 py-2 rounded-full border border-white/10 transition cursor-pointer text-xs font-bold active:scale-95 flex items-center gap-1.5"
                title={isZoomed ? "Reset Zoom" : "Zoom In (2.5x)"}
              >
                <span><GlassIcon ch="🔍" size="xs" /></span> {isZoomed ? 'Reset (1x)' : 'Zoom (2.5x)'}
              </button>

              <button
                type="button"
                onClick={() => { setIsLightboxOpen(false); setIsZoomed(false); }}
                className="bg-white/20 hover:bg-white/40 text-white w-10 h-10 rounded-full flex items-center justify-center text-lg font-bold transition cursor-pointer active:scale-90"
                aria-label="Close Lightbox"
              >
                <GlassIcon i="x" size="xs" />
              </button>
            </div>
          </div>

          <div
            className="relative flex-1 w-full max-w-5xl mx-auto flex items-center justify-center overflow-hidden my-2"
            onClick={e => e.stopPropagation()}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            <div
              className={`relative w-full h-full flex items-center justify-center transition-transform duration-300 ${
                isZoomed ? 'scale-175 sm:scale-225 cursor-zoom-out' : 'cursor-zoom-in'
              }`}
              onClick={() => setIsZoomed(!isZoomed)}
            >
              <img
                src={IMG.zoom(mainImageSrc)}
                alt={product.title}
                decoding="async"
                className="w-full h-full object-contain"
              />
            </div>

            {galleryImages.length > 1 && !isZoomed && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navImage(-1);
                  }}
                  className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 bg-white/15 hover:bg-white/30 text-white p-3 rounded-full backdrop-blur-md transition active:scale-90 cursor-pointer z-10"
                  aria-label="Previous Photo"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navImage(1); // 🩹 F#98: كان prev - 1 — كينقص بلا حد (بلاغ "-20 / 14")
                  }}
                  className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 bg-white/15 hover:bg-white/30 text-white p-3 rounded-full backdrop-blur-md transition active:scale-90 cursor-pointer z-10"
                  aria-label="Next Photo"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
              </>
            )}
          </div>

          <div className="w-full max-w-xl mx-auto z-20 overflow-x-auto scrollbar-hide py-1" onClick={e => e.stopPropagation()}>
            <div className="flex gap-2 justify-center">
              {galleryImages.map((img, idx) => (
                <div
                  key={idx}
                  onClick={() => { setCurrentImageIndex(idx); setIsZoomed(false); }}
                  className={`relative w-12 h-12 rounded-lg overflow-hidden cursor-pointer border-2 transition shrink-0 ${
                    currentImageIndex === idx ? 'border-temu-orange scale-105 shadow-md' : 'border-white/20 opacity-50 hover:opacity-100'
                  }`}
                >
                  <img
                    src={IMG.thumb(img)}
                    alt="Thumb"
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 📏 F#100 — زوم شارت المقاس الحقيقي: صورة المورد بكامل الدقة (عن فوق الـ lightbox تاع المعرض z-200) */}
      {isChartZoom && sizeFit.chartImg && (
        <div
          className="fixed inset-0 bg-black/95 z-[210] flex flex-col items-center justify-center p-4 sm:p-6 backdrop-blur-md animate-fade-in cursor-zoom-out select-none"
          onClick={() => setIsChartZoom(false)}
        >
          <img
            src={IMG.zoom(sizeFit.chartImg)}
            alt="Supplier size chart — enlarged"
            decoding="async"
            className="max-w-full max-h-[82vh] w-auto h-auto object-contain rounded-xl bg-white shadow-2xl"
          />
          <p className="text-white/70 text-xs mt-4">Supplier size chart — tap anywhere to close</p>
          <button
            type="button"
            onClick={() => setIsChartZoom(false)}
            className="absolute top-4 right-4 bg-white/20 hover:bg-white/40 text-white w-10 h-10 rounded-full flex items-center justify-center text-lg font-bold transition cursor-pointer active:scale-90"
            aria-label="Close size chart"
          >
            <GlassIcon i="x" size="xs" />
          </button>
        </div>
      )}

      {/* 🆕 REVIEWS LIGHTBOX (Task 24) — «صور المشترين ينبثقو في نافذة داخل الموقع
          ونسكرولي بينهم» — كانت كتفتح فتاب جديد (window.open).
          نفس لغة الـ Lightbox تاع المعرض: عداد + أسهم + سوايب + شريط مصغرات */}
      {revLightbox && revLightbox.photos.length > 0 && (
        <div
          className="fixed inset-0 bg-black/95 z-[200] flex flex-col justify-between p-4 sm:p-6 backdrop-blur-md animate-fade-in select-none"
          onClick={() => setRevLightbox(null)}
        >
          <div className="flex justify-between items-center w-full max-w-6xl mx-auto z-20" onClick={e => e.stopPropagation()}>
            <div className="bg-white/10 backdrop-blur-md text-white font-mono text-xs px-3.5 py-1.5 rounded-full border border-white/10 shadow-sm">
              {revLightbox.index + 1} / {revLightbox.photos.length}
            </div>

            <span className="bg-white/10 backdrop-blur-md text-white/80 text-[10px] font-bold px-3 py-1.5 rounded-full border border-white/10 hidden sm:block">
              Buyer photo — Customer Reviews
            </span>

            <button
              type="button"
              onClick={() => setRevLightbox(null)}
              className="bg-white/20 hover:bg-white/40 text-white w-10 h-10 rounded-full flex items-center justify-center text-lg font-bold transition cursor-pointer active:scale-90"
              aria-label="Close Photos"
            >
              <GlassIcon i="x" size="xs" />
            </button>
          </div>

          <div
            className="relative flex-1 w-full max-w-4xl mx-auto flex items-center justify-center overflow-hidden my-2"
            onClick={e => e.stopPropagation()}
            onTouchStart={handleRevTouchStart}
            onTouchEnd={handleRevTouchEnd}
          >
            <img
              key={revLightbox.photos[revLightbox.index]}
              src={revLightbox.photos[revLightbox.index]}
              alt="Buyer proof photo"
              decoding="async"
              className="max-w-full max-h-full object-contain animate-fade-in"
              onClick={e => e.stopPropagation()}
            />

            {revLightbox.photos.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); revNav(-1); }}
                  className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 bg-white/15 hover:bg-white/30 text-white p-3 rounded-full backdrop-blur-md transition active:scale-90 cursor-pointer z-10"
                  aria-label="Previous Buyer Photo"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); revNav(1); }}
                  className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 bg-white/15 hover:bg-white/30 text-white p-3 rounded-full backdrop-blur-md transition active:scale-90 cursor-pointer z-10"
                  aria-label="Next Buyer Photo"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
              </>
            )}
          </div>

          {/* شريط المصغرات — سكرول أفقي، النشطة كتتفرد (نفس أسلوب معرض المنتج) */}
          <div className="w-full max-w-xl mx-auto z-20 overflow-x-auto scrollbar-hide py-1" onClick={e => e.stopPropagation()}>
            <div className="flex gap-2 justify-center">
              {revLightbox.photos.map((p, i) => (
                <div
                  key={i}
                  onClick={() => setRevLightbox({ photos: revLightbox.photos, index: i })}
                  className={`relative w-12 h-12 rounded-lg overflow-hidden cursor-pointer border-2 transition shrink-0 ${
                    i === revLightbox.index ? 'border-temu-orange scale-105 shadow-md' : 'border-white/20 opacity-50 hover:opacity-100'
                  }`}
                >
                  <img src={IMG.thumb(p)} alt="Thumb" loading="lazy" className="w-full h-full object-cover" />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 🩹 TRUST — LivePurchaseNotification محذوف نهائياً (أسماء/مدن "VERIFIED ORDER" وهمية) */}

      {/* 🎨 REPLICA_V4 — Sticky CTA طبق الأصل من المعاينة
          🩹 كان bottom-0 و GlassDock (z-40) كيغطي على نص الأزرار في الموبايل —
          دابا مرفوع فوق الدوك بـ calc(78px + safe-area) مثل #productCta تاع المعاينة
          🩹 Responsive (Task 27): الدوك تخبى في الديسكتوب (md:hidden) — الشريط يهبط لـ bottom-0 */}
      <div
        className={`pd-scope fixed left-0 right-0 z-30 bg-white/95 backdrop-blur-md md:backdrop-blur-xl border-t border-temu-gray-border-light md:shadow-[0_-10px_30px_rgba(23,23,26,0.08)] px-4 pt-3 pb-3 bottom-[calc(78px+env(safe-area-inset-bottom,0px))] md:bottom-0 transition-all duration-300 transform ${
          showStickyBar ? 'translate-y-0 opacity-100 pointer-events-auto' : 'translate-y-6 opacity-0 pointer-events-none'
        }`}
      >
        <div className="max-w-[560px] md:max-w-6xl mx-auto flex items-center gap-3">

          {/* 📱 mockup CTA — المجموع يسار + زر كبير واحد يمين (pd-cta-price من pd.css) */}
          <div className="pd-cta-price md:hidden">
            <small>Total</small>
            <b>${(displayPrice * quantity).toFixed(2)}</b>
          </div>
          <button
            type="button"
            onClick={() => {
              handleAddToCart();
              setStickyAdded(true);
              setTimeout(() => setStickyAdded(false), 1200);
            }}
            className={`flex-1 md:hidden text-white font-black text-[14px] py-3.5 rounded-2xl transition active:scale-[.97] cursor-pointer shadow-[0_10px_22px_rgba(70,100,138,0.32)] bg-linear-to-r from-fog-600 via-fog-500 to-coral-400 flex items-center justify-center gap-2 ${
              stickyAdded ? '!bg-linear-to-r !from-maroccan-tea-600 !via-maroccan-tea-600 !to-maroccan-tea-600' : ''
            }`}
          >
            {stickyAdded ? (
              <span className="flex items-center justify-center gap-1.5"><GlassIcon i="check" size="xs" /> Added</span>
            ) : (
              'Add to Cart'
            )}
          </button>

          {/* ملخص المنتج — ديسكتوب فقط (المعاينة: الموبايل فيه زوز أزرار برك) */}
          <div
            onClick={() => window.scrollTo({ top: 400, behavior: 'smooth' })}
            className="hidden md:flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
            title="Tap to review choices"
          >
            <div className="relative w-12 h-12 rounded-xl bg-fog-50 overflow-hidden border border-temu-gray-border-light shrink-0">
              <img
                src={IMG.thumb(mainImageSrc)}
                alt={product.title}
                loading="lazy"
                className="w-full h-full object-contain p-1"
              />
            </div>

            <div className="min-w-0 pr-1">
              <p className="text-xs font-black text-temu-black truncate">{product.title}</p>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-sm font-black text-coral-600">${displayPrice.toFixed(2)}</span>
                {safeOriginalPrice > displayPrice && (
                  <span className="text-[10px] text-temu-gray-light line-through">${safeOriginalPrice.toFixed(2)}</span>
                )}
              </div>
              <p className="text-[10px] text-temu-gray-text font-semibold truncate">
                {[selectedGroup?.name || selectedColorName, effectiveSize].filter(Boolean).join(' • ')} • Qty: {quantity}
              </p>
            </div>
          </div>

          {/* الزوز أزرار — نفس المعاينة: ghost + primary متدرج */}
          <div className="hidden md:flex items-center gap-2.5 flex-1 md:flex-none">
            <button
              type="button"
              onClick={() => {
                handleAddToCart();
                setStickyAdded(true);
                setTimeout(() => setStickyAdded(false), 1200);
              }}
              className={`flex-1 sm:flex-none font-black text-[13px] uppercase tracking-wide py-3.5 px-5 sm:px-7 rounded-temu-sm transition active:scale-[.97] cursor-pointer whitespace-nowrap ${
                stickyAdded
                  ? 'bg-maroccan-tea-600 text-white shadow-md shadow-maroccan-tea-600/25'
                  : 'bg-fog-100 text-fog-700 hover:bg-fog-200/70'
              }`}
            >
              {stickyAdded ? (
                <span className="flex items-center justify-center gap-1.5"><GlassIcon i="check" size="xs" /> Added</span>
              ) : (
                'Add to Cart'
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                // 🩹 Tenet #31: كاتب واحد للإلحاق — نفس handleAddToCart (مع الحركة fly-to-cart)
                handleAddToCart();
                router.push('/cart');
              }}
              className="flex-1 sm:flex-none bg-linear-to-r from-fog-600 via-fog-500 to-fog-400 text-white font-black text-[13px] uppercase tracking-wide py-3.5 px-5 sm:px-7 rounded-temu-sm shadow-lg shadow-fog-500/40 active:scale-[.97] transition flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <GlassIcon i="zap" size="xs" /> Buy Now • ${(displayPrice * quantity).toFixed(2)}
            </button>
          </div>

        </div>
      </div>
    </main>
  );
}