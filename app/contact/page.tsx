import type { Metadata } from 'next';
import Link from 'next/link';

// 🆔 GOOGLE-TRUST (2026-12-22) — صفحة اتصال حقيقية: Merchant Center كيحسب
//    غياب وسيلة اتصال واضحة إشارة Misrepresentation. وسيلة الاتصال الحقيقية
//    والوحيدة هي support@laclarc.com (نفسها فالفوتر) — ما كاينش تيليفون ولا
//    عنوان مختلقين (قاعدة الصدق DRS). أوقات الرد متسقة مع "24/7 Automated
//    & AI Support" ديال الفوتر.
export const metadata: Metadata = {
  title: 'Contact Us',
  description:
    'How to reach the Laclarc support team: email support@laclarc.com 24/7 for orders, tracking, returns, or product questions — and how to include your Order ID for the fastest answer.',
  alternates: { canonical: '/contact' },
  openGraph: {
    title: 'Contact Us | Laclarc',
    description:
      'How to reach the Laclarc support team: email support@laclarc.com 24/7 for orders, tracking, returns, or product questions.',
    url: '/contact',
  },
};

export default function ContactPage() {
  return (
    <main className="min-h-screen py-12">
      <div className="max-w-3xl mx-auto px-4 bg-white p-8 rounded-temu-sm border border-temu-gray-border-light shadow-sm">
        <h1 className="text-3xl font-extrabold text-temu-black mb-6">Contact Us</h1>

        <div className="space-y-4 text-temu-gray-text leading-relaxed text-sm">
          <p>
            We are an online-first store, and the fastest way to reach us is by email. Our support
            inbox is monitored 24/7 and we answer every message — usually within one business day.
          </p>

          <div className="bg-serene-sand border border-temu-gray-border-light rounded-xl p-5 space-y-2">
            <p className="text-xs font-black uppercase tracking-wider text-temu-black">Customer support</p>
            <a
              href="mailto:support@laclarc.com"
              className="text-lg font-extrabold text-temu-green hover:text-temu-error transition"
            >
              support@laclarc.com
            </a>
            <p className="text-xs text-temu-gray-light">Available 24/7 — we reply to every email.</p>
          </div>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">For the fastest answer, include</h2>
          <ul className="list-disc ml-5 space-y-1">
            <li>Your Order ID (found in your order confirmation email) — required for order, shipping, or refund questions.</li>
            <li>The email address you used at checkout.</li>
            <li>A short description of the issue, with photos if the item arrived damaged or incorrect.</li>
          </ul>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">Self-service — often faster</h2>
          <ul className="list-disc ml-5 space-y-1">
            <li>
              <Link href="/track-order" className="text-temu-green font-bold hover:underline">Track Shipment</Link>{' '}
              — follow your parcel with your Order ID and email.
            </li>
            <li>
              <Link href="/shipping" className="text-temu-green font-bold hover:underline">Shipping &amp; Delivery</Link>{' '}
              — processing times, delivery windows, and customs information.
            </li>
            <li>
              <Link href="/refund" className="text-temu-green font-bold hover:underline">Refund &amp; Return Policy</Link>{' '}
              — when and how replacements and refunds work.
            </li>
            <li>
              <Link href="/terms" className="text-temu-green font-bold hover:underline">Terms of Service</Link>{' '}
              — the agreement that governs every order.
            </li>
          </ul>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">Business enquiries</h2>
          <p>
            Supplier, brand, or partnership proposals are also handled via{' '}
            <a href="mailto:support@laclarc.com" className="text-temu-green font-bold hover:underline">support@laclarc.com</a>{' '}
            — write &ldquo;Business&rdquo; in the subject line and it will be routed to the right team.
          </p>
        </div>
      </div>
    </main>
  );
}
