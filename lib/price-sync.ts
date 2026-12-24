// lib/price-sync.ts — phase-abc: تزامن الأسعار/الستوك مع CJ كل 6 ساعات (البند 7b)
// ═══════════════════════════════════════════════════════════════════════
// العقد من الـ prompt المعتمد: runDailyPriceSync(batch) — دورة عادلة بلا random():
//   · الدفعة: ORDER BY synced_at ASC LIMIT batch — الأقدم كيأول
//     (عدالة دوران → الكاطوگ كيتدور تدريجياً)
//   · الحماية من الـ dead tuples: UPDATE فقط WHERE
//     price IS NOT $new OR stock_status IS NOT $new (null-safe، بلا كتابة بلا تغيير)
//   · updated_at = now() عند التغير فقط — دلالة "آخر تعديل فعلي" كتبقى صافية
//   · [F109] synced_at = كيرسور الدوران (كيتحرك فكل محاولة — نجاح ولا فشل ولا
//     بلا تغيير) — قبل هاد الإصلاح الطابور كان واقف على المنتوجات الميتين عند
//     CJ (1602002 removed from shelves): cjFailures=198/200 فكل دورة.
//   · [F109] sync_fail_count — عداد فشل CJ حاسم (كود envelope، ماشي شبكة/QPS/
//     نقط)؛ ≥ SYNC_MAX_FAILS (default 3) → يتقصى من الدفعات (صفر نقاط CJ).
//     أي نجاح لاحق (سينك ولا visit-refresh) كيرجعو للطابور (العداد → 0).
//   · purge: bump نسخة edge-cache مرة واحدة إذا كاين تغيير + zone purge
//     للـ URLs المتأثرة (≤25 — سقف CF API هو 30)
// ═══════════════════════════════════════════════════════════════════════
import { cjFetch, calculateSellingPrice, parseMaxNumber } from './cf-cj';
import { openRwSql, logSystemEvent } from './cron-db';
import { SQLITE_VARIANT_RETAIL_RECALC } from './variant-pricing';

const BATCH = 200;

export interface PriceSyncResult {
  ok: boolean;
  checked: number;
  updated: number;
  cachePurged: boolean;
  ms: number;
  /** [F109] عدد المنتجات المقصيين (فشل CJ حاسم ≥ SYNC_MAX_FAILS) */
  deadSkipped?: number;
  error?: string;
}

interface CjVariantInv {
  vid?: string;
  inventories?: { inventoryQuantity?: string | number; warehouseCode?: string }[];
  sellPrice?: string | number;
}

interface CjQueryProduct {
  pid?: string;
  sellPrice?: string | number;
  productWeight?: string | number;
  variants?: CjVariantInv[];
}

/** هل المنتج متوفر؟ CJ variant → inventories → inventoryQuantity — fail-open fallback */
function computeStock(variants: CjVariantInv[] | undefined, fallback: boolean): boolean {
  if (!Array.isArray(variants) || variants.length === 0) return fallback;
  for (const v of variants) {
    const invs = Array.isArray(v?.inventories) ? v!.inventories! : [];
    for (const inv of invs) {
      const q = Number(inv?.inventoryQuantity ?? 0);
      if (Number.isFinite(q) && q > 0) return true;
    }
  }
  // كل الـ inventories أرقامها 0/فاضية → نافد — إلا مانقدرش نقرا → الحالة القديمة
  const anyInv = variants.some((v) => Array.isArray(v?.inventories) && v.inventories!.length > 0);
  return anyInv ? false : fallback;
}

/** purge zone cache بالـ URLs الدقيقة — نفس عقد /api/edge-cache-purge (origin-locked)
 * cpu-diet (2026-12-05): زدنا /products/{id} (صفحة ISR ديال المنتج) فالـ عقد —
 * حيت TTL ديال الصفحة ولّى 604800 وبلا purge ديالها التغيير كيتأخر حتى 7 أيام.
 * + chunking 30 URL/طلب (حد CF purge_cache): قبل كيتوقفو عند 15 منتج (30/2)
 * وبقية الـ IDs كيضيعو صامتة — دابا كل الـ IDs كيتفريغو فدفعات. */
export async function purgeZoneFiles(productIds: number[]): Promise<boolean> {
  const token = (process.env.EDGE_PURGE_API_TOKEN || '').trim();
  if (!token || productIds.length === 0) return false;
  const files: string[] = [];
  for (const origin of ['https://laclarc.com', 'https://www.laclarc.com']) {
    for (const id of productIds) {
      files.push(`${origin}/products/${id}`, `${origin}/api/products/${id}`, `${origin}/api/products/${id}/related`);
    }
  }
  let ok = false;
  for (let i = 0; i < files.length; i += 30) {
    const chunk = files.slice(i, i + 30);
    try {
      const res = await fetch('https://api.cloudflare.com/client/v4/zones/234ef6b0c01d0cb85553852a4d0b79a3/purge_cache', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files: chunk }),
        signal: AbortSignal.timeout(10000),
      });
      const j = (await res.json().catch(() => null)) as { success?: boolean } | null;
      ok = j?.success === true || ok;
    } catch {
      // fail-open — نفس عقد اليوم: فشل الـ purge ما كيوقّفش السينك
    }
  }
  return ok;
}

