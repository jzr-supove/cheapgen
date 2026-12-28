// Prices one request on one provider: live price if the provider has a price
// API and a key, else a cached live price younger than 24 hours, else the bundled table.
import { cost } from './formulas.js';
import { pricedRequest } from '../request.js';
import { entryFor } from '../catalog.js';
import { priceAt, saleAt, withoutSale } from './sale.js';

export const STALE_AFTER_DAYS = 14;
/** A live price this close to the sale price, relatively, is the sale price. */
const SALE_WITHIN = 0.005;
const DAY_MS = 24 * 60 * 60 * 1000;

const isoDate = (d) => d.toISOString().slice(0, 10);

export function ageInDays(verifiedOn, now) {
  return Math.floor((now.getTime() - Date.parse(`${verifiedOn}T00:00:00Z`)) / DAY_MS);
}

const SOURCE_MODES = new Set(['video-edit', 'video-extend']);

function whenMatches(when, request) {
  return Object.entries(when ?? {}).every(([k, v]) =>
    (Array.isArray(v) ? v.includes(request[k]) : request[k] === v));
}

/** The most specific prices.json entry for this provider and request, or null. */
export function matchEntry(entries, providerId, request) {
  let best = null;
  let bestScore = -1;
  for (const e of entries) {
    if (e.provider !== providerId || e.model !== request.model) continue;
    if (e.mode !== '*' && e.mode !== request.mode) continue;
    // Editing or extending a video is priced only by an entry for that mode, and a reference
    // video only by a with-video entry: a plain video rate would be wrong for either.
    if (SOURCE_MODES.has(request.mode) && e.mode !== request.mode) continue;
    if (request.videoInput && !SOURCE_MODES.has(request.mode) && e.when?.videoInput !== true) continue;
    if (!whenMatches(e.when, request)) continue;
    const score = Object.keys(e.when ?? {}).length * 2 + (e.mode === '*' ? 0 : 1);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

/**
 * The price table's price at `now`: the regular one once a sale has ended.
 * @returns {{ usd: number|null, source: 'bundled', verifiedOn?: string, ageDays?: number, entry?: object, reason?: string,
 *   sale?: { endsAt: string, regularUsd: number } }}
 *   `sale`: while a sale is on, with this request's cost at the regular price
 */
export function bundledPrice(catalog, providerId, request, now) {
  const entry = priceAt(matchEntry(catalog.prices.entries, providerId, request), now);
  if (!entry) return { usd: null, source: null, reason: 'no price on record for this request' };
  let usd;
  try {
    usd = cost(entry.pricing, pricedRequest(request), catalog.frameSizes);
  } catch (err) {
    return { usd: null, source: null, reason: err.message };
  }
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
    return { usd: null, source: null, reason: 'the price on record gives no usable cost for this request' };
  }
  const sale = saleAt(entry, now);
  return { usd, source: 'bundled', verifiedOn: entry.verifiedOn, ageDays: ageInDays(entry.verifiedOn, now), entry, sourceUrl: entry.sourceUrl,
    ...(sale ? { sale: { endsAt: sale.endsAt, regularUsd: cost(withoutSale(entry).pricing, pricedRequest(request), catalog.frameSizes) } } : {}) };
}

export function cacheKey(providerId, r) {
  return [providerId, r.model, r.mode, r.resolution ?? r.size, r.aspectRatio,
    r.autoDuration ? 'auto' : r.duration, r.audio, r.count, r.image ? 'img' : '',
    ...(r.images ? [`in${r.images.length}`, r.inputPixels ?? '?', r.effectiveAspect ?? '?',
      r.images.map((i) => (i.isLocal ? `${i.width}x${i.height}` : 'url')).join(',')] : []),
    ...(r.videoInput ? [`v${r.refVideos?.length ?? 1}`, r.inputSeconds ?? '?',
      (r.refVideos ?? (r.sourceVideo ? [r.sourceVideo] : [])).map((v) => v.seconds ?? 'url').join(',')] : []),
    ...(r.finish ? ['finish'] : [])].join('|');
}

/**
 * @param {object} p
 * @param {object} p.adapter
 * @param {object} p.request
 * @param {object} p.catalog
 * @param {object|null} p.ctx    adapter context with a key; null means "no live lookup"
 * @param {object} p.cache
 * @param {Date} p.now
 */
export async function priceFor({ adapter, request, catalog, ctx, cache, now }) {
  const bundled = bundledPrice(catalog, adapter.id, request, now);
  // The sale is named only when the price given is the sale's.
  const onSale = (usd) => bundled.sale && usd !== null && Math.abs(usd - bundled.usd) <= SALE_WITHIN * bundled.usd;
  const result = (fields) => ({ provider: adapter.id, notes: [], ...fields, ...(onSale(fields.usd) ? { sale: bundled.sale } : {}) });

  if (ctx && adapter.livePrice) {
    const key = cacheKey(adapter.id, request);
    let live = null;
    try {
      live = await adapter.livePrice(request, ctx, { entry: entryFor(catalog, adapter.id, request),
        bundled, frameSizes: catalog.frameSizes });
    } catch { live = null; }
    if (live && typeof live.usd === 'number' && Number.isFinite(live.usd)) {
      // A price read during a sale isn't used after it, even once the table no longer has the sale.
      cache.set(key, live.usd, now, bundled.sale?.endsAt);
      return result({ usd: live.usd, source: 'live', verifiedOn: isoDate(now), ageDays: 0 });
    }
    const hit = cache.get(key, now);
    if (hit) {
      return result({ usd: hit.usd, source: 'cache', verifiedOn: hit.at.slice(0, 10), ageDays: ageInDays(hit.at.slice(0, 10), now) });
    }
  }
  if (bundled.usd === null) return result({ usd: null, source: null, verifiedOn: null, reason: bundled.reason });
  return result({ usd: bundled.usd, source: 'bundled', verifiedOn: bundled.verifiedOn, ageDays: bundled.ageDays });
}

/**
 * Warnings for bundled prices older than 14 days. None when the table was downloaded from GitHub
 * within 14 days (`tableFetchedAt`): the daily job only re-dates a price when it changes, so an
 * old date there means "unchanged since", not "not checked since".
 */
export function staleWarnings(quotes, { tableFetchedAt = null, now = null } = {}) {
  if (tableFetchedAt && now) {
    const age = now.getTime() - Date.parse(tableFetchedAt);
    if (age >= 0 && age <= STALE_AFTER_DAYS * DAY_MS) return [];
  }
  const byDate = new Map();
  for (const q of quotes) {
    if (q.source === 'bundled' && q.ageDays > STALE_AFTER_DAYS) {
      if (!byDate.has(q.verifiedOn)) byDate.set(q.verifiedOn, { age: q.ageDays, providers: [] });
      byDate.get(q.verifiedOn).providers.push(q.provider);
    }
  }
  return [...byDate].map(([date, { age, providers }]) =>
    `bundled prices for ${providers.join(', ')} were last verified on ${date} (${age} days ago) and may be out of date; `
    + 'run `cheapgen prices --check`');
}
