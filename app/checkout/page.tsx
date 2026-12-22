'use client';

import { useState, useEffect, useRef } from 'react';
import { createCheckoutSession } from '../../lib/checkout';
import { useRouter } from 'next/navigation';
import { useCart } from '../context/CartContext';
import { getStoredUtm } from '../components/UtmTracker';
import { trackMeta, META_CURRENCY } from '@/lib/meta-events';
import GlassIcon from '@/components/ui/GlassIcon';

// ═══════════════════════════════════════════════════════════════════
// Crypto-first checkout (تسويق أوروبا/أمريكا 2026-12-09):
// الصفحة كانت قاصرة على Stripe («Proceed to Stripe Checkout») — والـ Stripe
// مطفي حالياً → المسار كان ميت لأي زائر. دابا: كنجيبو البوابات المفعّلة
// من /api/payment/gateways (نفس عقد PaymentModal، fail-closed) وكنعرضو
// الكريبتو (NowPayments) كأول خيار، والكارد غير إلا كان مفعّل فعلاً.
// ═══════════════════════════════════════════════════════════════════

// 🩹 SECURITY-FIX (L1 + NP-A1): نفس الـ whitelist ديال PaymentModal — laclarc
//    + stripe + nowpayments (invoice_url الرسمية) — بلا prefix مفتوح
const PAYMENT_URL_RE =
  /^https:\/\/(checkout\.stripe\.com|hooks\.stripe\.com|([\w-]+\.)?laclarc\.com|([\w-]+\.)?nowpayments\.io)(\/|$|\?|#)/i;

export default function CheckoutPage() {
  const router = useRouter();
  const { cart, cartTotal, finalTotal, wheelDiscount, isMounted, addToCart } = useCart();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState('');
  // null = لسا كنجيبو البوابات · [] = حتى وحدة مفعّلة (fail-closed)
  const [gateways, setGateways] = useState<string[] | null>(null);

  const payableTotal = finalTotal > 0 ? finalTotal : cartTotal;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/payment/gateways');
        const data = await res.json();
        if (!cancelled && Array.isArray(data.enabled)) setGateways(data.enabled);
        else if (!cancelled) setGateways([]); // 🩹 L7 fail-closed
      } catch {
        if (!cancelled) setGateways([]); // 🩹 L7 fail-closed — بلا بوابات وهمية
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ── [mc-checkout-link-v1] Google Merchant Center «Cart or checkout page URL» ──
  // MC كيصيفط الزوار لـ: /checkout?item_id={id} — {id} هو g:id ديال الفيد.
  // الزائر كيهبط بلا سلة → كنجيبو المنتوج من /api/products/by-ids (منتج حي برك،
  // stock_status=1) وكنزيدوه للسلة أوتوماتيكياً → كيكمل الدفع عادي.
  // من بعد كنقّيو الـ query باش الـ refresh ما يزيدش للسلة مرّة ثانية،
  // وguard بـ sessionStorage ضد الديبل-أد فنفس الجلسة. fail-soft: إلا شي
  // حاجز فشلات، الكاتيكاوت كيبقى خدام عادي — الديب-لينك ماشي حرج.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const raw = q.get('item_id') || q.get('id') || '';
    const pid = parseInt(String(raw).trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) return;
    const stripQuery = () =>
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    let cancelled = false;
    const sessKey = `mc-link-added-${pid}`;
    try {
      if (sessionStorage.getItem(sessKey)) { stripQuery(); return; } // ديك الجلسة تزاد ديجا
    } catch { /* sessionStorage مقفول — كنكملو عادي */ }
    (async () => {
      try {
        const res = await fetch(`/api/products/by-ids?ids=${pid}`);
        const rows = await res.json();
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!cancelled && row && Number(row.id) === pid) {
          addToCart({
            id: row.id,
            title: row.title,
            price: Number(row.price) || 0,
            quantity: 1,
            image: row.image_url || '/placeholder.jpg',
            image_url: row.image_url || '/placeholder.jpg',
            vid: ''
          }, 1);
          try { sessionStorage.setItem(sessKey, '1'); } catch { /* بلا جلسة — ما مشكلش */ }
        }
      } catch {
        // fail-soft — deep-link ما كيحبسش الكاتيكاوت
      } finally {
        if (!cancelled) stripQuery();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 🆕 2026-12-09 — Meta InitiateCheckout (قمع الإعلانات أوروبا/أمريكا) —
  // مرة وحدة لكل زيارة للـ checkout (ref guard)، قيمة السلة قبل الخصومات
  const metaCheckoutFired = useRef(false);
  useEffect(() => {
    if (!isMounted || metaCheckoutFired.current || cart.length === 0) return;
    metaCheckoutFired.current = true;
    trackMeta('InitiateCheckout', {
      content_ids: cart.map(i => String(i.vid || i.id)),
      content_type: 'product',
      num_items: cart.reduce((c, i) => c + (Number(i.quantity) || 1), 0),
      value: Math.round(cartTotal * 100) / 100,
      currency: META_CURRENCY,
    });
  }, [isMounted, cart, cartTotal]);

  const prepareItems = () =>
    cart.map(item => ({
      id: item.id,
      title: item.displayTitle || item.title || item.name || 'Product',
      price: Number(item.price),
      image_url: item.displayImage || item.image_url || item.image || '',
      quantity: item.quantity,
      vid: item.vid || null
    }));

  // كارد (Stripe) — نفس المسار الملك الوحيد السابق
  const handleStripeCheckout = async () => {
    if (cart.length === 0) return;
    setLoading('stripe');
    setError('');

    try {
      const url = await createCheckoutSession(
        prepareItems(),
        {
          // 🩹 SECURITY-FIX (F-H1): الجلسة عبر كوكي httpOnly — بلا توكن من localStorage
          wheelDiscount: wheelDiscount || 0,
          utm: getStoredUtm(),
        }
      );

      if (!url) throw new Error('No checkout URL returned from payment server.');
      if (!PAYMENT_URL_RE.test(url)) throw new Error('Invalid payment redirect URL.');
      window.location.href = url;
      // 🔒 no finally — success keeps button locked until redirect
    } catch (err: any) {
      console.error('Checkout Error:', err);
      setError(err.message || 'An error occurred during checkout. Please try again.');
      setLoading(null);
    }
  };

  // الكريبتو (NowPayments) — نفس عقد PaymentModal: {url, orderNumber}
  const handleCryptoCheckout = async () => {
    if (cart.length === 0) return;
    setLoading('crypto');
    setError('');

    try {
      const res = await fetch('/api/payment/crypto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include', // 🩹 F-H1: كوكي الجلسة httpOnly
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          items: prepareItems(),
          totalAmount: payableTotal, // استرشادي — الخادم كيحسب من جديد
          origin: window.location.origin,
          couponCode: null,
          utm: getStoredUtm(),
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Failed to initiate crypto payment.');
      }
      if (!PAYMENT_URL_RE.test(String(data.url))) {
        throw new Error('Invalid payment redirect URL.');
      }
      window.location.href = data.url;
      // 🔒 no finally — success keeps button locked until redirect
    } catch (err: any) {
      console.error('Crypto Checkout Error:', err);
      setError(err.message || 'An error occurred during checkout. Please try again.');
      setLoading(null);
    }
  };

  if (!isMounted) {
    return (
      <div className="min-h-screen bg-temu-offwhite flex justify-center items-center">
        <div className="w-8 h-8 border-4 border-temu-orange border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (cart.length === 0) {
    return (
      <div className="min-h-screen bg-temu-offwhite flex flex-col justify-center items-center p-6 pb-32 md:pb-6 text-center">
        <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shadow-sm mb-4 text-2xl">
          <GlassIcon ch="🛒" size="xs" />
        </div>
        <h1 className="text-2xl font-extrabold text-temu-black mb-2">Your Cart is Empty</h1>
        <p className="text-temu-gray-light text-sm mb-6">Discover trending deals with worldwide shipping</p>
        <button 
          onClick={() => router.push('/')} 
          className="bg-temu-orange hover:bg-temu-orange-bright text-white px-8 py-3.5 rounded-temu-sm font-extrabold cursor-pointer active:scale-95 transition shadow-md"
        >
          Explore Trending Deals
        </button>
      </div>
    );
  }

  const gatewaysLoaded = gateways !== null;
  const cryptoEnabled = !!gateways?.includes('crypto');
  const stripeEnabled = !!gateways?.includes('stripe');
  const noGateways = gatewaysLoaded && !cryptoEnabled && !stripeEnabled;

  return (
    <main className="min-h-screen bg-temu-offwhite p-6 pb-32 font-sans">
      <div className="max-w-md mx-auto">
        
        {/* Navigation */}
        <button 
          onClick={() => router.back()} 
          className="flex items-center gap-2 text-temu-orange font-bold mb-6 cursor-pointer active:scale-95 transition w-fit text-sm"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
          Back to Shopping Cart
        </button>
        
        <h1 className="text-2xl font-black text-temu-black mb-6">Secure Checkout</h1>

        {error && (
          <div className="bg-red-50 border border-red-200 text-temu-error p-4 rounded-temu-sm mb-6 text-sm font-medium">
            <GlassIcon ch="⚠️" size="xs" /> {error}
          </div>
        )}

        {/* Order Summary */}
        <div className="bg-white p-6 rounded-temu-sm border border-temu-gray-border-light shadow-sm mb-6 space-y-4">
          <h2 className="font-extrabold text-temu-black text-base border-b border-temu-gray-border-light pb-3">
            Order Review ({cart.reduce((c, i) => c + i.quantity, 0)} items)
          </h2>

          <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
            {cart.map((item, idx) => (
              <div key={idx} className="flex justify-between items-center text-sm border-b border-gray-100 pb-2">
                <div className="flex items-center gap-3 min-w-0 pr-2">
                  <img 
                    src={item.displayImage || item.image_url || item.image || '/placeholder.jpg'} 
                    alt={item.displayTitle || item.name || 'Product'} 
                    className="w-10 h-10 rounded object-cover bg-gray-100 shrink-0" 
                  />
                  <div className="truncate">
                    <p className="font-bold text-temu-black truncate text-xs">
                      {item.displayTitle || item.name}
                    </p>
                    <p className="text-[11px] text-temu-gray-light">
                      Qty: {item.quantity} {item.color && `&bull; ${item.color}`} {item.size && `&bull; ${item.size}`}
                    </p>
                  </div>
                </div>
                <span className="font-black text-temu-black text-sm shrink-0">
                  ${(Number(item.price) * item.quantity).toFixed(2)}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-2 space-y-1.5 text-xs text-temu-gray-text">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span className="font-bold text-temu-black">${cartTotal.toFixed(2)}</span>
            </div>

            {wheelDiscount > 0 && (
              <div className="flex justify-between text-temu-green font-bold">
                <span>Lucky Spin Discount ({wheelDiscount}%):</span>
                <span>-${((cartTotal * wheelDiscount) / 100).toFixed(2)}</span>
              </div>
            )}

            <div className="flex justify-between">
              <span>Worldwide Shipping:</span>
              <span className="text-temu-green font-bold uppercase">Free Worldwide</span>
            </div>

            <div className="flex justify-between items-center pt-3 border-t border-temu-gray-border-light text-base">
              <span className="font-extrabold text-temu-black">Total to Pay:</span>
              <span className="text-2xl font-black text-fog-600">${payableTotal.toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Payment Execution — gateway-aware (crypto-first) */}
        <div className="bg-white p-6 rounded-temu-sm border border-temu-gray-border-light shadow-sm">
          {!gatewaysLoaded ? (
            <div className="w-full bg-gray-50 border border-temu-gray-border-light rounded-temu-sm p-4 flex justify-center items-center">
              <div className="w-5 h-5 border-2 border-temu-orange border-t-transparent rounded-full animate-spin"></div>
            </div>
          ) : noGateways ? (
            <div className="bg-butter-up-50 text-butter-up-700 p-4 rounded-temu-sm text-xs font-bold text-center">
              No payment method is available at the moment. Please try again later.
            </div>
          ) : (
            <div className="space-y-3">
              {cryptoEnabled && (
                <button 
                  onClick={handleCryptoCheckout} 
                  disabled={loading !== null}
                  className="w-full bg-maroccan-tea-600 hover:bg-maroccan-tea-700 text-white font-extrabold p-4 rounded-temu-sm transition flex flex-col justify-center items-center cursor-pointer disabled:opacity-50 active:scale-95 shadow-lg text-base"
                >
                  {loading === 'crypto' ? (
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  ) : (
                    <>
                      <span>Pay with Crypto — ${payableTotal.toFixed(2)}</span>
                      <span className="text-[11px] font-bold opacity-90 mt-0.5 normal-case">
                        Bitcoin &middot; Ethereum &middot; USDT &amp; 300+ coins (NowPayments)
                      </span>
                    </>
                  )}
                </button>
              )}

              {stripeEnabled && (
                <button 
                  onClick={handleStripeCheckout} 
                  disabled={loading !== null}
                  className="w-full bg-temu-orange hover:bg-temu-orange-bright text-white font-extrabold p-4 rounded-temu-sm transition flex justify-center items-center cursor-pointer disabled:opacity-50 active:scale-95 shadow-lg gap-2 text-base"
                >
                  {loading === 'stripe' ? (
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  ) : (
                    `Pay with Card — $${payableTotal.toFixed(2)}`
                  )}
                </button>
              )}
            </div>
          )}

          <div className="pt-6 mt-6 border-t border-temu-gray-border-light text-center space-y-3">
            <div className="flex items-center justify-center gap-2 text-temu-green text-xs font-bold">
              <span><GlassIcon ch="🔒" size="xs" /></span>
              <span>256-Bit Bank-Grade Encrypted Transaction</span>
            </div>
            <p className="text-[11px] text-temu-gray-light leading-relaxed">
              Orders are backed by our 100% Satisfaction Guarantee and dispatched automatically via official CJ Dropshipping logistics.
            </p>
          </div>
        </div>

      </div>
    </main>
  );
}
