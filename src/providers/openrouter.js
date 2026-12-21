// OpenRouter adapter. API: https://openrouter.ai/docs/api_reference/videos (the Video Generation API).
// OpenRouter sells Seedance at ByteDance's list price and publishes its per-token rates in a public
// feed, used here as the live price. It has no upload API (a local image goes inline as a data URL;
// local video and audio can't be sent), no cancel endpoint, and usually doesn't charge for a failed
// job, though a job its provider blocked in moderation can still be charged.
//
// Submits carry an Idempotency-Key. After a timeout, network error, 5xx or 409 the same request is
// sent again with the same key, and OpenRouter returns the original receipt instead of creating a
// second job.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { http, NetworkError, describeBody } from '../http.js';
import { SubmitRejected, SubmitUnknown } from './errors.js';
import { SUBMIT_TIMEOUT_MS, readError, fileBlob, videoFields, optionFields } from './common.js';
import { cost } from '../pricing/formulas.js';
import { pricedRequest, promptFor } from '../request.js';

const BASE = 'https://openrouter.ai/api/v1';
const MODELS_URL = `${BASE}/videos/models`;
const MODELS_MEMO = 'openrouter:video-models';
/** Hosts that may receive the key. A polling URL from a response is used only on one of these. */
const API_HOSTS = new Set(['openrouter.ai', 'eu.openrouter.ai', 'us.openrouter.ai']);
const auth = (ctx) => ({ Authorization: `Bearer ${ctx.key}` });

const RETRY_DELAYS_MS = [1_000, 2_000];
const MAX_RETRY_AFTER_MS = 30_000;
/** Each attempt can take up to SUBMIT_TIMEOUT_MS; don't start another one after this long. */
const RETRY_DEADLINE_MS = 240_000;

const STATES = { pending: 'queued', in_progress: 'running', completed: 'succeeded', failed: 'failed', expired: 'failed',
  cancelled: 'cancelled' };

const image = (url) => ({ type: 'image_url', image_url: { url } });

/** The inputs of a video request in OpenRouter's shape: frame images, or a list of references. */
function videoInputs(r, { imageUrl, lastImageUrl, refImageUrls, refAudioUrls, refVideoUrls } = {}) {
  if (r.mode === 'reference-to-video') {
    const refs = [
      ...(refImageUrls ?? []).map(image),
      ...(refVideoUrls ?? []).map((url) => ({ type: 'video_url', video_url: { url } })),
      ...(refAudioUrls ?? []).map((url) => ({ type: 'audio_url', audio_url: { url } })),
    ];
    return refs.length ? { input_references: refs } : {};
  }
  const frames = [
    ...(imageUrl ? [{ ...image(imageUrl), frame_type: 'first_frame' }] : []),
    ...(lastImageUrl ? [{ ...image(lastImageUrl), frame_type: 'last_frame' }] : []),
  ];
  return frames.length ? { frame_images: frames } : {};
}

/** OpenRouter writes 4K in capitals; cheapgen's other resolutions are the same on both sides. */
const resolutionOf = (resolution) => (resolution === '4k' ? '4K' : resolution);

/** OpenRouter documents no way to name an input in the prompt; it gets the plain "@Image1" form. */
function body(r, entry, inputs = {}) {
  const fields = videoFields(r, { entry });
  return { model: entry.id, prompt: promptFor(r, 'plain'), ...fields, resolution: resolutionOf(fields.resolution),
    ...videoInputs(r, inputs), ...optionFields(r) };
}

function isApiUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && API_HOSTS.has(u.hostname) && u.port === '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

const pollingUrlFor = (meta, id) => (typeof meta?.pollingUrl === 'string' && isApiUrl(meta.pollingUrl) ? meta.pollingUrl
  : `${BASE}/videos/${encodeURIComponent(id)}`);

/** Seconds from a Retry-After header as milliseconds (capped), or the default delay for this retry. */
function retryDelay(res, retry) {
  const header = res?.headers?.get?.('retry-after');
  const seconds = typeof header === 'string' && header.trim() ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  return RETRY_DELAYS_MS[retry];
}

/** OpenRouter's public video model list, fetched once per process. Null when it can't be read. */
function videoModels(ctx) {
  if (ctx.memo?.has(MODELS_MEMO)) return ctx.memo.get(MODELS_MEMO);
  const pending = (async () => {
    try {
      const res = await http(ctx, { url: MODELS_URL, timeoutMs: 10_000, retries: 0 });
      return res.ok && Array.isArray(res.json?.data) ? res.json.data : null;
    } catch {
      return null;
    }
  })();
  ctx.memo?.set(MODELS_MEMO, pending);
  return pending;
}

/**
 * The dollars per token for this request from a model's `pricing_skus`: `video_tokens`, with the
 * resolution's own SKU (`_1080p`, `_4k`) when there is one and `_with_video_input` for a request
 * with an input video. Null when the SKU is missing or not a positive number.
 */
