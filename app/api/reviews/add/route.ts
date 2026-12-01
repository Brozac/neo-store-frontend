// POST /api/reviews/add — Phase F (مرآة الأصلي): JWT إجباري + صور Cloudinary فقط
import { NextResponse } from 'next/server';
import { getD1 } from '@/lib/d1';
import { pbRequireUser } from '@/lib/pb/pb-user';
import { pbClientIp } from '@/lib/pb/pb-limiter';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const user = await pbRequireUser(request);
    if (!user) {
      return NextResponse.json(
        { error: 'Access Denied: No token provided' },
        { status: 401 },
      );
    }
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Product ID and content are required' }, { status: 400 });
    }
    const productId = parseInt(String(body.product_id ?? ''), 10);
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!Number.isInteger(productId) || productId <= 0 || !content) {
      return NextResponse.json({ error: 'Product ID and content are required' }, { status: 400 });
    }

    // 🩹 FIX#8 — صور Cloudinary فقط (نفس الفلتر الأصلي)
    const images = Array.isArray(body.images)
      ? (body.images as unknown[]).filter(
          (u): u is string => typeof u === 'string' && u.startsWith('https://res.cloudinary.com/'),
        )
      : [];
    // 🩹 FIX#9 — rating clamp
    const rating = Math.min(5, Math.max(1, Number(body.rating) || 5));
    const country = typeof body.country === 'string' && body.country ? body.country : 'United States';

    void pbClientIp(request); // keep import used — limiter exists for future tightening

    const db = await getD1();
    if (!db) return NextResponse.json({ error: 'Server error saving review' }, { status: 500 });

    // INSERT مباشر على reviews (كان phasef_review_add) — verified_purchase=1 · source='local'
    // images: PG كان text[] → D1 JSON string
    await db
      .prepare(
        `INSERT INTO reviews (product_id, user_id, author, rating, content, country, images, verified_purchase, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'local')`,
      )
      .bind(
        productId,
        user.id,
        user.name ?? 'Customer',
        rating,
        content,
        country,
        JSON.stringify(images),
      )
      .run();

    return NextResponse.json(
      { message: 'Verified review with photos added successfully!' },
      { status: 201 },
    );
  } catch (e) {
    console.warn('[pb-review-add] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Server error saving review' }, { status: 500 });
  }
}
