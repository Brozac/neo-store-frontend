// GET /api/payment/gateways — Phase II (proxy → fallback: payment_gateways من D1)
// نفس الباك: fail-closed — خطأ DB = { enabled: [] } (ماشي كل البوابات!)
// الجدول حي في laclarc-catalog (admin route كيتأكد منه) — stripe/crypto/baridimob.
import { NextResponse } from 'next/server';
import { pbProxy } from '@/lib/pb/pb-proxy';
import { getD1 } from '@/lib/d1';
import { d1All } from '@/lib/admin-d1';

export const dynamic = 'force-dynamic';

let gwCache: { keys: string[]; expiry: number } | null = null;

export async function GET(request: Request) {
  // 1) proxy — معطّل افتراضياً (PB_BACKEND_URL='' → null فوري — عقد محفوظ)
  const proxied = await pbProxy(request, '/api/payment/gateways');
  if (proxied) return proxied;

  // 2) fallback — payment_gateways من D1 (الحافة)
  try {
    const now = Date.now();
    if (gwCache && now < gwCache.expiry) {
      return NextResponse.json({ enabled: gwCache.keys });
    }
    const db = await getD1();
    if (!db) return NextResponse.json({ enabled: [] });
    const rows = await d1All(
      db,
      'SELECT gateway_key, enabled FROM payment_gateways ORDER BY id ASC',
    );
    // 🔧 ops-fix (2026-11-24) · 🆕 F118 (2026-12-29): البوابات اللي الـ Worker كيخدمها نيشان —
    //   stripe    → /api/create-checkout-session + /api/payment/verify-session (JIT)
    //   crypto    → /api/payment/crypto (فاتورة NowPayments أصلية + callback + verify)
    //   baridimob → /api/payment/manual (إيصال BaridiMob/CCP → manual_orders)
    //   zelle     → /api/payment/manual (method=zelle — إيصال Zelle USA بالدولار → manual_orders)
    const WORKER_SERVED = new Set(['stripe', 'crypto', 'baridimob', 'zelle']);
    const keys = rows
      .filter((r) => r.enabled)
      .map((r) => String(r.gateway_key))
      .filter((k) => WORKER_SERVED.has(k));
    gwCache = { keys, expiry: now + 30000 }; // 30s — نفس الباك
    return NextResponse.json({ enabled: keys });
  } catch (e) {
    // 🛡️ بلا صمت — الفشل كيبان فالـ tail (درس 2026-11-19: الـ catch الصامت عوّر 3 ساعات)
    console.warn('[pb-gateways] fallback failed:',
      e instanceof Error ? e.message : e);
    return NextResponse.json({ enabled: [] }); // fail-closed
  }
}
