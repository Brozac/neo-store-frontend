#!/usr/bin/env node
// scripts/test_import_browse.mjs — live contract tests for the browse-by-category import (no links)
// ═══════════════════════════════════════════════════════════════════════════════
// Rules: no secrets in output (sha256[:10] fingerprints only) · no wrangler tail ·
// numbers as evidence · full cleanup after the run (real DELETE via d1-realtime-sync).
// Point cost ≈ 50 (one listV2 page) + ~10/product commit attempts + 0 (comments precheck).
// ═══════════════════════════════════════════════════════════════════════════════
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

const BASE = 'https://laclarc.com';
const fp = (s) => createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 10);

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
  console.error('FATAL: ADMIN_EMAIL/ADMIN_PASSWORD missing from env');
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
  if (method !== 'GET') headers.origin = BASE; // CSRF guard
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
  try { json = await res.json(); } catch { /* no json */ }
  return { status: res.status, json };
}

// ═══ 1. guards ═══
let bandCountBefore = null;
{
  const r0 = await api('/api/admin/import-cj?count=band', { pw: true });
  bandCountBefore = Number(r0.json?.count ?? 0); // owner's real imports live in the band — never assume empty
}

{
  const r = await api('/api/admin/import-cj?list=cjcats');
  check('GET cjcats without session → 401', r.status === 401, `HTTP ${r.status}`);
}
{
  const r = await api('/api/admin/import-cj?list=page&cats=0DC4DF6F-4EC5-47DF-B20D-863ADF69319F');
  check('GET page without session → 401', r.status === 401, `HTTP ${r.status}`);
}

// ═══ 2. login ═══
{
  const r = await api('/api/admin/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
  const ok = r.status === 200 && !!cookie;
  check('admin login → cookie', ok, `HTTP ${r.status} · cookie=${cookie ? fp(cookie) : 'none'}`);
  if (!ok) process.exit(1);
}

// ═══ 3. source tree (cjcats) ═══
let leaf = null;
{
  const r = await api('/api/admin/import-cj?list=cjcats');
  const cats = Array.isArray(r.json?.categories) ? r.json.categories : [];
  leaf = cats.find((c) => c.slug === 'scarves-and-wraps') || cats[0] || null;
  const ok =
    r.status === 200 &&
    r.json?.ok === true &&
    cats.length >= 500 &&
    cats.every((c) => c.cjCategoryId && c.slug && c.level === 3);
  check(
    'GET ?list=cjcats → all CJ leaves (level 3)',
    ok,
    ok ? `count=${cats.length} · first="${leaf.name}" (${leaf.slug}) cj=${String(leaf.cjCategoryId).slice(0, 8)}…` : `count=${cats.length} HTTP ${r.status}`,
  );
  if (!ok || !leaf) process.exit(1);
}

// ═══ 4. browse one page ═══
let candidates = [];
{
  const r = await api('/api/admin/import-cj', {
    // no params object — build the query string manually to keep order stable
  });
  void r;
  const qs = new URLSearchParams({ list: 'page', cats: leaf.cjCategoryId, page: '1', size: '12', verified: '1', orderBy: '1' });
  const r2 = await api(`/api/admin/import-cj?${qs}`);
  const items = Array.isArray(r2.json?.items) ? r2.json.items : [];
  candidates = items.map((x) => x.pid).filter(Boolean);
  const first = items[0] || {};
  const ok =
    r2.status === 200 &&
    r2.json?.ok === true &&
    items.length >= 1 &&
    first.pid && first.title && first.image && Number(first.estPrice) > 0;
  check(
    'GET ?list=page → browse items with fields',
    ok,
    ok ? `items=${items.length} · total=${r2.json.total} · "${String(first.title).slice(0, 30)}…" est=$${first.estPrice} CJ=$${first.cost} orders=${first.listedNum}` : `HTTP ${r2.status} ${JSON.stringify(r2.json).slice(0, 160)}`,
  );
}
{
  const r = await api('/api/admin/import-cj?list=page&cats=');
  check('GET ?list=page without cats → 400', r.status === 400, `HTTP ${r.status}`);
}

// ═══ 5. gates param validation ═══
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: candidates.slice(0, 1), gates: 'bogus' },
  });
  check("POST gates='bogus' → 400", r.status === 400, `HTTP ${r.status}`);
}

