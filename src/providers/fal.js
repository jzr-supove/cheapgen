// fal adapter. API: https://docs.fal.ai (queue API).
// fal doesn't charge for 5xx failures but may charge for 422 validation errors.
// The balance needs a key with billing:usage:read; without it the balance is unknown.
import { http, describeBody } from '../http.js';
import { SubmitUnknown } from './errors.js';
import { postJob, getJson, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, imageFields, editImages, optionFields, endpointPath, finishFields } from './common.js';
import { cost } from '../pricing/formulas.js';
import { pricedRequest, promptFor } from '../request.js';

const QUEUE = 'https://queue.fal.run';
const API = 'https://api.fal.ai/v1';
const MAX_ENDPOINTS = 50; // per pricing request
const SINGLE_ASK_PAUSE_MS = 1_500; // between one-endpoint pricing requests after a rejected batch
const RATE_LIMIT_WAIT_MS = 60_000; // the longest wait before asking the rate-limited ones again
const RATE_LIMIT_WAITS = 2; // fal can refuse again after the wait it asked for
const STORAGE = 'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3';

/** How long fal asks to wait after a 429, at most a minute; a minute when it doesn't say. */
function rateLimitWait(res) {
  const seconds = Number(res.headers?.get?.('retry-after') ?? NaN);
  return seconds > 0 ? Math.min(seconds * 1000, RATE_LIMIT_WAIT_MS) : RATE_LIMIT_WAIT_MS;
}

const auth = (ctx) => ({ Authorization: `Key ${ctx.key}` });

const endpointOf = endpointPath;

const VIDEO_INPUTS = { first: 'image_url', last: 'end_image_url', refImages: 'image_urls', refAudio: 'audio_urls',
  refVideos: 'video_urls', source: { field: 'video_urls', list: true } };

/**
 * The endpoint whose unit price applies. fal has one price per endpoint, and a reference
 * endpoint's can't tell a request with reference video from one without; with images and audio
 * only, the rate is the text-to-video one.
 */
const pricedEndpoint = (r, entry) => endpointOf(r.mode === 'reference-to-video' ? { ...r, mode: 'text-to-video' } : r, entry);

/** fal's queue status URLs use the app id: the first two segments of the endpoint. */
const appIdOf = (endpoint) => endpoint.split('/').slice(0, 2).join('/');

/**
 * fal's API gives one base price per endpoint. Sizes and resolutions billed at another rate (a
 * dearer size, or Seedance's cheaper per-token 4k rate) are marked `live.falUnitPrice: false` in
 * the price data, and use the bundled price.
 */
export const hasLivePrice = (priceEntry) => priceEntry?.live?.falUnitPrice !== false;

/** Maps a unit price from fal's pricing API onto our bundled formula. */
export function liveToPricing(unit, unitPrice, bundledPricing) {
  const u = String(unit ?? '').toLowerCase();
  if (/^(second|seconds|sec)$/.test(u)) return { type: 'perSecond', usd: unitPrice };
  if (/^(image|images)$/.test(u)) {
    // The unit price is the output image; an input-image fee on record still applies.
    return { type: 'perImage', usd: unitPrice, ...(bundledPricing?.inputFee ? { inputFee: bundledPricing.inputFee } : {}) };
  }
  if (/token/.test(u) && bundledPricing?.type === 'perToken') {
    // fal's units look like "1000 tokens" or "1m tokens" (fal.ai/pricing.md).
    const per1k = /\b(1m|1 ?million|1,?000,?000)\b/.test(u) ? unitPrice / 1000
      : /\b(1k|1,?000|thousand)\b/.test(u) ? unitPrice : null;
    return per1k === null ? null : { ...bundledPricing, usdPer1kTokens: per1k };
  }
  return null;
}

