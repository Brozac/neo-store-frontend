// PUT /api/admin/manual-orders/approve/[id] — Phase II · D1
// v2 verification إجبارية: verified_amount + declared_amount + mismatch (audit trail)
import { NextResponse } from 'next/server';
import { adminGuard } from '@/lib/admin-auth';
import { withDb, statusFor } from '@/lib/admin-db';
import { adminManualApprove } from '@/lib/admin-d1';
import { pbFulfillRegularOrder } from '@/lib/pb/pb-fulfill';

export const dynamic = 'force-dynamic';

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await adminGuard(request);
  if (denied) return denied;

  const { id } = await params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId) || orderId <= 0 || orderId > 2_000_000_000) {
    return NextResponse.json({ error: 'bad_input' }, { status: 400 });
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const verified = Number(body.verified_amount);
  const declared = Number(body.declared_amount);
  const mismatch = body.mismatch === true;
  if (!Number.isFinite(verified) || verified <= 0 || !Number.isFinite(declared) || declared <= 0) {
    return NextResponse.json({ error: 'bad_input' }, { status: 400 });
  }

  const r = await withDb((db) => adminManualApprove(db, orderId, verified, declared, mismatch));
  if (r === null) return NextResponse.json({ error: 'DB unavailable' }, { status: 502 });
  if (r.ok === false) {
    return NextResponse.json({ error: r.error, status: r.status }, { status: statusFor(r) });
  }
  // manual → paid: نفس عقد stripe/crypto — إطلاق حجز CJ خلفياً (fire-and-forget)
  // + sweep */15 كيغطي أي فشل شبكة (fulfill_pick)
  void pbFulfillRegularOrder(orderId);
  return NextResponse.json({ ok: true, message: String(r.message ?? 'Order approved') });
}
