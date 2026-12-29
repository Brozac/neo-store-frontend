'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useCart } from '../context/CartContext';
import { getStoredUtm } from './UtmTracker'; // ✨ استيراد دالة التتبع
import GlassIcon from '@/components/ui/GlassIcon';
import CryptoCoinsIcon from '@/components/ui/CryptoCoinsIcon'; // [coin-trio-v1] ثلاثية USDT/USDC/BTC بدل الجوهرة
import { isZipRequired, isStateRequired, ZIP_PATTERN } from '@/lib/geo-rules'; // CJ-aligned: zip/state إجباريين حسب البلد

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  cartItems: any[];
  totalAmount: number;
  couponCode?: string;
}

const ALL_GATEWAYS = ['stripe', 'crypto', 'baridimob', 'zelle']; // F#68: Paysera تحيدت نهائياً · F118: Zelle (USA)

export default function PaymentModal({ isOpen, onClose, cartItems, totalAmount, couponCode }: PaymentModalProps) {
  const router = useRouter();
  const { clearCart, finalTotal } = useCart();

  const [loadingGateway, setLoadingGateway] = useState<string | null>(null);
  const [error, setError] = useState('');

  const [manualPayment, setManualPayment] = useState(false);
  const [cryptoForm, setCryptoForm] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptUploaded, setReceiptUploaded] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerCity, setCustomerCity] = useState('');
  const [customerState, setCustomerState] = useState('');
  const [customerZip, setCustomerZip] = useState('');
  const [customerCountry, setCustomerCountry] = useState('');
  const [countries, setCountries] = useState<{ code: string; name: string }[]>([]);
  const [copied, setCopied] = useState(false);
  const [copiedZelle, setCopiedZelle] = useState(false);
  // 🆕 F118 (2026-12-29) — Zelle للمجتمع الأمريكي: نفس الأنبوب المانيوال، شاشة أمريكية بالدولار
  const [zelleForm, setZelleForm] = useState(false);
  const [paidVia, setPaidVia] = useState<'baridimob' | 'zelle' | null>(null);

  const [enabledGateways, setEnabledGateways] = useState<string[]>(ALL_GATEWAYS);
  const [gatewaysLoaded, setGatewaysLoaded] = useState(false);

  // 🔧 F107 — نسبية: gateways + create-checkout-session من الـ Worker.
  // crypto/manual كيمشيو عبر /api/payment/[method] (proxy → 501 واضح إلا Render واقف)
  const API_BASE_URL = '';

  const EXCHANGE_RATE = Number(process.env.NEXT_PUBLIC_USD_TO_DZD_RATE) || 255;
  const effectiveTotal = finalTotal > 0 ? finalTotal : totalAmount;
  const totalAmountDZD = Math.round(effectiveTotal * EXCHANGE_RATE);

  // 🆕 F118 — حساب Zelle الرسمي (متغير بناء NEXT_PUBLIC_ZELLE_HANDLE —
  // الدومين support@laclarc.com افتراضي مؤقت حتى يثبت المالك الحساب النهائي)
  const ZELLE_HANDLE = process.env.NEXT_PUBLIC_ZELLE_HANDLE || 'support@laclarc.com';

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/payment/gateways`);
        const data = await res.json();
        if (!cancelled && Array.isArray(data.enabled)) {
          setEnabledGateways(data.enabled);
        } else if (!cancelled) {
          setEnabledGateways([]); // 🩹 SECURITY-FIX (L7): fail-closed — رد غير متوقع = بلا بوابات
        }
      } catch {
        // 🩹 SECURITY-FIX (L7): كان fail-open (كل البوابات عند فشل الجلب)
        //   → الواجهة تعرض طرق دفع لا تعمل. توّا fail-closed: بلا بوابات.
        if (!cancelled) setEnabledGateways([]);
      } finally {
        if (!cancelled) setGatewaysLoaded(true);
      }
    })();

    return () => { cancelled = true; };
  }, [isOpen, API_BASE_URL]);

  if (!isOpen) return null;

  const isEnabled = (key: string) => enabledGateways.includes(key);
  const noGatewaysAvailable = gatewaysLoaded && enabledGateways.length === 0;

  // 🩹 TRUST FIX — routing map: البوابات الديناميكية → المسارات الصحيحة
  //    stripe → /api/create-checkout-session (المسار الملك الوحيد — limiter + cancel-atomic + masked errors)
  //    F#68: Paysera تحيدت نهائياً — crypto → /api/payment/{method} (كما هي)
  const PAYMENT_ROUTES: Record<string, string> = {
    stripe: '/api/create-checkout-session',
    crypto: '/api/payment/crypto',
  };

  const handlePayment = async (method: string) => {
    setLoadingGateway(method);
    setError('');

    try {
      // 🩹 SECURITY-FIX (F-H1): الجلسة عبر كوكي httpOnly — بلا توكن من localStorage
      const headers: HeadersInit = { 'Content-Type': 'application/json' };

      const utmData = getStoredUtm(); // ✨ جلب مصدر الإعلان

      const route = PAYMENT_ROUTES[method] || `/api/payment/${method}`;
      const res = await fetch(`${API_BASE_URL}${route}`, {
        method: 'POST',
        headers,
        credentials: 'include', // 🩹 F-H1: كوكي الجلسة (اختياري للخادم — يعرّف المستخدم)
        body: JSON.stringify({
          items: cartItems,
          totalAmount: effectiveTotal, // استرشادي — الخادم يعيد الحساب (authoritativeDZD/prepareSecureItems)
          origin: window.location.origin,
          couponCode: couponCode || null,
          utm: utmData // ✨ تمرير كائن UTM للبوابة
        })
      });
      const data = await res.json();

      if (data.url) {
        // 🩹 SECURITY-FIX (L1 + NP-A1): تحقق وجهة redirect قبل التنقل (دفاع بعمق — sink مغذى من رد الخادم)
        //    NP-A1: زدنا nowpayments.io — invoice_url ديال NowPayments الرسمية https://nowpayments.io/payment/?iid=...
        //    (البوابة الكريبتو كانت مريقلة فالسيرفر ولكن الزبون كيتصد "Invalid payment redirect URL.")
        //    + anchor بعد الدومين باش laclarc.com.evil.com ما تدوزش (القديم كان كيجيز أي prefix)
        if (!/^https:\/\/(checkout\.stripe\.com|hooks\.stripe\.com|([\w-]+\.)?laclarc\.com|([\w-]+\.)?nowpayments\.io)(\/|$|\?|#)/i.test(String(data.url))) {
          setError('Invalid payment redirect URL.');
          return;
        }
        // (last_order_number محذوف — audit 2026-12-08: مكتوب بلا قارئ)
        window.location.href = data.url;
      } else {
        setError(data.error || `Failed to initiate ${method} payment.`);
      }
    } catch {
      setError('Server connection error. Please try again.');
    } finally {
      setLoadingGateway(null);
    }
  };

  // ✋ audit 2026-12-11 — الكريبتو عبر الفورم (v2): الطلب كان كيتصنع بلا أي
  //    معلومات زبون → 'Pending Crypto' بلا عنوان → كاع الطلبات كيتوقفو فـ manual
  //    بعد الدفع. دابا الفورم كيجمع (اسم/هاتف/إيميل/عنوان/بلد ISO) قبل الفاتورة
  //    → الحجز آلي كامل عند التأكيد — زيرو تدخل يدوي.
  const openCryptoForm = async () => {
    setCryptoForm(true);
    setError('');
    if (countries.length === 0) {
      try {
        const res = await fetch(`${API_BASE_URL}/api/payment/crypto/countries`);
        const data = await res.json();
        if (Array.isArray(data.countries)) setCountries(data.countries);
      } catch { /* الفورم يشتغل — الباكند كيصحح البلد */ }
    }
  };

  const handleCryptoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerCountry) {
      setError('Please select your country.');
      return;
    }
    // CJ-aligned — zip/state إجباريين حسب البلد (geo-rules) + تحقق خفيف قبل الفاتورة:
    // الفشل هنا = رسالة واضحة للزبون، ماشي طلب ميت فالمانوال بعد ما يخرج الفلوس.
    const countryName = countries.find((c) => c.code === customerCountry)?.name || 'your country';
    if (isStateRequired(customerCountry) && !customerState.trim()) {
      setError(`State / Province is required for shipping to ${countryName}.`);
      return;
    }
    if (isZipRequired(customerCountry) && !customerZip.trim()) {
      setError(`ZIP / Postal code is required for shipping to ${countryName}.`);
      return;
    }
    if (customerZip.trim() && !ZIP_PATTERN.test(customerZip.trim())) {
      setError('Please enter a valid ZIP / postal code (letters, numbers, spaces or hyphens).');
      return;
    }
    if (customerPhone.replace(/\D/g, '').length < 7) {
      setError('Please enter a valid phone number (with country code).');
      return;
    }
    setLoadingGateway('crypto');
    setError('');

    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
      const headers: HeadersInit = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const utmData = getStoredUtm();

      const res = await fetch(`${API_BASE_URL}/api/payment/crypto`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          items: cartItems,
          totalAmount: effectiveTotal,
          origin: window.location.origin,
          couponCode: couponCode || null,
          utm: utmData,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerEmail: customerEmail.trim(),
          customerAddress: customerAddress.trim(),
          customerCity: customerCity.trim(),
          customerState: customerState.trim(),
          customerZip: customerZip.trim(),
          customerCountry: customerCountry,
        })
      });
      const data = await res.json();

      if (data.url) {
        if (data.orderNumber) sessionStorage.setItem('last_order_number', data.orderNumber);
        window.location.href = data.url;
      } else {
        setError(data.error || 'Failed to initiate crypto payment.');
        setLoadingGateway(null);
      }
    } catch {
      setError('Server connection error. Please try again.');
      setLoadingGateway(null);
    }
  };

  const handleBaridiMobSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!receiptFile) {
      setError('يرجى رفع صورة إيصال التحويل البنكي.');
      return;
    }

    setLoadingGateway('baridimob');
    setError('');

    const shippingData = {
      line1: customerAddress.trim(),
      city: customerCity.trim(),
      state: customerState.trim(),
      postal_code: customerZip.trim(),
      country: 'DZ'
    };

    try {
      const utmData = getStoredUtm(); // ✨ جلب مصدر الإعلان لبريدي موب

      const formData = new FormData();
      formData.append('receipt', receiptFile);
      formData.append('totalAmount', String(totalAmountDZD));
      formData.append('items', JSON.stringify(cartItems));
      formData.append('couponCode', couponCode || '');
      formData.append('utm', JSON.stringify(utmData)); // ✨ توثيق إعلان بريدي موب

      formData.append('customerName', customerName.trim());
      formData.append('customerPhone', customerPhone.trim());
      formData.append('customerEmail', customerEmail.trim());
      formData.append('customerAddress', JSON.stringify(shippingData));

      const res = await fetch(`${API_BASE_URL}/api/payment/manual`, {
        method: 'POST',
        credentials: 'include', // 🩹 F-H1: كوكي الجلسة (اختياري — يربط الطلب بالحساب)
        body: formData
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setPaidVia('baridimob');
        setReceiptUploaded(true);
        clearCart();
      } else {
        setError(data.error || 'Failed to submit receipt verification.');
      }
    } catch {
      setError('Server connection error.');
    } finally {
      setLoadingGateway(null);
    }
  };

  // 🆕 F118 — Zelle (USA) submit: نفس endpoint المانيوال مع method=zelle —
  // السوم بالدولار (استرشادي، السيرفر كيعيد الحساب من D1)، البلد US إجباري، إيصال إجباري.
  const handleZelleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!receiptFile) {
      setError('Please upload your Zelle payment confirmation screenshot.');
      return;
    }
    if (customerPhone.replace(/\D/g, '').length < 7) {
      setError('Please enter a valid phone number.');
      return;
    }
    if (!customerState.trim() || !customerZip.trim()) {
      setError('State and ZIP code are required for US shipping.');
      return;
    }

    setLoadingGateway('zelle');
    setError('');

    const shippingData = {
      line1: customerAddress.trim(),
      city: customerCity.trim(),
      state: customerState.trim(),
      postal_code: customerZip.trim(),
      country: 'US' // Zelle = USA فقط (شبكة بنكية أمريكية)
    };

    try {
      const utmData = getStoredUtm(); // ✨ توثيق مصدر الإعلان لـ Zelle

      const formData = new FormData();
      formData.append('method', 'zelle');
      formData.append('receipt', receiptFile);
      formData.append('totalAmount', effectiveTotal.toFixed(2));
      formData.append('items', JSON.stringify(cartItems));
      formData.append('couponCode', couponCode || '');
      formData.append('utm', JSON.stringify(utmData));

      formData.append('customerName', customerName.trim());
      formData.append('customerPhone', customerPhone.trim());
      formData.append('customerEmail', customerEmail.trim());
      formData.append('customerAddress', JSON.stringify(shippingData));

      const res = await fetch(`${API_BASE_URL}/api/payment/manual`, {
        method: 'POST',
        credentials: 'include', // 🩹 F-H1: كوكي الجلسة (اختياري — يربط الطلب بالحساب)
        body: formData
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setPaidVia('zelle');
        setReceiptUploaded(true);
        clearCart();
      } else {
        setError(data.error || 'Failed to submit your Zelle payment confirmation.');
      }
    } catch {
      setError('Server connection error.');
    } finally {
      setLoadingGateway(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div className="bg-white rounded-temu-sm max-w-md w-full p-6 shadow-2xl max-h-[90vh] overflow-y-auto scrollbar-hide" onClick={(e) => e.stopPropagation()}>

        {!manualPayment && !cryptoForm && !zelleForm ? (
          <>
            <div className="flex justify-between items-center mb-6">
              <div>
                <h2 className="text-lg font-black text-temu-black">How do you want to pay?</h2>
                <p className="text-xs text-temu-gray-light">Instant automated fulfillment upon confirmation</p>
              </div>
              <button onClick={onClose} className="text-temu-gray-light hover:text-temu-black p-1 text-sm font-bold"><GlassIcon i="x" size="xs" /></button>
            </div>

            {error && <div className="bg-red-50 text-temu-error p-3 rounded-temu-sm mb-4 text-xs font-bold text-center">{error}</div>}

            {noGatewaysAvailable ? (
              <div className="bg-butter-up-50 text-butter-up-700 p-4 rounded-temu-sm text-xs font-bold text-center">
                No payment method is available at the moment. Please try again later.
              </div>
            ) : (
              <div className="space-y-3">
                {/* Crypto-first (تسويق أوروبا/أمريكا 2026-12-09): الكريبتو هو البوابة
                    الرئيسية — كتبان أول وحدة بتمييز بصري، والباقي تحت */}
                {isEnabled('crypto') && (
                  <button
                    onClick={openCryptoForm}
                    disabled={loadingGateway !== null}
                    className="relative w-full flex items-center justify-between p-4 border-2 border-maroccan-tea-500 bg-maroccan-tea-50/60 rounded-temu-sm hover:border-maroccan-tea-600 transition cursor-pointer active:scale-95 text-left shadow-sm"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-maroccan-tea-500/15 rounded-xl flex items-center justify-center">
                        <CryptoCoinsIcon coin={15} />
                      </div>
                      <div>
                        <span className="font-extrabold text-temu-black text-sm block">
                          Pay with Crypto
                          <span className="ml-2 align-middle inline-block px-1.5 py-0.5 rounded-full bg-maroccan-tea-500 text-white text-[9px] font-black uppercase tracking-wide">Popular</span>
                        </span>
                        <span className="text-[11px] text-temu-gray-light block">
                          Bitcoin &middot; Ethereum &middot; USDT <span className="font-bold text-maroccan-tea-600">&amp; 300+ coins</span>
                        </span>
                        <span className="text-[10px] text-maroccan-tea-600 font-bold flex items-center gap-1 mt-0.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-maroccan-tea-500"></span>
                          Instant &bull; Card-free &bull; No volatility (USDT / USDC)
                        </span>
                      </div>
                    </div>
                    {loadingGateway === 'crypto' ? (
                      <div className="w-4 h-4 border-2 border-temu-orange border-t-transparent rounded-full animate-spin"></div>
                    ) : (
                      <span className="text-xs text-maroccan-tea-600 font-bold">&rarr;</span>
                    )}
                  </button>
                )}

                {isEnabled('zelle') && (
                  <button
                    onClick={() => { setZelleForm(true); setError(''); }}
                    disabled={loadingGateway !== null}
                    className="w-full flex items-center justify-between p-4 border-2 border-[#7D3C98]/30 bg-[#7D3C98]/5 rounded-temu-sm hover:border-[#7D3C98] transition cursor-pointer active:scale-95 text-left"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#7D3C98]/10 rounded-xl flex items-center justify-center font-black text-lg">
                        🇺🇸
                      </div>
                      <div>
                        <span className="font-extrabold text-temu-black text-sm block">Zelle — US Bank Transfer</span>
                        <span className="text-[11px] text-temu-gray-light block">Send from your banking app &middot; Free &amp; instant</span>
                        <span className="text-[10px] text-[#7D3C98] font-bold flex items-center gap-1 mt-0.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#7D3C98]"></span>
                          For US customers &bull; No card needed
                        </span>
                      </div>
                    </div>
                    <span className="text-xs text-[#7D3C98] font-bold">&rarr;</span>
                  </button>
                )}

                {isEnabled('stripe') && (
                  <button
                    onClick={() => handlePayment('stripe')}
                    disabled={loadingGateway !== null}
                    className="w-full flex items-center justify-between p-4 border-2 border-temu-gray-border-light rounded-temu-sm hover:border-temu-orange transition cursor-pointer active:scale-95 text-left"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#635BFF]/10 text-[#635BFF] rounded-xl flex items-center justify-center font-black text-xs">
                        <GlassIcon ch="💳" size="xs" />
                      </div>
                      <div>
                        <span className="font-extrabold text-temu-black text-sm block">Credit &amp; Debit Cards</span>
                        <span className="text-[11px] text-temu-gray-light">Visa, MasterCard, Apple Pay (Stripe)</span>
                      </div>
                    </div>
                    {loadingGateway === 'stripe' ? <div className="w-4 h-4 border-2 border-temu-orange border-t-transparent rounded-full animate-spin"></div> : <span className="text-xs text-temu-orange font-bold">&rarr;</span>}
                  </button>
                )}

                {isEnabled('baridimob') && (
                  <button
                    onClick={() => setManualPayment(true)}
                    disabled={loadingGateway !== null}
                    className="w-full flex items-center justify-between p-4 border-2 border-maroccan-tea-500/30 bg-maroccan-tea-50/20 rounded-temu-sm hover:border-maroccan-tea-500 transition cursor-pointer active:scale-95 text-left"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-maroccan-tea-600/10 text-maroccan-tea-600 rounded-xl flex items-center justify-center font-black text-lg">
                        🇩🇿
                      </div>
                      <div>
                        <span className="font-extrabold text-temu-black text-sm block">BaridiMob / CCP</span>
                        <span className="text-[11px] text-maroccan-tea-700 font-bold">الدفع عبر تطبيق بريدي موب (الجزائر)</span>
                      </div>
                    </div>
                    <span className="text-xs text-maroccan-tea-600 font-bold">&rarr;</span>
                  </button>
                )}
              </div>
            )}
          </>
        ) : cryptoForm ? (
          <form onSubmit={handleCryptoSubmit} className="space-y-3">
            <button
              type="button"
              onClick={() => { setCryptoForm(false); setError(''); }}
              className="text-maroccan-tea-600 font-bold text-xs mb-1 flex items-center gap-1 cursor-pointer active:scale-95 transition"
            >
              &larr; Back to Payment Gateways
            </button>
            <div className="flex items-center gap-2.5 mb-2">
              <CryptoCoinsIcon coin={26} />
              <div>
                <h2 className="text-lg font-black text-temu-black">Pay with Crypto</h2>
                <p className="text-[11px] text-temu-gray-light">Shipping details — we deliver worldwide</p>
              </div>
            </div>

            <input
              type="text"
              placeholder="Full name *"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              required
              className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
            />

            <div className="grid grid-cols-2 gap-2">
              <input
                type="tel"
                placeholder="Phone (with country code) *"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              />
              <input
                type="email"
                placeholder="Email for tracking *"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              />
            </div>

            <input
              type="text"
              placeholder="Street address, apartment number *"
              value={customerAddress}
              onChange={(e) => setCustomerAddress(e.target.value)}
              required
              className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
            />

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="City *"
                value={customerCity}
                onChange={(e) => setCustomerCity(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              />
              <input
                type="text"
                placeholder={isStateRequired(customerCountry) ? 'State / Province *' : 'State / Province (optional)'}
                value={customerState}
                onChange={(e) => setCustomerState(e.target.value)}
                required={isStateRequired(customerCountry)}
                maxLength={100}
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={customerCountry}
                onChange={(e) => setCustomerCountry(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-3 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              >
                <option value="">Country *</option>
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select>
              <input
                type="text"
                placeholder={isZipRequired(customerCountry) ? 'ZIP / Postal code *' : 'ZIP / Postal code (optional)'}
                value={customerZip}
                onChange={(e) => setCustomerZip(e.target.value)}
                required={isZipRequired(customerCountry)}
                maxLength={16}
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-maroccan-tea-500"
              />
            </div>

            <div className="bg-maroccan-tea-50/50 p-3 rounded-temu-sm border border-maroccan-tea-500/30">
              <p className="text-[11px] text-temu-gray-text leading-relaxed">
                <strong className="text-temu-black">USDT · USDC</strong> (TRC-20 / BEP-20) — you will be redirected to the secure crypto checkout to pay{' '}
                <strong className="text-maroccan-tea-600 font-black">${effectiveTotal.toFixed(2)}</strong>. Your order ships as soon as the payment confirms.
              </p>
            </div>

            {error && <div className="bg-red-50 text-temu-error p-2.5 rounded text-xs font-bold text-center">{error}</div>}

            <button
              type="submit"
              disabled={loadingGateway !== null || countries.length === 0}
              className="w-full bg-maroccan-tea-600 hover:bg-maroccan-tea-700 text-white font-extrabold p-3.5 rounded-temu-sm transition flex justify-center items-center cursor-pointer disabled:opacity-50 active:scale-95 shadow-md text-sm gap-2"
            >
              {loadingGateway === 'crypto' ? (
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
              ) : `Continue to Crypto Payment — $${effectiveTotal.toFixed(2)}`}
            </button>
          </form>
        ) : zelleForm ? (
          <form onSubmit={handleZelleSubmit} className="space-y-3">
            <button
              type="button"
              onClick={() => { setZelleForm(false); setError(''); }}
              className="text-[#7D3C98] font-bold text-xs mb-1 flex items-center gap-1 cursor-pointer active:scale-95 transition"
            >
              &larr; Back to Payment Gateways
            </button>
            <div className="flex items-center gap-2.5 mb-2">
              <span className="text-2xl">🇺🇸</span>
              <div>
                <h2 className="text-lg font-black text-temu-black">Pay with Zelle</h2>
                <p className="text-[11px] text-temu-gray-light">Send from your US banking app — no card needed</p>
              </div>
            </div>

            <input
              type="text"
              placeholder="Full name *"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              required
              className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
            />

            <div className="grid grid-cols-2 gap-2">
              <input
                type="tel"
                placeholder="Phone *"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
              />
              <input
                type="email"
                placeholder="Email for tracking *"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
              />
            </div>

            <input
              type="text"
              placeholder="Street address, apartment number *"
              value={customerAddress}
              onChange={(e) => setCustomerAddress(e.target.value)}
              required
              className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
            />

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="City *"
                value={customerCity}
                onChange={(e) => setCustomerCity(e.target.value)}
                required
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
              />
              <input
                type="text"
                placeholder="State *"
                value={customerState}
                onChange={(e) => setCustomerState(e.target.value)}
                required
                maxLength={100}
                className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
              />
            </div>

            <input
              type="text"
              placeholder="ZIP code *"
              value={customerZip}
              onChange={(e) => setCustomerZip(e.target.value)}
              required
              maxLength={16}
              className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-[#7D3C98]"
            />

            {/* 🆕 F118 — صندوق تعليمات Zelle: المبلغ بالدولار + الحساب + الخطوات */}
            <div className="bg-[#7D3C98]/5 p-4 rounded-temu-sm border border-[#7D3C98]/30">
              <p className="text-xs text-temu-gray-text mb-2">
                Amount to send: <strong className="text-temu-error font-black text-sm">${effectiveTotal.toFixed(2)}</strong>
              </p>

              <div className="flex items-center justify-between bg-white p-2.5 rounded border border-gray-200 gap-2">
                <p dir="ltr" className="font-mono font-bold text-xs select-all text-gray-800 truncate">
                  Zelle to: {ZELLE_HANDLE}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(ZELLE_HANDLE);
                    setCopiedZelle(true);
                    setTimeout(() => setCopiedZelle(false), 2000);
                  }}
                  className={`px-2.5 py-1 rounded text-[11px] font-bold text-white transition shrink-0 ${copiedZelle ? 'bg-emerald-600' : 'bg-[#7D3C98]'}`}
                >
                  {copiedZelle ? 'Copied ✓' : 'Copy'}
                </button>
              </div>

              <ol className="text-[11px] text-temu-gray-text leading-relaxed mt-2.5 space-y-0.5 list-decimal list-inside">
                <li>Open your banking app and choose &laquo;Send money with Zelle&raquo;</li>
                <li>Send <strong className="text-temu-black">${effectiveTotal.toFixed(2)}</strong> to <strong className="text-[#7D3C98]">{ZELLE_HANDLE}</strong></li>
                <li>Upload the payment confirmation screenshot below</li>
              </ol>
            </div>

            <div>
              <label className="block text-xs font-bold text-temu-black mb-1">Payment confirmation screenshot *</label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
                required
                className="w-full text-xs text-gray-500 file:mr-3 file:py-2 file:px-3 file:rounded file:border-0 file:text-xs file:font-bold file:bg-[#7D3C98] file:text-white cursor-pointer"
              />
            </div>

            {error && <div className="bg-red-50 text-temu-error p-2.5 rounded text-xs font-bold text-center">{error}</div>}

            <button
              type="submit"
              disabled={loadingGateway !== null}
              className="w-full bg-[#7D3C98] hover:bg-[#6A2F82] text-white font-extrabold p-3.5 rounded-temu-sm transition flex justify-center items-center cursor-pointer disabled:opacity-50 active:scale-95 shadow-md text-sm gap-2"
            >
              {loadingGateway === 'zelle' ? (
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
              ) : `I've Sent the Payment — Place Order ($${effectiveTotal.toFixed(2)})`}
            </button>
          </form>
        ) : (
          <div>
            <button
              onClick={() => { setManualPayment(false); setError(''); }}
              className="text-temu-orange font-bold text-xs mb-4 flex items-center gap-1 cursor-pointer active:scale-95 transition"
            >
              &larr; Back to Payment Gateways
            </button>

            {!receiptUploaded ? (
              <form onSubmit={handleBaridiMobSubmit} className="space-y-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-2xl">🇩🇿</span>
                  <h2 className="text-lg font-black text-temu-black">تحويل بريدي موب / CCP</h2>
                </div>

                <input
                  type="text"
                  placeholder="الاسم واللقب الكامل *"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  required
                  className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                />

                <input
                  type="tel"
                  placeholder="رقم الهاتف للتواصل (مثال: 0555123456) *"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  required
                  className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                />

                <input
                  type="email"
                  placeholder="البريد الإلكتروني لاستلام التتبع *"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  required
                  className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                />

                <input
                  type="text"
                  placeholder="العنوان التفصيلي (الشارع، رقم المنزل...) *"
                  value={customerAddress}
                  onChange={(e) => setCustomerAddress(e.target.value)}
                  required
                  className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                />

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="البلدية / المدينة *"
                    value={customerCity}
                    onChange={(e) => setCustomerCity(e.target.value)}
                    required
                    className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                  />
                  <input
                    type="text"
                    placeholder="الولاية *"
                    value={customerState}
                    onChange={(e) => setCustomerState(e.target.value)}
                    required
                    className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                  />
                </div>

                <input
                  type="text"
                  placeholder="الرمز البريدي (مثال: 16000) *"
                  value={customerZip}
                  onChange={(e) => setCustomerZip(e.target.value)}
                  required
                  className="w-full bg-temu-offwhite border border-temu-gray-border-light rounded-temu-sm px-4 py-3 text-xs focus:outline-none focus:border-temu-orange"
                />

                <div dir="rtl" className="bg-maroccan-tea-50/50 p-4 rounded-temu-sm border border-maroccan-tea-500/30 text-right">
                  <p className="text-xs text-temu-gray-text mb-2">
                    يرجى تحويل مبلغ <strong className="text-temu-error font-black text-sm">{totalAmountDZD.toLocaleString()} دج</strong> إلى الحساب:
                  </p>

                  <div className="flex items-center justify-between bg-white p-2.5 rounded border border-gray-200 gap-2">
                    <p dir="ltr" className="font-mono font-bold text-xs select-all text-gray-800">
                      RIP: 00799999 00012345678 90
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText('007999990001234567890');
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }}
                      className={`px-2.5 py-1 rounded text-[11px] font-bold text-white transition ${copied ? 'bg-maroccan-tea-600' : 'bg-temu-orange'}`}
                    >
                      {copied ? 'تم النسخ ✓' : 'نسخ'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-temu-black mb-1">رفع صورة إيصال التحويل *</label>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
                    required
                    className="w-full text-xs text-gray-500 file:mr-3 file:py-2 file:px-3 file:rounded file:border-0 file:text-xs file:font-bold file:bg-temu-orange file:text-white cursor-pointer"
                  />
                </div>

                {error && <div className="bg-red-50 text-temu-error p-2.5 rounded text-xs font-bold text-center">{error}</div>}

                <button
                  type="submit"
                  disabled={loadingGateway !== null}
                  className="w-full bg-temu-orange hover:bg-temu-orange-bright text-white font-extrabold p-3.5 rounded-temu-sm transition flex justify-center items-center cursor-pointer disabled:opacity-50 active:scale-95 shadow-md text-sm gap-2"
                >
                  {loadingGateway === 'baridimob' ? (
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  ) : 'تأكيد وإرسال الإيصال للمراجعة'}
                </button>
              </form>
            ) : (
              <div className="text-center py-6 space-y-3">
                <div className="w-14 h-14 bg-maroccan-tea-100 text-maroccan-tea-600 rounded-full flex items-center justify-center mx-auto text-2xl">
                  <GlassIcon i="check" size="xs" />
                </div>
                <h2 className="text-lg font-black text-temu-black">
                  {paidVia === 'zelle' ? 'Order received — thank you!' : 'تم استلام طلبك بنجاح!'}
                </h2>
                <p className="text-xs text-temu-gray-text leading-relaxed">
                  {paidVia === 'zelle'
                    ? "We're verifying your Zelle payment now. You'll get a confirmation email and your tracking number as soon as your order ships."
                    : 'سيقوم فريقنا بمراجعة وصل التحويل وإرسال رقم التتبع إلى بريدك الإلكتروني وهاتفك فور تأكيد الطلب مع CJ Dropshipping.'}
                </p>
                <button
                  onClick={() => { onClose(); router.push('/'); }}
                  className="bg-temu-black text-white font-bold py-3 px-6 rounded-temu-sm hover:bg-temu-dark transition active:scale-95 text-xs mt-4"
                >
                  {paidVia === 'zelle' ? 'Back to Store' : 'العودة للمتجر'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