// ═══ 6. preview with premium gates ═══
let reviewedPid = null;
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: candidates.slice(0, 3), gates: 'premium', category: leaf.slug },
  });
  const rs = Array.isArray(r.json?.results) ? r.json.results : [];
  const valid = rs.every((x) => ['preview', 'gated', 'failed'].includes(x.status) && (x.status !== 'gated' || !!x.reason));
  const ok = r.status === 200 && rs.length >= 1 && valid;
  reviewedPid = rs.find((x) => x.status === 'preview')?.pid || rs[0]?.pid || null;
  const gated = rs.filter((x) => x.status === 'gated').map((x) => x.reason);
  check(
    'POST preview gates=premium → preview/gated cards',
    ok,
    ok ? `results=${rs.length} · gated=[${gated.join(',') || 'none'}] · first="${String(rs[0]?.title || '').slice(0, 30)}"` : `HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`,
  );
}
if (!reviewedPid) { console.error('FATAL: no candidate pid'); process.exit(1); }

// ═══ 6b. burst preview regression (owner report 3 Dec: 24-product import died with
//     "CJ envelope 429: QPS limit is 1 time/1second") — 8 pids in ONE request must
//     survive: server-side pacer + 429-aware retries → zero QPS failures. ═══
{
  const burst = candidates.slice(0, 8);
  const t0 = Date.now();
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: burst, gates: 'premium', category: leaf.slug },
  });
  const rs = Array.isArray(r.json?.results) ? r.json.results : [];
  const qpsHits = rs.filter((x) => /429|QPS/i.test(String(x.error || '')));
  const statuses = new Set(rs.map((x) => x.status));
  const ok =
    r.status === 200 &&
    rs.length === burst.length &&
    qpsHits.length === 0 &&
    [...statuses].every((s) => ['preview', 'gated', 'failed'].includes(s)) &&
    rs.filter((x) => x.status === 'failed').length <= 1; // tolerate a non-QPS flake, never a storm
  const durSec = Math.round((Date.now() - t0) / 1000);
  check(
    'burst preview 8 pids (premium) → zero QPS/429 failures',
    ok,
    ok ? `results=${rs.length} · preview=${rs.filter((x) => x.status === 'preview').length} · gated=${rs.filter((x) => x.status === 'gated').length} · failed=${rs.filter((x) => x.status === 'failed').length} · ${durSec}s (pacer ≈ ${(burst.length * 2 * 1.05).toFixed(0)}s)` : `HTTP ${r.status} · qpsHits=${qpsHits.length} · statuses=[${[...statuses].join(',')}] ${durSec}s`,
  );
}

// ═══ 6c. auto target — preview with category:'auto' (owner 3 Dec: products land in
//     their own place automatically). Every mapped card must carry a target with a
//     valid slug; browse-sourced products must resolve via the exact CJ category
//     map (cj-map) — live-probed: /product/query detail carries the leaf UUID. ═══
let autoTargetsSeen = 0;
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: candidates.slice(0, 3), gates: 'none', category: 'auto' },
  });
  const rs = Array.isArray(r.json?.results) ? r.json.results : [];
  const previews = rs.filter((x) => x.status === 'preview');
  autoTargetsSeen = previews.filter((x) => x.target?.method === 'cj-map').length;
  const slugOk = previews.every((x) => /^[a-z0-9-]{1,80}$/.test(String(x.target?.slug || '')));
  // catpath-fix: كل target كيشيل path كامل (l1/l2/l3) كيسالي بالـ slug نفسه
  const pathOk = previews.every((x) => {
    const p = String(x.target?.path || '');
    return p.length > 0 && p.endsWith(String(x.target?.slug || '')) && !p.startsWith('/') && !p.endsWith('/');
  });
  const methodOk = previews.every((x) => ['cj-map', 'keyword', 'fallback'].includes(x.target?.method));
  const ok = r.status === 200 && r.json?.category === 'auto' && previews.length >= 1 && slugOk && pathOk && methodOk && autoTargetsSeen >= 1;
  const byMethod = previews.reduce((m, x) => m.set(x.target.method, (m.get(x.target.method) || 0) + 1), new Map());
  check(
    "POST preview category='auto' → targets resolved (cj-map authoritative)",
    ok,
    ok ? `previews=${previews.length} · methods=${[...byMethod].map(([k, v]) => `${k}:${v}`).join(' ')} · first→${previews[0]?.target?.path}` : `HTTP ${r.status} · category=${r.json?.category} · ${JSON.stringify(rs[0]).slice(0, 140)}`,
  );
}

