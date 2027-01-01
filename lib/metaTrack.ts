// 🆕 2027-01-01 [pixel-restore] — metaTrack: أحداث Meta pixel مقاومة للتحميل المتأخر.
// الـ pixel كيتحمّل lazyOnload (بعد hydration) → ViewContent اللي كيطلع فـ mount كيصيب
// window.fbq مازال ماكاينش. هاد الـ helper كيصبر (poll حتى 10 ثواني) ويضرب ملي يوصل.
// المسمّيات ديال content_ids لازم تكون مطابقة لـ retailer_id ديال الكاتالوغ
// 1498892889066767 = D1 product id كسلسلة (نفس فورمات catalog_push_chunked.py).
type MetaParams = Record<string, unknown>;

export function metaTrack(event: string, params: MetaParams, eventId?: string): void {
  if (typeof window === 'undefined') return;
  const w = window as { fbq?: (...args: unknown[]) => void };

  const fire = (): boolean => {
    if (typeof w.fbq === 'function') {
      if (eventId) w.fbq('track', event, params, { eventID: eventId });
      else w.fbq('track', event, params);
      return true;
    }
    return false;
  };

  if (fire()) return;
  let tries = 0;
  const t = setInterval(() => {
    tries += 1;
    if (fire() || tries >= 50) clearInterval(t); // 50 × 200ms = 10s سقف آمن
  }, 200);
}
