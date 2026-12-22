'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import PaymentModal from './PaymentModal';
import { useRouter } from 'next/navigation';
import { IMG } from '@/lib/imageOptimizer';
import GlassIcon, { GlassInline } from '@/components/ui/GlassIcon';

// ═══ REELS-V2 (2026-12-15): سحب باللمس فالپلير (فوق=التالي · تحت=السابق · يمين/يسار=تنقل) + snap-x للستريب الأفقي ═══


interface Product {
  id: string | number;
  title: string;
  price: number | string;
  original_price?: number | string;
  image_url?: string;
  image?: string;
  video_url?: string;
  badge?: string;
}

const CURATED_DEMO_REELS: Product[] = [
  {
    id: 'demo-1',
    title: 'Precision Electric Shaver & Trimmer',
    price: 34.99,
    original_price: 59.99,
    image_url: 'https://images.unsplash.com/photo-1621607512214-68297480165e?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1621607512214-68297480165e?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4',
    badge: 'Trending 🔥'
  },
  {
    id: 'demo-2',
    title: 'High-Tech Air Quality & Temp Detector',
    price: 49.99,
    original_price: 79.99,
    image_url: 'https://images.unsplash.com/photo-1558002038-1055907df827?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1558002038-1055907df827?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4',
    badge: 'Viral TikTok ⚡'
  },
  {
    id: 'demo-3',
    title: 'Ultra-Fast Ergonomic Grooming Kit',
    price: 39.99,
    original_price: 64.99,
    image_url: 'https://images.unsplash.com/photo-1503602642458-232111445657?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1503602642458-232111445657?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4',
    badge: 'Must Have 🏆'
  },
  {
    id: 'demo-4',
    title: 'Smart Posture Corrector & Massager',
    price: 29.99,
    original_price: 49.99,
    image_url: 'https://images.unsplash.com/photo-1599058917212-d750089bc07e?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1599058917212-d750089bc07e?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4',
    badge: 'Health Boost 🩺'
  },
  {
    id: 'demo-5',
    title: 'Wireless Bluetooth Sleep Mask',
    price: 19.99,
    original_price: 34.99,
    image_url: 'https://images.unsplash.com/photo-1556228720-195a672e8a03?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1556228720-195a672e8a03?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4',
    badge: 'Best Seller 🌙'
  },
  {
    id: 'demo-6',
    title: 'Mini Portable Espresso Machine',
    price: 45.99,
    original_price: 69.99,
    image_url: 'https://images.unsplash.com/photo-1610889556528-9a770e32642c?w=500&auto=format&fit=crop&q=80',
    image: 'https://images.unsplash.com/photo-1610889556528-9a770e32642c?w=500&auto=format&fit=crop&q=80',
    video_url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/SubaruOutbackOnStreetAndDirt.mp4',
    badge: 'New Arrival ✨'
  }
];

// ═══ REELS-V1 (2026-12-14) ═══
// القسم كيتغذى مباشرة من /api/reels — كل المنتجات اللي عندهم فيديو (بلا حد 8).
// سابقاً: أول 8 من feed الهوم — أغلبهم بلا فيديو → القسم كيبان خاوي/عشوائي.
const REELS_PAGE = 120; // نفس REELS_PER_PAGE فالـ API