// ═══ 6d. auto target restricted to the browsed leaf — browse flow sends its leaf
//     as candidates + fallback: placement must stay inside the browsed branch. ═══
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: {
      mode: 'preview',
      lines: candidates.slice(0, 2),
      gates: 'none',
      category: 'auto',
      autoCandidates: leaf.slug,
      autoFallback: leaf.slug,
    },
  });
  const rs = Array.isArray(r.json?.results) ? r.json.results : [];
  const previews = rs.filter((x) => x.status === 'preview');
  const ok = r.status === 200 && previews.length >= 1 && previews.every((x) => x.target?.slug === leaf.slug);
  check(
    'auto + autoCandidates=[leaf] → placement stays in the browsed leaf',
    ok,
    ok ? `previews=${previews.length} · all→${leaf.slug}` : `HTTP ${r.status} · targets=${JSON.stringify(previews.map((x) => x.target?.slug))}`,
  );
}
{
  const r = await api('/api/admin/import-cj', {
    method: 'POST',
    body: { mode: 'preview', lines: candidates.slice(0, 1), gates: 'none', category: 'auto', autoCandidates: 'no-such-cat-xyz' },
  });
  check('auto + unknown autoCandidates slug → 400 bad_category', r.status === 400 && r.json?.error === 'bad_category', `HTTP ${r.status}`);
}

// ═══ 7. commit from browse (walk candidates until one lands) ═══
let bandId = null;
let committedPid = null;
{
  for (const pid of candidates.slice(0, 5)) {
    const r = await api('/api/admin/import-cj', {
      method: 'POST',
      body: { mode: 'commit', lines: [pid], gates: 'none', category: leaf.slug },
    });
    const item = r.json?.results?.[0];
    if (r.status === 200 && item?.status === 'imported' && Number(item.id) >= 1900000000 && Number(item.id) <= 1999999999) {
      bandId = Number(item.id);
      committedPid = pid;
      check('commit browse pid → imported in reserved band', true, `pid=${pid.slice(0, 6)}… id=${bandId} · $${item.price} · purged=${r.json.purged}`);
      break;
    }
    console.log(`  · skip ${pid.slice(0, 8)}… (${item?.status || `HTTP ${r.status}`}${item?.reason ? `:${item.reason}` : ''})`);
  }
  check('at least one browse pid landed in the band', bandId !== null, `bandId=${bandId}`);
}

// ═══ 7b. auto commit — the owner requirement measured end-to-end: a product
//     imported with category:'auto' must land EXACTLY where the engine decided. ═══
let autoBandId = null;
let autoTargetSlug = null;
let autoTargetPath = null;
{
  for (const pid of candidates.slice(0, 5)) {
    const r = await api('/api/admin/import-cj', {
      method: 'POST',
      body: { mode: 'commit', lines: [pid], gates: 'none', category: 'auto' },
    });
    const item = r.json?.results?.[0];
    if (r.status === 200 && item?.status === 'imported' && item?.target?.slug) {
      autoBandId = Number(item.id);
      autoTargetSlug = item.target.slug;
      autoTargetPath = String(item.target.path || item.target.slug);
      check(
        'commit category=auto → imported + target decided',
        true,
        `pid=${pid.slice(0, 6)}… id=${autoBandId} · → ${autoTargetPath} (${item.target.method}) · autoMethods=${JSON.stringify(r.json.autoMethods)}`,
      );
      break;
    }
    console.log(`  · skip ${pid.slice(0, 8)}… (${item?.status || `HTTP ${r.status}`}${item?.reason ? `:${item.reason}` : ''})`);
  }
  check('auto commit landed in the band', autoBandId !== null, `autoBandId=${autoBandId}`);
}
if (autoBandId && autoTargetPath) {
  const res = await fetch(`${BASE}/api/products/${autoBandId}?cb=${Date.now()}`);
  const j = await res.json().catch(() => null);
  const p = j?.product ?? j ?? {};
  // catpath-fix: المخزون هو المسار الكامل (نفس فورما الماستر) — ماشي leaf فقط
  const ok = res.status === 200 && String(p.category) === autoTargetPath;
  check(
    'GET /api/products/{autoBandId} → category === decided full path (zero manual picking)',
    ok,
    ok ? `category=${p.category} · target=${autoTargetPath} · price=${p.price}` : `HTTP ${res.status} · category=${p.category} · expected=${autoTargetPath}`,
  );
}

