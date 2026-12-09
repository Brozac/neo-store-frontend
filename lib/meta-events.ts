'use client';

// lib/meta-events.ts — Meta funnel events (ViewContent / AddToCart / InitiateCheckout)
// ═══════════════════════════════════════════════════════════════════════════
// 2026-12-09 — الإطلاق (فيسبوك أوروبا/أمريكا): كان غير PageView كيطلق من المتصفح
// (layout · lazyOnload). أحداث القمع كانت ناقصة (worklog 9 Dec (12) — «AddToCart/
// ViewContent ماشي مربوطين») — هاد المساعد كيكمّلهم بلا ما يكسر lazyOnload
// (قرار INP متعمد من Task 13):
//   · الحدث قبل ما fbevents.js يوصل (lazyOnload كيتنفذ بعد الـ load) → كيتسجل
//     فـ pending وكيطير أول ما window.fbq يولي موجود (poll 300ms · حد أقصى ~20s).
//     بلا هادشي كان ViewContent/InitiateCheckout كيضيعو (كينطلقو فالـ mount).
//   · بلا pixel فالبناء (ولا adblock) → no-op صامت — عمرو ما يكسر الصفحة.
// العملة USD — نفس CAPI second-shot (capi.rs) + merchant-feed-usd.xml.
// ═══════════════════════════════════════════════════════════════════════════

type MetaPayload = Record<string, unknown>;

const pending: Array<{ name: string; payload?: MetaPayload }> = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let tries = 0;

function flushPending(): boolean {
  const w = window as unknown as { fbq?: (...args: unknown[]) => void };
  if (!w.fbq) return false;
  while (pending.length) {
    const { name, payload } = pending.shift()!;
    try {
      w.fbq('track', name, payload);
    } catch {
      /* observation must never break the page */
    }
  }
  return true;
}

function startFlushLoop(): void {
  if (flushTimer !== null || typeof window === 'undefined') return;
  flushTimer = setInterval(() => {
    tries += 1;
    if (flushPending() || tries > 66) {
      // ~20s ثم نوقف — زائر بلا pixel (adblock) ما كيستنى حتى شي حاجة
      if (flushTimer !== null) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
    }
  }, 300);
}

export function trackMeta(name: string, payload?: MetaPayload): void {
  if (typeof window === 'undefined') return;
  if (!process.env.NEXT_PUBLIC_META_PIXEL_ID) return; // بكسل مفعلش فالبناء
  try {
    const w = window as unknown as { fbq?: (...args: unknown[]) => void };
    if (w.fbq) {
      w.fbq('track', name, payload);
    } else {
      pending.push({ name, payload });
      startFlushLoop();
    }
  } catch {
    /* never break the page */
  }
}

export const META_CURRENCY = 'USD';
