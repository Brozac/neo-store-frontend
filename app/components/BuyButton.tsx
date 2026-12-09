'use client';

import { useState } from 'react';
import PaymentModal from './PaymentModal';

interface BuyButtonProps {
  product: {
    id: string | number;
    title?: string;
    name?: string;
    price: number | string;
    image?: string;
    image_url?: string;
    color?: string;
    size?: string;
    quantity?: number;
    vid?: string;
  };
}

export default function BuyButton({ product }: BuyButtonProps) {
  const [isModalOpen, setIsModalOpen] = useState(false);

  // ✨ استخراج السعر والكمية الحقيقية المحددة في الصفحة
  const safePrice = Number(product.price) || 0;
  const safeQuantity = Math.max(1, Number(product.quantity) || 1);
  const totalAmount = parseFloat((safePrice * safeQuantity).toFixed(2));

  // ✨ تمرير كافة المتغيرات المحددة بما فيها vid لحماية شحن المتغير الصحيح
  const cartItems = [{
    id: product.id,
    name: product.title || product.name || 'Product',
    price: safePrice,
    quantity: safeQuantity,
    image: product.image || product.image_url || '/placeholder.jpg',
    image_url: product.image || product.image_url || '/placeholder.jpg',
    color: product.color || '',
    size: product.size || '',
    vid: product.vid || ''
  }];

  return (
    <>
      <button 
        type="button"
        onClick={() => setIsModalOpen(true)}
        className="w-full bg-linear-to-br from-fog-500 to-fog-600 hover:brightness-110 text-white font-black py-4 px-6 rounded-full transition shadow-[var(--sh-btn)] flex justify-center items-center gap-2.5 cursor-pointer active:scale-95 touch-manipulation text-base uppercase tracking-wide"
      >
        <span></span>
        <span>Buy Now &bull; ${(totalAmount).toFixed(2)}</span>
      </button>

      {/* Crypto-first (تسويق أوروبا/أمريكا 2026-12-09): الكريبتو هو وسيلة الدفع
          الرسمية — الشارة كتعرض مباشرة تحت زر الشراء فكل صفحة منتج (موبايل + ديسكتوب) */}
      <p className="mt-2.5 flex items-center justify-center gap-1.5 text-[11px] font-bold text-maroccan-tea-600">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9"></circle>
          <path d="M9.5 7.5h4a2.25 2.25 0 0 1 0 4.5h-4h4.5a2.25 2.25 0 0 1 0 4.5h-4.5"></path>
          <path d="M10 6v1.5M10 16.5V18M13 6v1.5M13 16.5V18"></path>
        </svg>
        Pay with Crypto &mdash; BTC &middot; ETH &middot; USDT &amp; 300+ coins
      </p>

      <PaymentModal 
        isOpen={isModalOpen} 
        onClose={() => setIsModalOpen(false)} 
        cartItems={cartItems}
        totalAmount={totalAmount}
      />
    </>
  );
}