/** bump نسخة edge-cache من env مباشر (بلا getCloudflareContext — سياق كرون) */
export async function bumpVersionFromEnv(env: CfCronEnv): Promise<boolean> {
  const kv = (env.STORE_KV || env.NEXT_INC_CACHE_KV) as
    | { put?: (k: string, v: string) => Promise<void> }
    | undefined;
  if (!kv || typeof kv.put !== 'function') return false;
  try {
    await kv.put('edgecache:catalog_version', `v${Date.now().toString(36)}`);
    return true;
  } catch {
    return false;
  }
}

/** شكل SQL لعميل كرون/ويبهوك — نفس interface ديال CronSql بلا import دائري */
export interface SyncSqlClient {
  unsafe(q: string, p?: unknown[]): Promise<Record<string, unknown>[]>;
}

/**
 * تزامن منتج واحد من CJ — استجواب حي + كتابة مشروطة (ضد dead tuples).
 * مشترك بين cron (runDailyPriceSync) و CJ webhook (PRODUCT/VARIANT/STOCK).
 * @returns true إلا تحدث كتابة فعليّة (القيمة تبدلت)
 */
export async function syncOneProductFromCj(
  sql: SyncSqlClient,
  id: number,
  pid: string,
  currentStock: boolean,
): Promise<boolean> {
  const res = await cjFetch('/product/query', { query: { pid } });
  const envData = res.data;
  const p = (envData?.code === 200 ? envData?.data ?? null : null) as CjQueryProduct | null;
  if (!p || !p.pid) {
    // [F109] نحافظو على كود CJ الحقيقي فالخطأ — السينك كيميّز بيه المنتج الميت
    // (1602002 removed from shelves... = فشل حاسم) على الأعطال المؤقتة
    // (QPS 429 / 1600200 / نقط سالتين / شبكة = بلا عداد)
    const code = typeof envData?.code === 'number' ? envData.code : null;
    const err: Error & { cjCode?: number | null } = new Error(`cj_query_empty code=${code}`);
    err.cjCode = code;
    throw err;
  }

  // 💰 [F108 margin-guard] نفس anchor الاستيراد الجديد: أكبر كلفة بين CJ
  // sellPrice والفاريانتات — السينك هو اللي كيعاير المنتوجات القديمة، فخاصو
  // يضمن الهامش على الفاريانت الأغلى حتى هنا.
  const maxVariantCost = (p.variants ?? []).reduce(
    (m, v) => Math.max(m, parseMaxNumber(v?.sellPrice)),
    0,
  );
  const pricing = calculateSellingPrice(
    Math.max(parseMaxNumber(p.sellPrice), maxVariantCost),
    Number(p.productWeight) || 0,
    null,
  );
  const newPrice = pricing.safePrice;
  const newOriginal = pricing.safeOriginalPrice;
  const newStock = computeStock(p.variants, currentStock);

  // الكتابة الذرية المشروطة — القيم لم تتحرك = صفر كتابة = صفر dead tuples
  // SQLite: IS DISTINCT FROM مدعوم؛ الصيغة هنا IS NOT (null-safe) — كل $N مرة وحدة
  // [F109] synced_at كيتحرك مع الكتابة + عداد الفشل كيرجع 0 (المنتج عاش)
  const upd = await sql.unsafe(
    `UPDATE products
     SET price = $1, original_price = $2, stock_status = $3, updated_at = now(),
         synced_at = now(), sync_fail_count = 0
     WHERE id = $4
       AND (price IS NOT $1
            OR original_price IS NOT $2
            OR stock_status IS NOT $3)
     RETURNING id`,
    [newPrice, newOriginal, newStock, id],
  );
  // 💰 [F107] السعر تبدل فعلاً → معايرة retailPrice لكل الفاريانتات (نفس سياسة
  // الموقع — anchor = السعر الجديد بالضبط · أرضية 9.99 · ceil99 بأعداد صحيحة).
  // بلا هادي، تغيير سعر CJ كان كيخلي anchor الفاريانت قديم → التناقض كيرجع.
  // fail-open: فشل المعايرة ما كيوقفش السينك (السعر الجديد كيبقى مكتوب).
  if (upd.length > 0) {
    try {
      await sql.unsafe(SQLITE_VARIANT_RETAIL_RECALC, [id]);
    } catch (e) {
      console.warn(
        `[price-sync] variant retail recalibration failed for #${id}:`,
        e instanceof Error ? e.message : e,
      );
    }
  } else {
    // [F109] بلا تغيير → غير الكيرسور كيتحرك باش المنتج يخرج من راس الطابور
    // ويدور الكاطوگ كامل قبل ما يتعاود — updated_at ما كيتلمسش (fail-open).
    await sql
      .unsafe(`UPDATE products SET synced_at = now() WHERE id = $1`, [id])
      .catch(() => {});
  }
  return upd.length > 0;
}