export default function ShoppableReels() {
  // ✨ القسم يظهر فقط بفيديوهات حقيقية من DB — الديمو للتطوير فقط (Tenet #26)
  const DEMO_ALLOWED = process.env.NODE_ENV === 'development'; // inline وقت البناء — صفر runtime cost

  const [reels, setReels] = useState<Product[]>([]);
  const [visibleCount, setVisibleCount] = useState(0);
  const [totalReels, setTotalReels] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);
  const [selectedReelIndex, setSelectedReelIndex] = useState<number | null>(null);
  const [isMuted, setIsMuted] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isPaymentOpen, setIsPaymentOpen] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const router = useRouter();

  // ✨ أول طلعة — /api/reels?page=1 (كل المنتجات اللي عندهم فيديو)
  useEffect(() => {
    let alive = true;
    fetch('/api/reels?page=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { items?: Product[]; total?: number; hasMore?: boolean } | null) => {
        if (!alive || !d || !Array.isArray(d.items)) return;
        const items = d.items.filter((p) => p && p.video_url);
        setReels(items);
        setTotalReels(Number(d.total) || items.length);
        setHasMore(Boolean(d.hasMore));
        setVisibleCount(Math.min(items.length, REELS_PAGE));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // ✨ الصفحات اللي موراها — الـ sentinel ولا الپلير كيطلبهم وقت الحاجة برك
  const loadMore = useCallback(async () => {
    if (loadingPage) return;
    setLoadingPage(true);
    try {
      const next = page + 1;
      const res = await fetch(`/api/reels?page=${next}`);
      if (res.ok) {
        const d = await res.json();
        if (d && Array.isArray(d.items) && d.items.length > 0) {
          setReels((prev) => {
            const seen = new Set(prev.map((p) => String(p.id)));
            return [...prev, ...(d.items as Product[]).filter((p) => p?.video_url && !seen.has(String(p.id)))];
          });
          setPage(next);
        }
        if (d && typeof d.hasMore === 'boolean') setHasMore(d.hasMore);
      }
    } catch {
      // fail-open — اللي محمّل كيبقى
    } finally {
      setLoadingPage(false);
    }
  }, [page, loadingPage]);

  // ✨ القايمة الموحدة — بلا سقف 8 · الويندو كيتوسّع تدريجياً
  const activeReels = reels.slice(0, visibleCount);
  const demoReels: Product[] = DEMO_ALLOWED && activeReels.length === 0 ? CURATED_DEMO_REELS : [];
  const viewReels: Product[] = activeReels.length > 0 ? activeReels : demoReels;

  // ✨ sentinel الستريب الأفقي — يجي فوق آخر بطاقة، كيوسّع الويندو وقت ما يتشاف
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        setVisibleCount((vc) => Math.min(vc + REELS_PAGE, reels.length));
        if (reels.length - visibleCount <= REELS_PAGE / 2 && hasMore) loadMore();
      },
      { rootMargin: '600px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reels.length, visibleCount, hasMore, loadMore]);

  const currentReel = selectedReelIndex !== null ? viewReels[selectedReelIndex] : null;

  // ✨ Autoplay آمن: ديميوم muted فالبداية — unmute فقط بعد تفاعل مستخدم
  // (سياسات Chrome/Safari: autoplay بالصوت ممنوع — إلا حظرنا التبديل، الفيديو يجمّد)
  useEffect(() => {
    if (selectedReelIndex !== null && videoRef.current) {
      const v = videoRef.current;
      v.currentTime = 0;
      v.muted = true;       // نبدأ دائماً صامت — مضمون autoplay
      setIsMuted(true);
      v.play().catch(() => {
        // حتى muted ممكن يفشل نادراً — نشوف زر play يدوي
        setIsPlaying(false);
      });
      setIsPlaying(true);
    }
  }, [selectedReelIndex]);
    // ✨ أسهم الكيبورد — تجربة سطح مكتب سينمائية
  useEffect(() => {
    if (selectedReelIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedReelIndex(null);
      if (e.key === 'ArrowRight') nextReel();
      if (e.key === 'ArrowLeft') prevReel();
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedReelIndex, viewReels.length]);

  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
      } else {
        videoRef.current.play();
      }
      setIsPlaying(!isPlaying);
    }
  };

  const nextReel = () => {
    if (selectedReelIndex !== null) {
      // آخر فيديو محمّل + كاين المزيد → نجيب الصفحة اللي موراها قبل ما ندور
      if (selectedReelIndex + 1 >= viewReels.length && activeReels.length > 0 && hasMore) loadMore();
      setSelectedReelIndex((selectedReelIndex + 1) % viewReels.length);
    }
  };

  const prevReel = () => {
    if (selectedReelIndex !== null) {
      setSelectedReelIndex((selectedReelIndex - 1 + viewReels.length) % viewReels.length);
    }
  };

  // ✨ REELS-V2 — جستشر السحب فالپلير ملء الشاشة: نفس تجربة TikTok/Instagram فالهاتف
  // فوق (dy<0) = التالي · تحت (dy>0) = السابق · يمين/يسار = نفس التنقل — المحور المهيمن هو اللي كيحكم
  const SWIPE_MIN_PX = 48;  // أقل من هادشي = كليك عادي (الضغط على الفيديو كيبقى خدام)
  const SWIPE_MAX_MS = 900; // سحب بطيء بزاف ماشي جستشر

  const onPlayerTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    // الجستشر ما كيبديش من زر/لينك — باش الكليكات ديالهم يبقاو نقيين
    if (!t || (e.target as HTMLElement)?.closest?.('button, a, input')) {
      touchStartRef.current = null;
      return;
    }
    touchStartRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  };

  const onPlayerTouchEnd = (e: React.TouchEvent) => {
    const s = touchStartRef.current;
    touchStartRef.current = null;
    if (!s || selectedReelIndex === null) return;
    if ((e.target as HTMLElement)?.closest?.('button, a, input')) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    const dt = Date.now() - s.t;
    if (dt > SWIPE_MAX_MS) return;
    if (Math.abs(dx) < SWIPE_MIN_PX && Math.abs(dy) < SWIPE_MIN_PX) return;
    if (Math.abs(dy) >= Math.abs(dx)) {
      if (dy < 0) nextReel(); else prevReel();
    } else {
      if (dx < 0) nextReel(); else prevReel();
    }
  };

  if (viewReels.length === 0) return null;

  const safePrice = currentReel ? Number(currentReel.price) || 0 : 0;
  const safeCartItems = currentReel ? [{
    id: currentReel.id,
    name: currentReel.title,
    title: currentReel.title,
    price: safePrice,
    quantity: 1,
    image: currentReel.image_url || currentReel.image || '/icon-512.png',
  }] : [];

  return (
    <section className="my-10 w-full">
      {/* Header — F110: فالموبايل كانت العنوان + جوج بيلز كيتضغطو فسطر واحد وكيغلفو بقبح.
          دابا: flex-wrap + min-w-0 (العنوان ديما سطر واحد)، و"Tap to Watch" مخبية فالموبايل
          (البطاقات راسهم عناصر تفاعلية فيها زر ▶ — البيلل زايدة فالشاشات الصغيرة). */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4 px-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xl shrink-0"><GlassIcon ch="🎬" size="xs" /></span>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-black text-gray-900 tracking-tight whitespace-nowrap">
              Watch & Shop <span className="text-[#7FA1C4]">&bull; Reels</span>
            </h2>
            <p className="text-xs text-gray-500 leading-snug">See trending innovations tested live in action</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {totalReels > 0 && (
            <span className="text-xs font-bold text-[#5B7EA6] bg-fog-50 px-3 py-1 rounded-full border border-fog-100">
              {totalReels} reels
            </span>
          )}
          <span className="hidden sm:inline-block text-xs font-bold text-[#5B7EA6] uppercase tracking-wider bg-fog-50 px-3 py-1 rounded-full border border-fog-100">
            Tap to Watch
          </span>
        </div>
      </div>

      {/* Horizontal Story Cards Carousel */}
      <div className="flex gap-4 overflow-x-auto pb-5 scrollbar-hide touch-pan-x snap-x snap-mandatory scroll-pl-4 sm:scroll-pl-6 pl-4 sm:pl-6 pr-4 sm:pr-6">
        {viewReels.map((reel, idx) => {
          const price = Number(reel.price) || 0;
          const img = reel.image_url || reel.image || '/icon-512.png';

          return (
            <div
              key={reel.id || idx}
              onClick={() => setSelectedReelIndex(idx)}
              className="relative aspect-[9/16] w-[42vw] max-w-[180px] sm:w-[180px] snap-start shrink-0 rounded-3xl overflow-hidden cursor-pointer group shadow-lg hover:shadow-2xl transition-all duration-300 active:scale-95 ring-1 ring-black/5"
            >
              <Image
  src={IMG.card(img)}          // 🆕 400w webp بدل الأصل الكامل
  alt={reel.title}
  fill
  sizes="(max-width: 768px) 42vw, 180px"
  loading="lazy"                // 🆕 تحت الطية في أغلب الحالات
  className="object-cover group-hover:scale-110 transition-transform duration-700"
/>
              
              <div className="absolute inset-0 bg-linear-to-t from-black/80 via-black/10 to-black/40"></div>

              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-10 h-10 bg-white/20 backdrop-blur-md rounded-full flex items-center justify-center border border-white/40 opacity-80 group-hover:opacity-100 group-hover:scale-110 transition-all duration-300">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="white"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                </div>
              </div>

              <span className="absolute top-3 right-3 bg-coral-600 text-white text-[9px] font-black px-2 py-1 rounded-full uppercase shadow-lg tracking-wider">
                <GlassInline text={reel.badge || 'Live Drop'} />
              </span>

              <div className="absolute bottom-3 left-3 right-3 text-white">
                <p className="text-xs font-bold line-clamp-2 leading-tight mb-1 drop-shadow-lg">
                  {reel.title}
                </p>
                <p className="text-base font-black text-butter-up-300 drop-shadow-lg">
                  ${price.toFixed(2)}
                </p>
              </div>
            </div>
          );
        })}

        {/* REELS-V1 — sentinel: كيوسّع الويندو + كيجيب الصفحات اللي موراها · shimmer أثناء الجلب */}
        {activeReels.length > 0 && (
          <>
            <div ref={sentinelRef} className="w-px shrink-0 self-stretch" aria-hidden="true" />
            {loadingPage && (
              <div
                className="aspect-[9/16] w-[42vw] max-w-[180px] sm:w-[180px] shrink-0 rounded-3xl bg-gray-200/80 animate-pulse"
                aria-hidden="true"
              />
            )}
          </>
        )}
      </div>

      {/* =========================================================================
          <GlassIcon ch="✨" size="xs" /> مشغل الريلز السينمائي ملء الشاشة (TikTok Style Full-Screen Player)
         ========================================================================= */}
      {selectedReelIndex !== null && currentReel && (
        <div 
          className="fixed inset-0 bg-black z-[250] flex items-center justify-center backdrop-blur-md animate-fade-in"
          onClick={() => setSelectedReelIndex(null)}
        >
          {/* الحاوية الرئيسية: تملأ الشاشة على الهاتف، وتكون بحجم محدد على الكمبيوتر */}
          <div 
            className="relative w-full h-full sm:w-[400px] sm:h-[90vh] sm:max-h-[850px] bg-black sm:rounded-[2rem] overflow-hidden shadow-2xl touch-none"
            onClick={e => e.stopPropagation()}
            onTouchStart={onPlayerTouchStart}
            onTouchEnd={onPlayerTouchEnd}
          >
            {/* الفيديو: مطلق (absolute) ويملأ الحاوية بنسبة 100% بدون أي هوامش سوداء */}
            <video
              ref={videoRef}
              // ✨ تمرير رابط الفيديو عبر مسار الـ Proxy لإضافة هيدر Referer
              src={`/api/video-proxy?url=${encodeURIComponent(currentReel.video_url || '')}`}
              loop
              playsInline
              muted={isMuted}
              autoPlay
              onClick={togglePlay}
              className="absolute inset-0 w-full h-full object-contain bg-black cursor-pointer"
            />

            {/* التدرج العلوي للشعار والأزرار */}
            <div className="absolute top-0 left-0 right-0 z-20 flex justify-between items-center p-5 pt-7 bg-linear-to-b from-black/70 to-transparent">
              <div className="flex items-center gap-2">
                {/* ✨ شعار المتجر الرسمي يملأ الدائرة بالكامل بدون حواف وردية */}
                <div className="relative w-8 h-8 rounded-full overflow-hidden shadow shrink-0 border border-white/20">
                  <Image 
  src="/icon-512.png"          // ✅ شعار المتجر — ما يتبدلش
  alt="Laclarc Logo" 
  fill 
  sizes="32px"
  className="object-cover" 

                  />
                </div>
                <span className="text-white text-xs font-black tracking-wide drop-shadow-lg">Laclarc Live</span>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsMuted(!isMuted)}
                  className="bg-black/40 backdrop-blur-md hover:bg-black/60 text-white w-9 h-9 rounded-full flex items-center justify-center text-sm border border-white/20 active:scale-90 transition"
                  title={isMuted ? "Unmute" : "Mute"}
                >
                  {isMuted ? <GlassIcon i="volumeX" bare size="sm" /> : <GlassIcon i="volume2" bare size="sm" />}
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedReelIndex(null)}
                  className="bg-black/40 backdrop-blur-md hover:bg-black/60 text-white w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold border border-white/20 active:scale-90 transition"
                >
                  <GlassIcon i="x" size="xs" />
                </button>
              </div>
            </div>

            {!isPlaying && (
              <div 
                onClick={togglePlay}
                className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 cursor-pointer"
              >
                <div className="w-16 h-16 rounded-full bg-white/20 backdrop-blur-md flex items-center justify-center text-white text-2xl border border-white/30">
                  <GlassIcon ch="▶" size="xs" />
                </div>
              </div>
            )}

            {/* أزرار التنقل الجانبية (يسار ويمين) */}
            <div className="absolute right-3 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={prevReel}
                className="w-9 h-9 bg-black/40 backdrop-blur-md hover:bg-black/60 text-white rounded-full flex items-center justify-center border border-white/20 active:scale-90 transition"
                title="Previous Video"
              >
                <GlassIcon ch="▲" size="xs" />
              </button>
              <button
                type="button"
                onClick={nextReel}
                className="w-9 h-9 bg-black/40 backdrop-blur-md hover:bg-black/60 text-white rounded-full flex items-center justify-center border border-white/20 active:scale-90 transition"
                title="Next Video"
              >
                <GlassIcon ch="▼" size="xs" />
              </button>
              {/* REELS-V2 — تذكير بالسحب فالهاتف */}
              <span aria-hidden="true" className="hidden sm:block text-[9px] font-bold text-white/50 tracking-[0.3em] select-none [writing-mode:vertical-rl]">SWIPE</span>
            </div>

            {/* بطاقة الشراء الزجاجية السفلية (مع هوامش آمنة Safe Area) */}
            <div className="absolute bottom-0 left-0 right-0 z-20 p-5 pb-8 bg-linear-to-t from-black via-black/80 to-transparent">
              <div className="bg-white/10 backdrop-blur-xl p-3.5 rounded-2xl border border-white/20 flex items-center justify-between gap-3 shadow-2xl">
                
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="relative w-12 h-12 rounded-xl bg-white overflow-hidden shrink-0 border border-white/20">
                    <Image
  src={IMG.thumb(currentReel.image_url || currentReel.image || '/icon-512.png')}   // ✅
  alt={currentReel.title}
  fill
  sizes="48px"
  className="object-contain p-1"
/>
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-bold text-white truncate">{currentReel.title}</h4>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span className="text-sm font-black text-fog-600">${safePrice.toFixed(2)}</span>
                      {Number(currentReel.original_price) > safePrice && (
                        <span className="text-[10px] text-gray-400 line-through">
                          ${Number(currentReel.original_price).toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                                <button
                  type="button"
                  onClick={() => {
                    // 🛡️ حماية مالية (Tenet #1): منتجات الـ demo ما عندهاش DB entry
                    // الدفع عليها = crash ولا item زائف
                    if (String(currentReel.id).startsWith('demo-')) {
                      // نوجه للكتالوغ الحقيقي بدل الدفع الزائف
                      setSelectedReelIndex(null);
                      router.push('/#catalog');
                      return;
                    }
                    setIsPaymentOpen(true);
                  }}
                  className="bg-linear-to-r from-[#7FA1C4] to-coral-600 hover:brightness-110 text-white font-black px-4 py-2.5 rounded-xl text-xs uppercase tracking-wider shrink-0 active:scale-95 transition shadow-lg shadow-coral-500/30 flex items-center gap-1.5 cursor-pointer"
                >
                  <span><GlassIcon i="zap" size="xs" /></span> Buy Now
                </button>
              </div>

              <div className="text-center mt-3">
                <Link
                  href={String(currentReel.id).startsWith('demo-') ? '/' : `/products/${currentReel.id}`}
                  onClick={() => setSelectedReelIndex(null)}
                  className="text-[11px] text-gray-300 hover:text-white font-semibold underline"
                >
                  View full specifications & customer reviews &rarr;
                </Link>
              </div>
            </div>

          </div>

          <PaymentModal
            isOpen={isPaymentOpen}
            onClose={() => setIsPaymentOpen(false)}
            cartItems={safeCartItems}
            totalAmount={safePrice}
          />
        </div>
      )}
    </section>
  );
}