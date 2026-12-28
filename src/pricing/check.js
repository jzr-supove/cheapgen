// `prices --check`: compares each bundled price with its live source. It never
// needs a key and never names the environment variable that would supply one.
import { ADAPTERS } from '../providers/index.js';
import { endpointPath } from '../providers/common.js';
import { loadKiePriceList, kieUnitPrice } from '../providers/kie-price-list.js';
import { liveToPricing, hasLivePrice } from '../providers/fal.js';
import { loadReplicatePricing, replicateUnitPrice } from '../providers/replicate-pricing.js';
import { buildCanonicalRequest, DEFAULTS } from '../request.js';
import { entryFor } from '../catalog.js';
import { priceAt } from './sale.js';

export const SAME_WITHIN = 0.005;
const STATUSES = ['same', 'changed', 'missing', 'unavailable', 'unchecked'];

const UNIT = { perSecond: 'second', perImage: 'image', perToken: '1k tokens' };

/** A price for a request with an input video: a with-video rate, or an edit or extend price. */
export const isInputVideoPrice = (e) => e.when?.videoInput === true || e.mode === 'video-edit' || e.mode === 'video-extend';

/** The entry's unit price (per second, per image or per 1k tokens), or null for other types. */
export function unitPriceOf(pricing) {
  if (pricing.type === 'perSecond' || pricing.type === 'perImage') return pricing.usd;
  if (pricing.type === 'perToken') return pricing.usdPer1kTokens;
  return null;
}

const first = (v) => (Array.isArray(v) ? v[0] : v);

/** A canonical request for the entry: its `when`, the tool's defaults for the rest. */
function requestFor(catalog, e, cwd) {
  const model = catalog.models[e.model];
  const flags = { prompt: 'price check' };
  if (model.kind === 'video') {
    flags.res = first(e.when?.resolution) ?? (model.resolutions.includes(DEFAULTS.resolution) ? DEFAULTS.resolution : model.resolutions[0]);
    if (e.mode === 'image-to-video') flags.image = 'https://example.com/first-frame.png';
  } else {
    if (e.when?.size) flags.size = first(e.when.size);
    if (e.mode === 'image-edit') flags.image = ['https://example.com/input.png'];
  }
  if (!model.aspectRatios.includes(DEFAULTS.aspectRatio) || e.mode === 'image-edit') {
    flags.aspect = model.aspectRatios.includes(DEFAULTS.aspectRatio) ? DEFAULTS.aspectRatio : model.aspectRatios[0];
  }
  // Variant prices are checked whatever the user's setting is.
  return buildCanonicalRequest(e.model, flags, catalog, { cwd, requirePrompt: false, allowVariants: true });
}

/**
 * @param {object} app      the CLI app object
 * @param {object[]} entries prices.json entries to check
 * @returns {Promise<object[]>} one result per entry
 */
export async function checkPrices(app, entries) {
  const { io } = app;
  const now = io.now();
  const base = { fetch: io.fetch, now: io.now, sleep: io.sleep, homedir: io.homedir, memo: app.liveMemo };
  const falPrices = await loadFalPrices(app, entries, base);
  const results = [];
  for (const e of entries.map((x) => priceAt(x, now))) {
    const bundledUsd = unitPriceOf(e.pricing);
    const out = (status, fields = {}) => ({ provider: e.provider, model: e.model, mode: e.mode, when: e.when,
      bundledUsd, liveUsd: null, unit: UNIT[e.pricing.type] ?? e.pricing.type, status, reason: null, ...fields });
    const compare = (liveUsd) => {
      if (typeof liveUsd !== 'number' || !Number.isFinite(liveUsd)) return out('unavailable', { reason: 'no usable price in the answer' });
      const same = Math.abs(liveUsd - bundledUsd) <= SAME_WITHIN * Math.abs(bundledUsd);
      return out(same ? 'same' : 'changed', { liveUsd });
    };
    if (bundledUsd === null) {
      results.push(out('unchecked', { reason: `a ${e.pricing.type} price can't be compared with a unit price` }));
      continue;
    }
    try {
      results.push(await checkOne(app, e, base, out, compare, falPrices));
    } catch {
      results.push(out('unavailable', { reason: 'the live source didn\'t answer' }));
    }
  }
  return results;
}

const falComparable = (app, e) => e.provider === 'fal' && !isInputVideoPrice(e) && unitPriceOf(e.pricing) !== null && hasLivePrice(e)
  && Boolean(app.catalog.models[e.model]?.providers.fal);

const falEndpoint = (app, e) => {
  const request = requestFor(app.catalog, e, app.io.cwd);
  return endpointPath(request, entryFor(app.catalog, 'fal', request));
};

