// POST /api/admin/normalize-categories — catpath-fix (2026-12-03)
// ═══════════════════════════════════════════════════════════════════════
// توحيد products.category للفورمات الكامل 'l1/l2/l3' — نفس فورما الماستر
// (53,795 صف) — على الصفوف اللي مكتوبة بـ leaf-slug فقط (الاستيرادات القديمة
// المباشرة فD1: 915 صف وقت الفحص).
//   · Idempotent: غير الصفوف اللي بلا '/' كيتحملو — العاودة = صفر كتابة.
//   · المقارنة بالسلاسل (= و substr و instr) — بلا LIKE: حد D1 50 بايت على
//     الـ pattern ("LIKE or GLOB pattern too complex: SQLITE_ERROR").
//   · leaf ما لقيناهش فcategories → يتجمع فunresolved ويتخلى عليه (بلا تبديل).
//   · دفعة batch لكل 50 صف + purge موحد فالآخر (fail-open).
// الرد: { scanned, updated, unresolvedCount, unresolvedSample, purged }
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { getD1 } from '@/lib/d1';
import { purgeEdgeCache } from '@/lib/edge-cache';

export const dynamic = 'force-dynamic';

const CHUNK = 50;

export async function POST(request: Request) {
  const denied = await adminGuard(request);
  if (denied) return denied;
  const db = await getD1();
  if (!db) return NextResponse.json({ error: 'D1 binding missing' }, { status: 503 });

  // فهرس الفئات كامل — ميموايزاشن السير لفوق لحد الجذر
  const catRows = await db
    .prepare('SELECT id, slug, parent_id FROM categories')
    .bind()
    .all<{ id: number; slug: string; parent_id: number | null }>();
  const catIdBySlug = new Map<string, number>();
  const catSlugById = new Map<number, string>();
  const catParentById = new Map<number, number>();
  for (const r of catRows.results ?? []) {
    const id = Number(r.id);
    catIdBySlug.set(String(r.slug), id);
    catSlugById.set(id, String(r.slug));
    catParentById.set(id, Number(r.parent_id ?? 0) || 0);
  }
  const pathBySlug = new Map<string, string>();
  const pathForSlug = (slug: string): string => {
    const hit = pathBySlug.get(slug);
    if (hit !== undefined) return hit;
    const chain: string[] = [];
    let cur = catIdBySlug.get(slug);
    for (let i = 0; i < 6 && cur; i++) { // الشجرة 3 مستويات — الحرس ضد الحلقات
      chain.push(catSlugById.get(cur) as string);
      cur = catParentById.get(cur);
    }
    const path = chain.reverse().join('/') || slug;
    pathBySlug.set(slug, path);
    return path;
  };

  // الصفوف leaf-only — بلا '/' — مقارنات سلاسل صافية (ماشي LIKE)
  const rows = await db
    .prepare(`SELECT id, category FROM products WHERE instr(category, '/') = 0 AND category != ''`)
    .bind()
    .all<{ id: number; category: string }>();
  const list = rows.results ?? [];

  const stmt = db.prepare(`UPDATE products SET category = ?, updated_at = datetime('now') WHERE id = ?`);
  const unresolved: string[] = [];
  let updated = 0;
  let batch: unknown[] = [];
  const flush = async () => {
    if (!batch.length) return;
    if (typeof db.batch === 'function') {
      await db.batch(batch); // D1 batch حقيقي — سؤال واحد لكل 50 صف
    } else {
      for (const s of batch) await (s as { run(): Promise<unknown> }).run(); // fallback آمن
    }
    updated += batch.length;
    batch = [];
  };
  for (const r of list) {
    const leaf = String(r.category || '').trim();
    if (!leaf || !catIdBySlug.has(leaf)) {
      if (unresolved.length < 25) unresolved.push(`${r.id}:${leaf.slice(0, 60)}`);
      continue;
    }
    const path = pathForSlug(leaf);
    if (!path || path === leaf) {
      if (unresolved.length < 25) unresolved.push(`${r.id}:${leaf.slice(0, 60)}`);
      continue;
    }
    batch.push(stmt.bind(path, Number(r.id)));
    if (batch.length >= CHUNK) await flush();
  }
  await flush();

  // purge موحد — فشل = TTL شبكة أمان
  let purged: number | null = null;
  try {
    const p = await purgeEdgeCache([]);
    purged = p.purged;
  } catch {
    purged = null;
  }

  return NextResponse.json({
    ok: true,
    scanned: list.length,
    updated,
    unresolvedCount: list.length - updated,
    unresolvedSample: unresolved,
    purged,
  });
}
