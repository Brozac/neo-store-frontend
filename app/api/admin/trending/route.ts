// GET /api/admin/trending — CJ Trending Radar (official listV2 productFlag feed)
// ═══════════════════════════════════════════════════════════════════════════════
// Owner-facing trending-products section — the official CJ feed (Product List V2
// docs: productFlag — 0 trending · 1 new · 2 video · 3 slow-moving).
// Live-tested 2026-12-14: code 200, 6000 records, orderBy=1 (listing count desc).
//
// Read-only feed: every item carries `importedId` when its pid is already in the
// catalog (cj_product_id match). The actual import goes through the SAME
// POST /api/admin/import-cj contract as the Import Products section (mode commit,
// category auto → CJ map/keyword/fallback, quality gates, idempotent skip,
// edge purge + system event) — one click, zero new import code.
//
// Points: listV2 = 50pt/request — owner-triggered browsing only (session guard).
// ═══════════════════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { getD1 } from '@/lib/d1';
import { d1All } from '@/lib/admin-d1';
import { fetchCjBrowse, BROWSE_MAX_CATS, BROWSE_MAX_SIZE } from '@/lib/import-cj';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bad = (msg: string, status = 400) => NextResponse.json({ ok: false, error: msg }, { status });

export async function GET(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const url = new URL(request.url);

  const clamp = (raw: string | null, lo: number, hi: number, dflt: number) => {
    const n = Math.trunc(Number(raw));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  const numF = (raw: string | null, hi: number) => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(hi, n) : 0;
  };

  // flag: 0 trending (default) · 1 new · 2 video · 3 slow-moving
  const rawFlag = Math.trunc(Number(url.searchParams.get('flag')));
  const flag = rawFlag >= 0 && rawFlag <= 3 ? rawFlag : 0;

  const cats = (url.searchParams.get('cats') || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[0-9A-Za-z-]{6,40}$/.test(s))
    .slice(0, BROWSE_MAX_CATS);

  const page = clamp(url.searchParams.get('page'), 1, 1000, 1);
  const size = clamp(url.searchParams.get('size'), 5, BROWSE_MAX_SIZE, 20);
  const verified = url.searchParams.get('verified') === '1';
  const minStock = clamp(url.searchParams.get('minStock'), 0, 1_000_000, 0);
  const minPrice = numF(url.searchParams.get('minPrice'), 10_000);
  const maxPrice = numF(url.searchParams.get('maxPrice'), 10_000);
  const rawOrder = Math.trunc(Number(url.searchParams.get('orderBy')));
  const orderBy = rawOrder >= 0 && rawOrder <= 4 ? rawOrder : 1; // default: listing count desc

  let feed;
  try {
    feed = await fetchCjBrowse({
      cats,
      page,
      size,
      verified,
      minListed: 0,
      minStock,
      maxDays: 0,
      minPrice,
      maxPrice,
      orderBy,
      flag,
    });
  } catch (e) {
    return bad(`CJ trending feed failed: ${e instanceof Error ? e.message : String(e)}`, 502);
  }

  // Already-imported marking — one D1 query for the whole page (size ≤ 40).
  // Fail-open: the badge is cosmetic; commit itself stays idempotent server-side.
  const importedBy = new Map<string, number>();
  const db = await getD1();
  if (db && feed.items.length) {
    const pids = feed.items.map((it) => it.pid);
    try {
      const rows = await d1All(
        db,
        `SELECT id, cj_product_id FROM products WHERE cj_product_id IN (${pids.map(() => '?').join(',')})`,
        pids,
      );
      for (const r of rows) {
        if (r.cj_product_id != null) importedBy.set(String(r.cj_product_id), Number(r.id));
      }
    } catch {
      /* marking skipped — never blocks the feed */
    }
  }

  return NextResponse.json({
    ok: true,
    flag,
    items: feed.items.map((it) => ({ ...it, importedId: importedBy.get(it.pid) ?? null })),
    total: feed.total,
    page: feed.page,
    size: feed.size,
    hasMore: feed.hasMore,
  });
}