/** Every fal price the check needs, in one request, and why fal gave none (null when it answered). */
async function loadFalPrices(app, entries, base) {
  const wanted = entries.filter((e) => falComparable(app, e));
  if (!app.keys.fal || wanted.length === 0) return { prices: new Map(), failure: null, notFound: new Set() };
  try {
    return await ADAPTERS.fal.priceLookup(wanted.map((e) => falEndpoint(app, e)), { ...base, key: app.keys.fal });
  } catch {
    return { prices: new Map(), failure: 'no answer', notFound: new Set() };
  }
}

/** Why fal's pricing API gave no price for an entry. */
function falUnavailable(failure) {
  if (failure === 'no answer') return 'fal\'s pricing API didn\'t answer';
  if (failure) return `fal's pricing API answered ${failure}`;
  return 'no usable price from fal\'s pricing API';
}

async function checkOne(app, e, base, out, compare, falPrices) {
  // The check prices a request with no input video, which would compare a with-video, edit or
  // extend price against the plain rate. Replicate's video_in tier and Kie's "with video" rows
  // are read directly.
  if (!['replicate', 'kie'].includes(e.provider) && isInputVideoPrice(e)) {
    return out('unchecked', { reason: 'an input-video price is checked by hand' });
  }
  if (e.provider === 'kie') {
    const description = e.live?.kieDescription;
    if (!description) return out('unchecked', { reason: 'no Kie price-list row on record' });
    const rows = await loadKiePriceList(base);
    if (!rows) return out('unavailable', { reason: 'Kie\'s price list didn\'t answer' });
    const live = kieUnitPrice(rows, description, e.pricing.type);
    if (live !== null) return compare(live);
    // `live.unlisted`: the day Kie took the row off its public list while still selling the model.
    // Its absence is expected; the row is compared again as soon as it is back.
    if (e.live.unlisted) return out('unchecked', { reason: 'Kie sells it but doesn\'t list its price; checked by hand' });
    return out('missing', { reason: `no "${description}" row with a matching unit` });
  }
  if (e.provider === 'replicate') {
    const hint = e.live?.replicate;
    const modelId = app.catalog.models[e.model]?.providers.replicate?.id;
    if (!hint || !modelId) return out('unchecked', { reason: 'no Replicate price tier on record' });
    const page = await loadReplicatePricing(base, modelId);
    if (page.error) return out('unavailable', { reason: page.error });
    const live = replicateUnitPrice(page.config, hint);
    return live === null
      ? out('missing', { reason: `no tier ${JSON.stringify(hint.tier)} with a ${hint.metric} price` })
      : compare(live);
  }

  const key = app.keys[e.provider];
  if (!key) return out('unchecked', { reason: 'needs a key' });
  const ctx = { ...base, key };
  const request = requestFor(app.catalog, e, app.io.cwd);
  // An image edit needs the provider's edit block (endpoint, image field), which entryFor attaches.
  const entry = entryFor(app.catalog, e.provider, request);
  if (!entry) return out('unchecked', { reason: `${e.provider} doesn't list ${e.model}` });

  // Both price one whole request: WaveSpeed's price API and Higgsfield's estimate endpoint.
  if (e.provider === 'wavespeed' || e.provider === 'higgsfield') {
    const adapter = ADAPTERS[e.provider];
    const live = await adapter.livePrice(request, ctx, { entry });
    if (!live) return out('unavailable', { reason: `${adapter.displayName}'s price API didn't answer` });
    if (e.pricing.type === 'perSecond') return compare(live.usd / request.duration);
    if (e.pricing.type === 'perImage') return compare(live.usd / request.count);
    return out('unchecked', { reason: `a ${e.pricing.type} price can't be compared with ${adapter.displayName}'s request price` });
  }

  if (e.provider === 'fal') {
    if (!hasLivePrice(e)) return out('unchecked', { reason: 'fal\'s pricing API gives only the base price' });
    const endpoint = endpointPath(request, entry);
    const p = falPrices.prices.get(endpoint);
    if (!p && falPrices.notFound?.has(endpoint)) {
      return out('unchecked', { reason: 'fal\'s pricing API has no price for this endpoint' });
    }
    if (!p) return out('unavailable', { reason: falUnavailable(falPrices.failure) });
    const pricing = liveToPricing(p.unit, p.unitPrice, e.pricing);
    if (!pricing || pricing.type !== e.pricing.type) {
      return out('unchecked', { reason: `fal prices this per ${p.unit}, which doesn't match a ${e.pricing.type} price` });
    }
    return compare(unitPriceOf(pricing));
  }
  return out('unchecked', { reason: 'no price API' });
}

export function summarize(results) {
  const summary = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of results) summary[r.status] += 1;
  return summary;
}