// ═══ 7c. catpath-fix regression — storefront placement (the owner's complaint):
//     الفئة بالمسار الكامل كتخدم حي (كانت كترمي 500: LIKE or GLOB pattern too
//     complex — حد D1 50 بايت على طول الـ pattern) والمنتوج المستورد كيبان
//     فالصفحة ديالو بالضبط. ═══
if (autoBandId && autoTargetPath) {
  const enc = encodeURIComponent(autoTargetPath);
  const longPathLen = autoTargetPath.length;
  const c1 = await fetch(`${BASE}/api/products?category=${enc}&count=1&cb=${Date.now()}`);
  const j1 = await c1.json().catch(() => null);
  const okCount = c1.status === 200 && Number(j1?.count ?? 0) >= 1;
  check(
    'storefront count for the full-path category → number ≥1 (was 500 on >49-char paths)',
    okCount,
    okCount ? `path=${autoTargetPath} (${longPathLen} chars) → count=${j1?.count}` : `HTTP ${c1.status} · ${JSON.stringify(j1).slice(0, 100)}`,
  );
  const c2 = await fetch(`${BASE}/api/products?category=${enc}&page=1&cb=${Date.now()}`);
  const rows2 = await c2.json().catch(() => null);
  const hasImported = Array.isArray(rows2) && rows2.some((x) => Number(x.id) === autoBandId);
  check(
    'storefront page for the full-path category → imported product visible in its place',
    c2.status === 200 && hasImported,
    hasImported ? `id=${autoBandId} in its page (${rows2.length} rows · path=${longPathLen} chars)` : `HTTP ${c2.status} · rows=${Array.isArray(rows2) ? rows2.length : 'ERR'}`,
  );
}

// ═══ 8. product live on the edge ═══
if (bandId) {
  const res = await fetch(`${BASE}/api/products/${bandId}?cb=${Date.now()}`);
  const j = await res.json().catch(() => null);
  const p = j?.product ?? j ?? {};
  const img = String(p.image_url ?? '');
  const ok = res.status === 200 && String(p.cj_product_id) === committedPid && /^https?:\/\//.test(img) && !img.startsWith('[');
  check('GET /api/products/{bandId} → 200 live + clean image_url', ok, ok ? `category=${p.category} · price=${p.price} · img=${img.slice(0, 40)}…` : `HTTP ${res.status}`);
}

// ═══ 9. admin pages render English-only ═══
{
  const res = await fetch(`${BASE}/admin/import`, { headers: { cookie } });
  const html = await res.text();
  const arabic = (html.match(/[\u0600-\u06FF]/g) || []).length;
  check('/admin/import HTML (with session) → zero Arabic chars', res.status === 200 && arabic === 0, `HTTP ${res.status} · arabic=${arabic} · bytes=${html.length}`);
}
{
  const res = await fetch(`${BASE}/admin/login`);
  const html = await res.text();
  const arabic = (html.match(/[\u0600-\u06FF]/g) || []).length;
  check('/admin/login HTML → zero Arabic chars', res.status === 200 && arabic === 0, `HTTP ${res.status} · arabic=${arabic}`);
}

// ═══ 10. cleanup — real DELETE via d1-realtime-sync ═══
for (const [label, id] of [['manual', bandId], ['auto', autoBandId]]) {
  if (!id) continue;
  const r = await api('/api/admin/d1-realtime-sync', { method: 'POST', pw: true, body: { op: 'DELETE', id } });
  check(`DELETE (${label}) via d1-realtime-sync → existed`, r.status === 200 && r.json?.ok === true, `HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 100)}`);
  const res = await fetch(`${BASE}/api/products/${id}?cb=${Date.now()}`);
  check(`after cleanup (${label}) → 404 (cache-buster)`, res.status === 404, `HTTP ${res.status}`);
}
{
  // Band holds the owner's real imports (24 products since 2 Dec) — the invariant
  // is "no test residue", i.e. count unchanged from the start of this run.
  const r = await api('/api/admin/import-cj?count=band', { pw: true });
  check('band unchanged (no test residue)', r.json?.count === bandCountBefore, `count=${r.json?.count} · before=${bandCountBefore}`);
}

// ═══ summary ═══
const pass = results.filter((x) => x.ok).length;
console.log(`\n═══ RESULT: ${pass}/${results.length} PASS ═══`);
process.exit(pass === results.length ? 0 : 1);