// ═══ 🚀 PERF goal-4 (2026-11-24): SWR ديال الثمن عند الزيارة ═══
// PDP/beacon كيشعل تحديث CJ للمنتج المزار فقط — عينة 10% + guard updated_at > 6h
// + قاطع دائرة (3 إخفاقات = off 10 دقايق) + dedupe لكل isolate. بلا version bump
// (باش ما نهدموش كاش الحافة العالمي) — غير zone purge للـ URL ديال المنتج المحدّث.
const _breaker = { fails: 0, openUntil: 0 };
const _recent = new Map<number, number>();

export async function refreshPriceOnVisit(
  pid: number,
  env: CfCronEnv,
): Promise<void> {
  const now = Date.now();
  if (now < _breaker.openUntil) return;
  if (Math.random() >= 0.10) return; // عينة 10% — حماية CJ rate-limit
  if (now - (_recent.get(pid) ?? 0) < 10 * 60_000) return; // مرة/10د لكل isolate
  _recent.set(pid, now);
  if (_recent.size > 500) {
    for (const [k, t] of _recent) { if (now - t > 10 * 60_000) _recent.delete(k); }
    if (_recent.size > 500) _recent.clear();
  }
  const sql = await openRwSql(env);
  if (!sql) return;
  try {
    // guard: غير المنتجات القديمة تحديثاً (سطر مفهرس واحد) — كيمنع burn ديال CJ
    const rows = await sql.unsafe(
      `SELECT id, cj_product_id, stock_status FROM products
       WHERE id = $1 AND cj_product_id IS NOT NULL AND cj_product_id <> ''
         AND updated_at < now() - interval '6 hours'`,
      [pid],
    );
    if (rows.length === 0) return;
    const row = rows[0];
    const changed = await syncOneProductFromCj(
      sql, Number(row.id), String(row.cj_product_id), Boolean(row.stock_status),
    );
    if (changed) await purgeZoneFiles([Number(row.id)]);
    _breaker.fails = 0;
  } catch (e) {
    _breaker.fails += 1;
    if (_breaker.fails >= 3) {
      _breaker.openUntil = Date.now() + 10 * 60_000;
      _breaker.fails = 0;
      console.warn('[price-sync] visit-refresh circuit OPEN 10min:',
        e instanceof Error ? e.message : String(e));
    }
  } finally {
    try { await sql.end({ timeout: 3 }); } catch { /* backstop */ }
  }
}

