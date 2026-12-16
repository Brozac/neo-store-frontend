import type { Metadata } from 'next';

// 🩹 GMC-READY — صفحة معلومات الشحن: Google Merchant Center كايطلب
//    "shipping/delivery info" ظاهرة وفهومة على الموقع باش free listings
//    مايترفضوش (نفس الباترون ديال refund/page.tsx).
export const metadata: Metadata = {
  title: 'Shipping & Delivery',
  description:
    'Laclarc shipping and delivery information: processing time, free worldwide shipping, estimated delivery windows, order tracking, and customs duties.',
  alternates: { canonical: '/shipping' },
  openGraph: {
    title: 'Shipping & Delivery | Laclarc',
    description:
      'Laclarc shipping and delivery information: processing time, free worldwide shipping, estimated delivery windows, order tracking, and customs duties.',
    url: '/shipping',
  },
};

export default function ShippingPolicy() {
  return (
    <main className="min-h-screen py-12">
      <div className="max-w-3xl mx-auto px-4 bg-white p-8 rounded-temu-sm border border-temu-gray-border-light shadow-sm">
        <h1 className="text-3xl font-extrabold text-temu-black mb-6">Shipping &amp; Delivery</h1>

        <div className="space-y-4 text-temu-gray-text leading-relaxed text-sm">
          <p>At Laclarc we ship worldwide. Every order is dispatched from our global partner warehouses straight to your door, and shipping is always free — the price you see at checkout is the final price.</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">1. Processing Time</h2>
          <p>Orders are prepared and handed to our carrier within 1-3 business days after payment confirmation. Orders placed on weekends or public holidays are processed on the next business day.</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">2. Estimated Delivery Times</h2>
          <p>Estimated delivery is 7-15 business days for most destinations worldwide, depending on your country and local customs processing. These times are guidelines — Laclarc is not liable for delays caused by customs, weather, or carrier processing (see our Terms of Service).</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">3. Order Tracking</h2>
          <p>As soon as your order ships, you receive a confirmation email with your tracking number. You can follow your parcel at any time on our Track Shipment page using your Order ID and email address.</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">4. Customs &amp; Import Duties</h2>
          <p>Products are shipped internationally. Depending on your country, import duties or taxes may apply and are the responsibility of the recipient. We recommend checking your local customs policy. Goods are declared honestly and accurately on all shipping documents.</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">5. Lost or Delayed Parcels</h2>
          <p>If your parcel has not arrived within 30 days of the shipping date, contact us at support@laclarc.com with your Order ID. We will investigate with the carrier and send a free replacement or a full refund if the parcel is confirmed lost.</p>

          <h2 className="text-xl font-bold text-temu-black mt-6 mb-2">6. Multiple Items</h2>
          <p>Products may ship from different warehouses. If your order contains several items, they may arrive in separate parcels at no extra cost — each parcel gets its own tracking number.</p>
        </div>
      </div>
    </main>
  );
}
