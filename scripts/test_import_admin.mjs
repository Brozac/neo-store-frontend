#!/usr/bin/env node
// scripts/test_import_admin.mjs — اختبار العقد الحي لقسم الاستيراد الجديد (بعد deploy fc7ab3d3)
// ═══════════════════════════════════════════════════════════════════════════════
// القواعد: لا سرّات في المخرجات (بصمة sha256[:10] برك) · لا wrangler tail ·
// النتائج بالأرقام · التنظيف الكامل بعد الاختبار (DELETE حقيقي عبر d1-realtime-sync).
// ═══════════════════════════════════════════════════════════════════════════════
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

const BASE = 'https://laclarc.com';
const fp = (s) => createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 10);

// ─── creds من .phasec.env (أسماء برك في المخرجات) ───
for (const p of ['/tmp/my-project/.phasec.env', '.env', '../.env']) {
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  break;
}
const EMAIL = (process.env.ADMIN_EMAIL || '').trim();
const PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
if (!EMAIL || !PASSWORD) {
  console.error('FATAL: ADMIN_EMAIL/ADMIN_PASSWORD ما كايناش فالبيئة');
  process.exit(1);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

let cookie = null;

async function api(pathname, { method = 'GET', body, pw, badPw } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (pw) headers['x-admin-password'] = badPw ? `${PASSWORD}-wrong` : PASSWORD;
  if (method !== 'GET') headers.origin = BASE; // CSRF guard — Origin مسموح
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie && setCookie.includes('admin_token_next=')) {
    const m = setCookie.match(/admin_token_next=[^;]+/);
    if (m) cookie = m[0];
  }
  let json = null;
  try { json = await res.json(); } catch { /* بلا JSON */ }
  return { status: res.status, json };
}

// ═══ 1. الحواجز ═══
{
  const r = await api('/api/admin/import-cj', { method: 'POST', body: { mode: 'preview', lines: [] } });
  check('POST بلا جلسة → 401', r.status === 401, `HTTP ${r.status}`);
}
{
  const r = await api('/api/admin/import-cj?count=band', { pw: true, badPw: true });
  check('GET band بكلمة سر غالطة → 401', r.status === 401, `HTTP ${r.status}`);
}
{
  const r = await api('/api/admin/import-cj?count=band');
  check('GET band بلا سر → 401', r.status === 401, `HTTP ${r.status}`);
}

// ═══ 2. الدخول ═══
{
  const r = await api('/api/admin/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
  const ok = r.status === 200 && !!cookie;
  check('admin login → كوكي', ok, `HTTP ${r.status} · cookie=${cookie ? fp(cookie) : 'none'}`);
  if (!ok) process.exit(1);
}

// ═══ 3. النطاق قبل الاختبار ═══
{
  const r = await api('/api/admin/import-cj?count=band', { pw: true });
  check('GET ?count=band → عقد {ok,band,count}', r.status === 200 && r.json?.ok === true && Array.isArray(r.json.band), `count=${r.json?.count}`);
}

// ═══ 4. pid جديد من جسر cj-live ═══
let pid = null;
{
  const res = await fetch(`${BASE}/api/cj-live/search?q=kitchen%20organizer&page=1`);
  const j = await res.json().catch(() => null);
  const p = Array.isArray(j?.products) ? j.products.find((x) => x?.pid) : null;
  pid = p?.pid ?? null;
  check('cj-live search → pid جديد', !!pid, pid ? `pid=${pid.slice(0, 6)}…` : `HTTP ${res.status}`);
  if (!pid) process.exit(1);
}

// ═══ 5. معاينة — سطر صالح + سطر مرفوض ═══
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: [`https://cjdropshipping.com/product/x-p-${pid}.html`, '# تعليق', 'بلا معنى'] },
  });
  const card = r.json?.results?.[0];
  const ok =
    r.status === 200 &&
    r.json?.parsed === 1 &&
    r.json?.rejected?.length === 1 &&
    card?.status === 'preview' &&
    !!card?.title &&
    Number(card?.price) > 0 &&
    Number(card?.imagesCount) > 0;
  check(
    'preview → بطاقة كاملة (تسعير محسوب) + سطر مرفوض',
    ok,
    ok ? `"${card.title.slice(0, 30)}…" $${card.price} · ${card.imagesCount} صور · ${card.variantsCount} variant` : `parsed=${r.json?.parsed} rejected=${JSON.stringify(r.json?.rejected)} card=${JSON.stringify(card).slice(0, 200)}`,
  );
}