export function skuRate(skus, r) {
  if (!skus || typeof skus !== 'object') return null;
  const tail = r.videoInput ? '_with_video_input' : '';
  const own = ['1080p', '4k'].includes(r.resolution) ? `video_tokens_${r.resolution}${tail}` : null;
  const raw = (own && skus[own] !== undefined) ? skus[own] : skus[`video_tokens${tail}`];
  const rate = typeof raw === 'string' && raw.trim() ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

export default {
  id: 'openrouter',
  displayName: 'OpenRouter',
  envVar: 'OPENROUTER_API_KEY',
  billing: { failedJobCharged: false, validationErrorMayCharge: false },
  /** OpenRouter has no upload: a local image goes inline as a data URL, and video and audio must be https URLs. */
  localInputs: ['image'],

  buildRequest(r, inputs) {
    return { method: 'POST', url: `${BASE}/videos`, body: body(r, inputs.entry, inputs) };
  },

  /** The bundled per-token formula with the rate from OpenRouter's public model feed. */
  async livePrice(r, ctx, { entry, bundled, frameSizes }) {
    const pricing = bundled?.entry?.pricing;
    if (pricing?.type !== 'perToken') return null;
    const models = await videoModels(ctx);
    const rate = skuRate(models?.find((m) => m?.id === entry.id)?.pricing_skus, r);
    if (rate === null) return null;
    try {
      return { usd: cost({ ...pricing, usdPer1kTokens: rate * 1000 }, pricedRequest(r), frameSizes), unit: 'token' };
    } catch {
      return null;
    }
  },

  /** What is left of the account's credits. Keys that can't read account credits get a 403: unknown. */
  async balance(ctx) {
    const res = await http(ctx, { url: `${BASE}/credits`, headers: auth(ctx), timeoutMs: 15_000 });
    const d = res.ok ? res.json?.data : null;
    const left = typeof d?.total_credits === 'number' && typeof d?.total_usage === 'number' ? d.total_credits - d.total_usage : null;
    return Number.isFinite(left) ? left : null;
  },

  /** No upload API: a local image is sent inline. Video and audio never get here (see localInputs). */
  async upload(filePath, ctx, contentType) {
    try {
      const { type } = fileBlob(filePath, contentType);
      return `data:${type};base64,${fs.readFileSync(filePath).toString('base64')}`;
    } catch (err) {
      throw new SubmitRejected(`couldn't read ${filePath}: ${err.message}`);
    }
  },

  async submit(r, ctx, inputs) {
    const { url, body: json } = this.buildRequest(r, inputs);
    const idempotencyKey = randomUUID();
    const headers = { ...auth(ctx), 'Idempotency-Key': idempotencyKey };
    const now = () => (ctx.now ? ctx.now().getTime() : Date.now());
    const started = now();
    const unknown = (problem, status = null) => new SubmitUnknown(
      `${problem}. OpenRouter idempotency key: ${idempotencyKey}`, { status, details: { idempotencyKey } });

    for (let attempt = 0; ; attempt += 1) {
      let res = null;
      let problem;
      let status = null;
      try {
        res = await http(ctx, { method: 'POST', url, headers, json, timeoutMs: SUBMIT_TIMEOUT_MS });
      } catch (err) {
        if (!(err instanceof NetworkError)) throw err;
        problem = err.timeout ? 'the submit request timed out' : err.message;
      }
      if (res) {
        if (res.status >= 200 && res.status < 300) {
          const id = res.json?.id;
          if (!id) throw unknown(`no job id in the response: ${describeBody(res)}`);
          const pollingUrl = res.json.polling_url;
          return { nativeId: String(id), meta: typeof pollingUrl === 'string' && isApiUrl(pollingUrl) ? { pollingUrl } : {} };
        }
        const message = `HTTP ${res.status}: ${describeBody(res)}`;
        // 409: a submit with this key is still being processed; asking again returns its outcome.
        if (res.status < 500 && res.status !== 409) {
          if (attempt === 0) throw new SubmitRejected(message, { status: res.status });
          // An earlier attempt may have been accepted, so this answer doesn't prove nothing was created.
          throw unknown(`${message}, after an earlier attempt whose outcome is unknown`, res.status);
        }
        problem = message;
        status = res.status;
      }
      const wait = retryDelay(res, attempt);
      // The next attempt must start by the deadline, so the wait counts too.
      if (attempt >= RETRY_DELAYS_MS.length || now() - started + wait > RETRY_DEADLINE_MS) throw unknown(problem, status);
      await ctx.sleep?.(wait);
    }
  },

  async status(nativeId, ctx, meta) {
    const res = await http(ctx, { url: pollingUrlFor(meta, nativeId), headers: auth(ctx), timeoutMs: 30_000 });
    if (!res.ok) throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
    const j = res.json ?? {};
    const state = STATES[j.status] ?? 'running';
    if (state === 'succeeded') {
      const strings = (list) => (Array.isArray(list) ? list.filter((u) => typeof u === 'string') : []);
      const signed = strings(j.urls);
      const outputs = signed.length ? signed : strings(j.unsigned_urls);
      const charge = j.usage?.cost;
      const known = typeof charge === 'number' && Number.isFinite(charge) && charge >= 0;
      return { state, outputs, ...(known ? { actualUsd: charge } : {}) };
    }
    if (state === 'failed') {
      const fallback = j.status === 'expired' ? 'the job ran past OpenRouter\'s time limit' : 'the job failed';
      return { state, outputs: [], error: { code: null, message: j.error ? String(j.error) : fallback, providerFault: false } };
    }
    if (state === 'cancelled') {
      return { state, outputs: [], error: { code: null, message: j.error ? String(j.error) : 'the job was cancelled', providerFault: false } };
    }
    return { state, outputs: [] };
  },
};
