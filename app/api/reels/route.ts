// GET /api/reels — REELS-V1 (2026-12-14) — كل المنتجات اللي عندهم فيديو
// ═══════════════════════════════════════════════════════════════════════
// Watch & Shop Reels كيتغذى من هنا مباشرة (سابقاً: أول 8 من feed الهوم —
// أغلبهم بلا فيديو → القسم خاوي). الرد: { items, total, hasMore } — صفحات 120.
// الترتيب: الأكثر مبيعاً أولاً (sales_count DESC) — نفس أولوية sync-videos.
// edge-cached 30د + SWR 24س — نفس سياست الكاطالوگ (withEdgeCache).
// D1-native برك — لا pbProxy ولا fallback PG (reels خاصها عمود video_url
// اللي كاين فالـ D1 فقط، والـ count الحي كيجي من نفس الجدول).
import { NextResponse } from 'next/server';
import { dbReels } from '@/lib/db-reads';
import { withEdgeCache } from '@/lib/edge-cache';

export const dynamic = 'force-dynamic';

const json = (data: unknown, cc?: string, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: cc ? { 'Cache-Control': cc } : undefined,
  });

// نفس معالج products/route.ts — cross-request promise pollution (workerd) — retry وحدة
async function withRetry<T>(fn: () => Promise<T | undefined>): Promise<T | undefined> {
  const first = await fn().catch(() => undefined);
  if (first !== undefined) return first;
  await new Promise((r) => setTimeout(r, 120));
  return fn().catch(() => undefined);
}

export async function GET(request: Request) {
  return withEdgeCache(request, async () => {
    const page = parseInt(new URL(request.url).searchParams.get('page') || '1', 10) || 1;
    const data = await withRetry(() => dbReels(page));
    if (data !== undefined) {
      return json(data, 'public, s-maxage=1800, stale-while-revalidate=86400');
    }
    return json({ error: 'Internal Server Error' }, 'no-store', 500);
  });
}