export default {
  id: 'fal',
  displayName: 'fal',
  envVar: 'FAL_KEY',
  billing: { failedJobCharged: false, validationErrorMayCharge: true },
  /** A draft is finished by the `draft_id` in its result, not by its request id. */
  draftIdInResult: true,

  buildRequest(r, inputs) {
    const { entry, imageUrls } = inputs;
    // fal names inputs in the prompt as @Image1, @Audio1.
    const body = r.finish ? finishFields(r, entry) : r.kind === 'image'
      ? { prompt: r.prompt, ...imageFields(r, entry, 'resolution'), ...editImages(r, entry, imageUrls), ...optionFields(r) }
      : { prompt: promptFor(r, 'plain'), ...videoFields(r, { durationAsString: true, entry }),
          ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r) };
    return { method: 'POST', url: `${QUEUE}/${endpointOf(r, entry)}`, body };
  },

  /**
   * fal's base unit prices: a Map of endpoint to `{ unit, unitPrice }`. Endpoints without a usable
   * price are left out. fal allows only about two of these requests a minute, so ask for all the
   * endpoints at once and don't retry.
   */
  async unitPrices(endpoints, ctx) {
    return (await this.priceLookup(endpoints, ctx)).prices;
  },

  /**
   * `unitPrices`, plus why a request gave nothing: `failure` is null, `'no answer'` or
   * `'HTTP <status>'`, and `notFound`, the endpoints fal has no pricing record for.
   *
   * fal answers a whole request with 404 ("Endpoint(s) not found") when any one endpoint in it
   * has no pricing record, as bytedance/seedance-2.0/text-to-video had on 2026-12-07. The
   * endpoints of such a request are then asked one by one, with a pause between requests. That
   * can reach fal's rate limit (about 10 requests a minute on 2026-12-24), so the ones answered
   * 429 are asked again after a wait, at most twice.
   * @returns {Promise<{ prices: Map<string, { unit: string, unitPrice: number }>, failure: string | null,
   *                     notFound: Set<string> }>}
   */
  async priceLookup(endpoints, ctx) {
    const prices = new Map();
    const notFound = new Set();
    let failure = null;
    const ask = async (batch) => {
      const query = batch.map((e) => `endpoint_id=${encodeURIComponent(e)}`).join('&');
      try {
        return await http(ctx, { url: `${API}/models/pricing?${query}`, headers: auth(ctx), timeoutMs: 10_000, retries: 0 });
      } catch {
        failure = 'no answer';
        return null;
      }
    };
    const read = (res) => {
      for (const p of res.json?.prices ?? []) {
        if (typeof p?.unit_price === 'number' && (!p.currency || p.currency === 'USD')) {
          prices.set(p.endpoint_id, { unit: p.unit, unitPrice: p.unit_price });
        }
      }
    };
    const wanted = [...new Set(endpoints)];
    for (let i = 0; i < wanted.length; i += MAX_ENDPOINTS) {
      const batch = wanted.slice(i, i + MAX_ENDPOINTS);
      const res = await ask(batch);
      if (!res) continue;
      if (res.ok) { read(res); continue; }
      if (res.status !== 404) { failure = `HTTP ${res.status}`; continue; }
      if (batch.length === 1) { notFound.add(batch[0]); continue; }
      let left = batch;
      for (let waits = 0; left.length; waits += 1) {
        const limited = [];
        let wait = 0;
        for (const endpoint of left) {
          await ctx.sleep?.(SINGLE_ASK_PAUSE_MS);
          const one = await ask([endpoint]);
          if (!one) continue;
          if (one.ok) read(one);
          else if (one.status === 404) notFound.add(endpoint);
          else if (one.status === 429 && waits < RATE_LIMIT_WAITS) {
            limited.push(endpoint);
            wait = Math.max(wait, rateLimitWait(one));
          } else failure = `HTTP ${one.status}`;
        }
        if (limited.length) await ctx.sleep?.(wait);
        left = limited;
      }
    }
    return { prices, failure, notFound };
  },

  async livePrice(r, ctx, { entry, bundled, frameSizes }) {
    // fal's pricing API gives only the base rate; a request with an input video has another.
    if (r.videoInput || !hasLivePrice(bundled?.entry)) return null;
    const endpoint = pricedEndpoint(r, entry);
    const p = (await this.unitPrices([endpoint], ctx)).get(endpoint);
    if (!p) return null;
    const pricing = liveToPricing(p.unit, p.unitPrice, bundled?.entry?.pricing);
    if (!pricing) return null;
    return { usd: cost(pricing, pricedRequest(r), frameSizes), unit: p.unit };
  },

  async balance(ctx) {
    const res = await http(ctx, { url: `${API}/account/billing?expand=credits`, headers: auth(ctx), timeoutMs: 15_000 });
    const balance = res.ok ? res.json?.credits?.current_balance : null;
    return typeof balance === 'number' ? balance : null;
  },

  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to fal`, async () => {
      const { blob, name, type } = fileBlob(filePath, contentType);
      const init = await http(ctx, { method: 'POST', url: STORAGE, headers: auth(ctx), timeoutMs: 30_000,
        json: { content_type: type, file_name: name } });
      if (!init.ok || !init.json?.upload_url) throw new Error(`HTTP ${init.status}: ${describeBody(init)}`);
      const put = await http(ctx, { method: 'PUT', url: init.json.upload_url, body: blob, timeoutMs: 300_000,
        headers: { 'Content-Type': type } });
      if (!put.ok) throw new Error(`HTTP ${put.status}: ${describeBody(put)}`);
      return init.json.file_url;
    });
  },

  async submit(r, ctx, inputs) {
    const { entry } = inputs;
    const { url, body } = this.buildRequest(r, inputs);
    const res = await postJob(ctx, { url, headers: auth(ctx), json: body });
    const j = res.json;
    if (!j?.request_id) throw new SubmitUnknown(`no request id in the response: ${describeBody(res)}`);
    const endpoint = endpointOf(r, entry);
    const base = `${QUEUE}/${appIdOf(endpoint)}/requests/${j.request_id}`;
    return { nativeId: String(j.request_id),
      meta: { endpoint, statusUrl: j.status_url ?? `${base}/status`, responseUrl: j.response_url ?? base } };
  },

  async status(nativeId, ctx, meta) {
    if (!meta?.statusUrl && !meta?.endpoint) {
      throw new Error('fal job details are not in the spend log, so its status URL is unknown');
    }
    const base = `${QUEUE}/${appIdOf(meta.endpoint ?? '')}/requests/${encodeURIComponent(nativeId)}`;
    const statusUrl = meta.statusUrl ?? `${base}/status`;
    const responseUrl = meta.responseUrl ?? base;
    const s = await getJson(ctx, statusUrl, auth(ctx));
    if (s?.status === 'IN_QUEUE') return { state: 'queued', outputs: [] };
    if (s?.status !== 'COMPLETED') return { state: 'running', outputs: [] };
    // A failed or cancelled request also reports COMPLETED, with an error field.
    if (s.error) {
      return { state: 'failed', outputs: [], error: { code: s.error_type ?? null, message: String(s.error), providerFault: false } };
    }
    const res = await http(ctx, { url: responseUrl, headers: auth(ctx), timeoutMs: 30_000 });
    if (!res.ok) {
      return { state: 'failed', outputs: [], error: { code: String(res.status), message: describeBody(res), providerFault: res.status >= 500 } };
    }
    const j = res.json ?? {};
    const outputs = [j.video?.url, j.image?.url, ...(j.images ?? []).map((i) => i?.url), ...(j.videos ?? []).map((v) => v?.url)]
      .filter((u) => typeof u === 'string');
    return { state: 'succeeded', outputs, ...(typeof j.draft_id === 'string' && j.draft_id ? { draftId: j.draft_id } : {}) };
  },

  /** Asks fal to remove a queued request, or to signal a running one to stop. */
  async cancel(nativeId, ctx, meta) {
    if (!meta?.endpoint) throw new Error('fal job details are not in the spend log, so its cancel URL is unknown');
    const res = await http(ctx, { method: 'PUT',
      url: `${QUEUE}/${appIdOf(meta.endpoint)}/requests/${encodeURIComponent(nativeId)}/cancel`, headers: auth(ctx), timeoutMs: 30_000 });
    if (res.status === 202) {
      return { outcome: 'requested', message: 'The job was running; fal asked it to stop. The time it ran may be charged.' };
    }
    if (res.ok) return { outcome: 'cancelled', message: 'fal removed the job from its queue before it started.' };
    if (res.status === 400 && res.json?.status === 'ALREADY_COMPLETED') {
      return { outcome: 'too_late', message: 'The job had already finished.' };
    }
    throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
  },
};