// ═══ 5b. السعر اليدوي "pid | سعر" يغلب معادلة التسعير ═══
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: [`${pid} | 24.99`] },
  });
  const card = r.json?.results?.[0];
  check('preview بسعر يدوي → price=24.99', r.status === 200 && card?.price === 24.99, `price=${card?.price}`);
}

// ═══ 6. فئة غالطة → bad_category ═══
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: [pid], category: 'no-such-cat-xyz' },
  });
  check('فئة غير موجودة → 400 bad_category', r.status === 400 && r.json?.error === 'bad_category', `HTTP ${r.status}`);
}

// ═══ 7. commit ═══
let bandId = null;
{
  const r = await api('/api/admin/import-cj', { method: 'POST', body: { mode: 'commit', lines: [pid] } });
  const item = r.json?.results?.[0];
  const ok = r.status === 200 && item?.status === 'imported' && Number(item?.id) >= 1900000000 && Number(item?.id) <= 1999999999;
  bandId = ok ? Number(item.id) : null;
  check('commit → imported فالنطاق المحجوز', ok, ok ? `id=${bandId} · $${item.price} · purged=${r.json.purged}` : JSON.stringify(r.json).slice(0, 200));
}

// ═══ 8. الاستيراد المزدوج → skipped ═══
{
  const r = await api('/api/admin/import-cj', { method: 'POST', body: { mode: 'commit', lines: [pid] } });
  const item = r.json?.results?.[0];
  check('commit مكرر → skipped بنفس id', r.status === 200 && item?.status === 'skipped' && Number(item?.id) === bandId, `status=${item?.status} id=${item?.id}`);
}

// ═══ 9. list=band → الصف كامل بالأعمدة ═══
{
  const r = await api('/api/admin/import-cj?list=band', { pw: true });
  const row = (r.json?.rows || [])[0];
  const ok = r.status === 200 && r.json?.count === 1 && String(row?.cj_product_id) === pid && row?.variants !== undefined && row?.facet_colors !== undefined;
  check('GET ?list=band → صف كامل (variants+facets)', ok, ok ? `cj=${String(row.cj_product_id).slice(0, 6)}… · variants=${JSON.parse(row.variants).length} · facet_colors=${row.facet_colors || '-'}` : `count=${r.json?.count}`);
}

// ═══ 10. المنتوج حي فالموقع ═══
{
  const res = await fetch(`${BASE}/api/products/${bandId}?cb=${Date.now()}`);
  const j = await res.json().catch(() => null);
  const p = j?.product ?? j ?? {};
  const img = String(p.image_url ?? '');
  const ok =
    res.status === 200 &&
    String(p.cj_product_id) === pid &&
    /^https?:\/\//.test(img) &&
    !img.startsWith('['); // درس productImage-as-JSON-array — image_url خاصو URL نظيف
  check('GET /api/products/{bandId} → 200 حي + image_url نظيف', ok, ok ? `price=${p.price} · category=${p.category} · img=${img.slice(0, 40)}…` : `HTTP ${res.status} · img=${img.slice(0, 60)}`);
}

// ═══ 11. التنظيف — DELETE حقيقي عبر d1-realtime-sync (نفس عقد الـ watcher) ═══
{
  const r = await api('/api/admin/d1-realtime-sync', { method: 'POST', pw: true, body: { op: 'DELETE', id: bandId } });
  check('DELETE عبر d1-realtime-sync → existed', r.status === 200 && r.json?.ok === true, `HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`);
}
{
  const res = await fetch(`${BASE}/api/products/${bandId}?cb=${Date.now()}`);
  check('بعد التنظيف → 404 (cache-buster)', res.status === 404, `HTTP ${res.status}`);
}
{
  const r = await api('/api/admin/import-cj?count=band', { pw: true });
  check('النطاق رجع خاوي', r.json?.count === 0, `count=${r.json?.count}`);
}

// ═══ الخلاصة ═══
const pass = results.filter((x) => x.ok).length;
console.log(`\n═══ النتيجة: ${pass}/${results.length} PASS ═══`);
process.exit(pass === results.length ? 0 : 1);
