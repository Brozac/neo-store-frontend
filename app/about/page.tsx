import type { Metadata } from 'next';
import Link from 'next/link';

// 🆔 GOOGLE-TRUST (2026-12-22) — صفحة من نحن: Google Merchant Center كيطلب
//    هوية تاجر واضحة (Misrepresentation review acc 5901114827).
//    كل المعلومات هنا حقيقية ومتسقة مع الصفحات الأخرى (shipping/refund/terms):
//    · sourcing: موردين دوليين مفحوصين (CJ vetted suppliers)
//    · shipping: تحضير 1-3 أيام عمل + توصيل 7-15 يوم عمل (نفس /shipping حرفياً)
//    · دعم: support@laclarc.com — 24/7 (نفس الفوتر)
//    · دفع: crypto عبر NowPayments (نفس الفوتر — Stripe مطفي حالياً)
//    ما كاينش عنوان ولا تيليفون مختلق — قاعدة الصدق DRS.
export const metadata: Metadata = {
  title: 'About Us',
  description:
    'Who we are: Laclarc is an online store for curated lifestyle gear, electric grooming innovations, and trending essentials — vetted international suppliers, tracked worldwide shipping, and real human support.',
  alternates: { canonical: '/about' },
  openGraph: {
    title: 'About Us | Laclarc',
    description:
      'Who we are: Laclarc is an online store for curated lifestyle gear, electric grooming innovations, and trending essentials — vetted international suppliers, tracked worldwide shipping, and real human support.',
    url: '/about',
  },
};

export default function AboutPage() {
  return (
    <main className="min-h-screen py-12">
      <div className="max-w-3xl mx-auto px-4 bg-white p-8 rounded-temu-sm border border-temu-gray-border-light shadow-sm">
        <h1 className="text-3xl font-extrabold text-temu-black mb-6">About Laclarc</h1>

        <div className="space-y-4 text-temu-gray-text leading-relaxed text-sm">
          <p>
            Laclarc is an independent online store serving customers worldwide. We curate lifestyle
            gear, electric grooming innovations, and trending everyday essentials, and we list only
            products we would buy ourselves.
          </p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">How we operate</h2>
          <p>
            We work with vetted international fulfillment partners and suppliers. Every product page
            states the real price in USD, real stock status, and the estimated delivery window before
            you pay. Orders are prepared and handed to our carrier within 1-3 business days, and
            estimated delivery is 7-15 business days for most destinations worldwide — the same
            commitment you can read on our{' '}
            <Link href="/shipping" className="text-temu-green font-bold hover:underline">Shipping &amp; Delivery</Link>{' '}
            page.
          </p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">Our promises</h2>
          <ul className="list-disc ml-5 space-y-1">
            <li>Transparent pricing: the price you see is the price you pay — shipping is free worldwide.</li>
            <li>Tracked parcels: every order ships with a tracking number you can follow on our Track Shipment page.</li>
            <li>Buyer protection: damaged, defective, or incorrect items are replaced or refunded (see our{' '}
              <Link href="/refund" className="text-temu-green font-bold hover:underline">Refund &amp; Return Policy</Link>).</li>
            <li>Honest product data: photos, descriptions, and specifications come from the manufacturer catalogs of our suppliers.</li>
          </ul>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">Payments</h2>
          <p>
            Checkout is powered by NowPayments — you can pay with Bitcoin, Ethereum, USDT, and 300+
            other cryptocurrencies. Payments are processed securely, and we never see or store your
            wallet credentials.
          </p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">Talk to us</h2>
          <p>
            Questions before or after an order? Our support team is reachable 24/7 at{' '}
            <a href="mailto:support@laclarc.com" className="text-temu-green font-bold hover:underline">support@laclarc.com</a>{' '}
            — see our{' '}
            <Link href="/contact" className="text-temu-green font-bold hover:underline">Contact Us</Link>{' '}
            page for what to include so we can help you fastest.
          </p>
        </div>
      </div>
    </main>
  );
}