export async function runDailyPriceSync(env: CfCronEnv, batchSize = BATCH): Promise<PriceSyncResult> {
  const t0 = Date.now();
  const base: PriceSyncResult = { ok: false, checked: 0, updated: 0, cachePurged: false, ms: 0 };
  const sql = await openRwSql(env);
  if (!sql) return { ...base, ms: Date.now() - t0, error: 'rw_unavailable' };

  try {
    // 1) الدفعة — دورة عادلة على الكيرسور synced_at (NULL = جديد/ما تزال ما تسينكاش → أول)
    //    [F109] المنتجات الميتين حاسماً (≥ SYNC_MAX_FAILS) يتقصاو — صفر نقاط CJ عليهم
    const maxFails = Math.max(
      1,
      parseInt(String(process.env.SYNC_MAX_FAILS ?? ''), 10) || 3,
    );
    const rows = await sql.unsafe(
      `SELECT id, cj_product_id, price, original_price, stock_status
       FROM products
       WHERE cj_product_id IS NOT NULL AND cj_product_id <> ''
         AND COALESCE(sync_fail_count, 0) < ${maxFails}
       ORDER BY synced_at ASC
       LIMIT ${Math.max(1, Math.floor(batchSize) || BATCH)}`,
    );
    if (rows.length === 0) {
      await logSystemEvent(sql, 'PRICE_SYNC_DONE', { checked: 0, updated: 0 }, 'info');
      return { ...base, ok: true, ms: Date.now() - t0 };
    }

    const changedIds: number[] = [];
    let checked = 0;
    let cjFailures = 0;
    // 🆕 [F115] عينات أخطاء فsystem_events — التشخيص بلا ما نجيبو worker logs
    const errSamples: { id: number; code: number | null; msg: string }[] = [];

    for (const row of rows) {
      const pid = String(row.cj_product_id ?? '').trim();
      const id = Number(row.id);
      if (!pid || !Number.isFinite(id)) continue;
      checked++;
      try {
        const updated = await syncOneProductFromCj(sql, id, pid, Boolean(row.stock_status));
        if (updated) {
          changedIds.push(id);
        } else {
          // 🆕 [F115] سليم وبلا تغيير → دوّر الكيرسور حتى هوما — وإلا كيبقاو فالرأس
          // كيتعاود عليهم الاستجواب فكل دورة (نقاط CJ على نفس القيم بلا فايدة).
          try {
            await sql.unsafe(`UPDATE products SET synced_at = now() WHERE id = $1`, [id]);
          } catch { /* fail-open — فشل الدوران ما كيوقّفش الدفعة */ }
        }
      } catch (e) {
        cjFailures++;
        if (errSamples.length < 3) {
          errSamples.push({
            id,
            code: ((e as { cjCode?: number | null } | null)?.cjCode ?? null) as number | null,
            msg: String(e instanceof Error ? e.message : e).slice(0, 180),
          });
        }
        console.warn(
          `[price-sync] product #${id} (${pid}) failed:`,
          e instanceof Error ? e.message : e,
        );
        // [F109] الكيرسور كيتحرك فكل فشل — الطابور عمرو ما يتوقف على منتج واحد.
        // العداد كيزيد غير على فشل CJ حاسم (كود envelope ≠ QPS/نقط/شبكة):
        // المنتج الميت (1602002...) يجمع ≥ SYNC_MAX_FAILS ويتقصى من الدفعات.
        // رجوعه أوتوماتيكي: أي نجاح لاحق كيعاود sync_fail_count = 0.
        const code = (e as { cjCode?: number | null } | null)?.cjCode ?? null;
        // 🆕 [F115] transient أدق: 401 (auth حسابي — auth retry داخلي) + 5xx (عطل طرف CJ)
        // = مؤقتين — المنتوج ما يُقصاش بسبب عطل حسابي/سيرفر. بلا كود (شبكة/abort) = مؤقت برك.
        const transient = code === null || code === 429 || code === 1600200
          || code === 401 || (typeof code === 'number' && code >= 500 && code < 600);
        try {
          await sql.unsafe(
            transient
              ? `UPDATE products SET synced_at = now() WHERE id = $1`
              : `UPDATE products SET synced_at = now(), sync_fail_count = COALESCE(sync_fail_count, 0) + 1 WHERE id = $1`,
            [id],
          );
        } catch {
          /* fail-open — فشل الدوران ما كيوقّفش باقي الدفعة */
        }
      }
    }

    // 2) purge — فقط إذا كاين تغيير فعلي
    let cachePurged = false;
    if (changedIds.length > 0) {
      cachePurged = await bumpVersionFromEnv(env);
      const zoned = await purgeZoneFiles(changedIds);
      cachePurged = cachePurged || zoned;
    }

    // 🚀 PERF 2026-11-24: عمّر category_images_mv (بديل الـ LATERAL 32s/نداء) — best-effort
    //    بلا ما يطيح السينك إلا فشل (fail-open، نفس عقد الـ purge).
    try {
      await sql.unsafe('SELECT refresh_category_images()');
    } catch (mvErr) {
      console.warn('[price-sync] category_images_mv refresh failed (fail-open):',
        mvErr instanceof Error ? mvErr.message : String(mvErr));
    }

    // [F109] مراقبة — شحال من منتج مقصي دابا (ميت حاسماً عند CJ)
    let deadSkipped = 0;
    try {
      const dRow = await sql.unsafe(
        `SELECT COUNT(*) AS n FROM products
         WHERE cj_product_id IS NOT NULL AND cj_product_id <> ''
           AND COALESCE(sync_fail_count, 0) >= ${maxFails}`,
      );
      deadSkipped = Number(dRow[0]?.n ?? 0) || 0;
    } catch {
      /* fail-open */
    }

    // 🆕 [F115] عينات أخطاء الدورة → system_events (warning) — التشخيص فوري بلا logs
    if (errSamples.length > 0) {
      try {
        await logSystemEvent(sql, 'PRICE_SYNC_ERROR', { samples: errSamples, cjFailures, checked }, 'warning');
      } catch { /* fail-open */ }
    }

    await logSystemEvent(
      sql,
      'PRICE_SYNC_DONE',
      { checked, updated: changedIds.length, changedIds: changedIds.slice(0, 25), cjFailures, cachePurged, deadSkipped, maxFails },
      'info',
    );
    return {
      ok: true,
      checked,
      updated: changedIds.length,
      cachePurged,
      deadSkipped,
      ms: Date.now() - t0,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[price-sync] failed:', msg);
    return { ...base, ms: Date.now() - t0, error: msg };
  } finally {
    try { await sql.end({ timeout: 3 }); } catch { /* backstop */ }
  }
}
