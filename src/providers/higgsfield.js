// Higgsfield adapter. API: https://docs.higgsfield.ai (the pay-as-you-go API, not the
// higgsfield.ai website plans). Higgsfield doesn't charge for failed or moderated (nsfw) jobs, and
// refunds a cancelled queued job. There's no balance API: an empty balance shows up as a 403 when
// submitting, which is a clear rejection.
//
// Submits carry an Idempotency-Key. After a timeout, network error or 5xx the same request is sent
// again with the same key, and Higgsfield returns the original request instead of creating a
// second one (https://docs.higgsfield.ai/docs/concepts/idempotency.md).
import { randomUUID } from 'node:crypto';
import { http, NetworkError, describeBody } from '../http.js';
import { SubmitRejected, SubmitUnknown } from './errors.js';
import { SUBMIT_TIMEOUT_MS, readError, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, imageFields, editImages, optionFields, endpointPath, finishFields } from './common.js';
import { pricedRequest, promptFor } from '../request.js';

const BASE = 'https://api.higgsfield.ai';
/** Hosts that may receive the key. A status URL from a response is used only on one of these. */
const API_HOSTS = new Set(['api.higgsfield.ai', 'platform.higgsfield.ai']);
const auth = (ctx) => ({ Authorization: `Key ${ctx.key}` });

/** The estimate endpoint needs a prompt; `quote` may not have one, and the price doesn't depend on it. */
const ESTIMATE_PROMPT = 'price estimate';
const RETRY_DELAYS_MS = [1_000, 2_000];
const MAX_RETRY_AFTER_MS = 30_000;
/** Each attempt can take up to SUBMIT_TIMEOUT_MS; don't start another one after this long. */
const RETRY_DEADLINE_MS = 240_000;

const STATES = { queued: 'queued', in_progress: 'running', completed: 'succeeded', failed: 'failed', nsfw: 'failed',
  canceled: 'cancelled' };

const VIDEO_INPUTS = { first: 'image_url', last: 'end_image_url', refImages: 'image_urls', refAudio: 'audio_urls',
  refVideos: 'video_urls', source: 'video_url' };

/** Higgsfield documents no way to name an input in the prompt; it gets the plain "@Image1" form. */
function body(r, entry, inputs = {}) {
  if (r.finish) return finishFields(r, entry);
  const text = r.kind === 'image' ? r.prompt : promptFor(r, 'plain');
  const prompt = typeof text === 'string' && text.trim() ? { prompt: text } : {};
  if (r.kind === 'image') return { ...prompt, ...imageFields(r, entry, 'resolution'), ...editImages(r, entry, inputs.imageUrls) };
  return { ...prompt, ...videoFields(r, { entry }), ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r) };
}

/**
 * Stand-in addresses for the reference inputs of an estimate: the price doesn't depend on which
 * files they are, local files aren't uploaded yet, and the user's own addresses needn't be sent
 * for a price.
 */
function estimateInputs(r) {
  if (r.mode !== 'reference-to-video') return {};
  return {
    refImageUrls: r.refImages.map((_, i) => `https://example.com/reference-image-${i + 1}.png`),
    refAudioUrls: r.refAudio.map((_, i) => `https://example.com/reference-audio-${i + 1}.wav`),
    ...(r.refVideos ? { refVideoUrls: r.refVideos.map((_, i) => `https://example.com/reference-video-${i + 1}.mp4`) } : {}),
  };
}

function isApiUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && API_HOSTS.has(u.hostname) && u.port === '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

const statusUrlFor = (url, id) => (typeof url === 'string' && isApiUrl(url) ? url
  : `${BASE}/requests/${encodeURIComponent(id)}/status`);

const correlationOf = (res) => res?.headers?.get?.('x-correlation-id') || null;

/**
 * The per-second rate for `resolution` from the description answer that Seedance models get
 * instead of an amount. It comes in two forms:
 * - one list: "Standard self-serve rates in USD per video second: 480p: $0.0804; ... Total price
 *   = selected rate × output duration in seconds."
 * - two lists, from the reference endpoint: "... rates in USD per second of generated video.
 *   - Without video input: 480p: $0.0804; ... - With video input: 480p: $0.0991; ... Total price
 *   = selected rate × output duration in seconds." The "With video input" list is read for a
 *   request with a reference video, the "Without video input" list otherwise.
 * Null unless the text still says the things this relies on, so changed wording falls back to
 * the bundled price.
 */
function rateFromDescription(text, resolution, withVideo = false) {
  if (typeof text !== 'string' || typeof resolution !== 'string') return null;
  if (!/rate\s*[×x*]\s*output duration in seconds/i.test(text)) return null;
  let rates;
  if (/\bUSD per video second\b/i.test(text)) rates = text;
  else if (/\bUSD per second of generated video\b/i.test(text)) {
    rates = text.match(withVideo ? /^.*\bWith video input\s*:(.*)$/im : /^.*\bWithout video input\s*:(.*)$/im)?.[1];
  }
  if (!rates) return null;
  for (const [, label, value] of rates.matchAll(/([0-9][0-9.]*[a-z]+)\s*:\s*\$\s*([0-9][0-9.eE+-]*)/gi)) {
    if (label.toLowerCase() !== resolution.toLowerCase()) continue;
    const rate = Number(value.replace(/\.$/, ''));
    return Number.isFinite(rate) && rate >= 0 ? rate : null;
  }
  return null;
}

/** Seconds from a Retry-After header as milliseconds (capped), or the default delay for this retry. */
function retryDelay(res, retry) {
  const header = res?.headers?.get?.('retry-after');
  const seconds = typeof header === 'string' && header.trim() ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  return RETRY_DELAYS_MS[retry];
}

export default {
  id: 'higgsfield',
  displayName: 'Higgsfield',
  envVar: 'HIGGSFIELD_API_KEY',
  billing: { failedJobCharged: false, validationErrorMayCharge: false },
  /** Higgsfield keys are two values joined: the key id and the secret. */
  /** The audio types the upload endpoint accepts: WAV, not MP3. */
  audioUploadTypes: ['wav'],
  /** The video types the upload endpoint accepts: MP4, not MOV. */
  videoUploadTypes: ['mp4'],
  keyFormat: {
    prompt: 'Higgsfield key (KEY_ID:KEY_SECRET, hidden): ',
    pattern: /^[^:\s]+:[^:\s]+$/,
    hint: 'a Higgsfield key is the key id and the secret joined by a colon, KEY_ID:KEY_SECRET '
      + '(both from console.higgsfield.ai). Nothing was stored.',
  },

  buildRequest(r, inputs) {
    return { method: 'POST', url: `${BASE}/${endpointPath(r, inputs.entry)}`, body: body(r, inputs.entry, inputs) };
  },

  /**
   * The price from Higgsfield's estimate endpoint. Most models get the account's own amount
   * ({type: "estimate", usd}, discounts included); Seedance models get only the standard
   * per-second rates as text ({type: "description"}), priced here as rate × duration.
   * Image-to-video is estimated as text-to-video with the same settings: Higgsfield prices both
   * the same, and an image-to-video estimate would need an uploaded image. An image edit is
   * estimated as text-to-image for the same reason: the price is the same and input images add
   * nothing. The price doesn't depend on the aspect ratio, so "follow the input" is asked as 1:1.
   * A reference-to-video request is estimated on its own endpoint, with stand-in addresses for
   * the inputs; its answer lists rates with and without an input video.
   */
  async livePrice(r, ctx, { entry }) {
    // Editing and extending are priced from the table: their estimate answers haven't been seen.
    // Finishing a draft is priced from the table too: its endpoint has no estimate on record.
    if (r.finish || r.mode === 'video-edit' || r.mode === 'video-extend') return null;
    // A draft costs the same as any 480p video.
    let req = { ...pricedRequest(r), draft: undefined };
    if (req.mode === 'image-to-video') {
      req = { ...req, mode: 'text-to-video', image: undefined, imageIsLocal: false, lastImage: undefined };
    }
    if (req.mode === 'image-edit') {
      req = { ...req, mode: 'text-to-image', images: undefined, aspectRatio: req.aspectRatio === 'auto' ? '1:1' : req.aspectRatio };
    }
    if (!(typeof req.prompt === 'string' && req.prompt.trim())) req = { ...req, prompt: ESTIMATE_PROMPT };
    if (entry.modes && typeof entry.modes[req.mode] !== 'string') return null;
    try {
      const res = await http(ctx, { method: 'POST', url: `${BASE}/estimate/${endpointPath(req, entry)}`, headers: auth(ctx),
        json: body(req, entry, estimateInputs(req)), timeoutMs: 10_000, retries: 0 });
      const j = res.ok ? res.json : undefined;
      if (j?.type === 'description') {
        const rate = req.kind === 'video' ? rateFromDescription(j.pricing_description, req.resolution, Boolean(req.videoInput)) : null;
        return rate === null || !(req.duration > 0) ? null : { usd: rate * req.duration, unit: 'request' };
      }
      const raw = j?.usd;
      if (!(typeof raw === 'number' || (typeof raw === 'string' && raw.trim()))) return null;
      const usd = Number(raw);
      return Number.isFinite(usd) && usd >= 0 ? { usd, unit: 'request' } : null;
    } catch {
      return null;
    }
  },

  async balance() {
    return null;
  },

  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to Higgsfield`, async () => {
      const { blob, type } = fileBlob(filePath, contentType);
      const init = await http(ctx, { method: 'POST', url: `${BASE}/files/generate-upload-url`, headers: auth(ctx),
        json: { content_type: type }, timeoutMs: 30_000 });
      const j = init.json;
      if (!init.ok) throw new Error(`HTTP ${init.status}: ${describeBody(init)}`);
      if (typeof j?.upload_url !== 'string' || !/^https:\/\//.test(j.upload_url) || typeof j?.public_url !== 'string') {
        throw new Error('no upload URL in the response');
      }
      // Exactly the headers Higgsfield asked for. The API key must never go to the storage host.
      const headers = Object.fromEntries(Object.entries(j.upload_headers ?? {})
        .filter(([k, v]) => typeof v === 'string' && k.toLowerCase() !== 'authorization'));
      const put = await http(ctx, { method: 'PUT', url: j.upload_url, body: blob, headers, timeoutMs: 300_000 });
      if (!put.ok) throw new Error(`HTTP ${put.status}: ${describeBody(put)}`);
      return j.public_url;
    });
  },

  async submit(r, ctx, inputs) {
    const { url, body: json } = this.buildRequest(r, inputs);
    const idempotencyKey = randomUUID();
    const headers = { ...auth(ctx), 'Idempotency-Key': idempotencyKey };
    const now = () => (ctx.now ? ctx.now().getTime() : Date.now());
    const started = now();
    let correlationId = null;
    const unknown = (problem, status = null) => new SubmitUnknown(
      `${problem}. Higgsfield idempotency key: ${idempotencyKey}${correlationId ? `, correlation id: ${correlationId}` : ''}`,
      { status, details: { idempotencyKey, correlationId } });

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
        correlationId = correlationOf(res) ?? correlationId;
        if (res.status >= 200 && res.status < 300) {
          const id = res.json?.request_id;
          if (!id) throw unknown(`no request id in the response: ${describeBody(res)}`);
          return { nativeId: String(id), meta: { statusUrl: statusUrlFor(res.json.status_url, id), correlationId } };
        }
        const message = `HTTP ${res.status}: ${describeBody(res)}`;
        if (res.status < 500) {
          if (attempt === 0) {
            throw new SubmitRejected(`${message}${correlationId ? ` (correlation id ${correlationId})` : ''}`, { status: res.status });
          }
          // An earlier attempt may have been accepted, so this answer doesn't prove nothing was created.
          throw unknown(`${message}, after an earlier attempt whose outcome is unknown`, res.status);
        }
        problem = message;
        status = res.status;
      }
      if (attempt >= RETRY_DELAYS_MS.length || now() - started >= RETRY_DEADLINE_MS) throw unknown(problem, status);
      await ctx.sleep?.(retryDelay(res, attempt));
    }
  },

  async status(nativeId, ctx, meta) {
    const res = await http(ctx, { url: statusUrlFor(meta?.statusUrl, nativeId), headers: auth(ctx), timeoutMs: 30_000 });
    if (res.status === 404) {
      return { state: 'failed', outputs: [], error: { code: '404', providerFault: false,
        message: `Higgsfield has no request ${nativeId} for this key. It deletes request data 7 days after a job `
          + 'finishes, so an older job\'s files are gone.' } };
    }
    if (!res.ok) throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
    const j = res.json ?? {};
    const state = STATES[j.status] ?? 'running';
    if (state === 'succeeded') {
      const outputs = [j.video?.url, ...(Array.isArray(j.images) ? j.images : []).map((i) => i?.url)]
        .filter((u) => typeof u === 'string');
      return { state, outputs };
    }
    if (j.status === 'nsfw') {
      return { state, outputs: [], error: { code: 'nsfw', providerFault: false,
        message: 'Higgsfield\'s content moderation rejected the input or the output. The job wasn\'t charged.' } };
    }
    if (state === 'failed') {
      return { state, outputs: [], error: { code: null, message: j.error ? String(j.error) : 'the job failed', providerFault: false } };
    }
    return { state, outputs: [] };
  },

  /** Higgsfield cancels a request only while it is queued, and refunds it. */
  async cancel(nativeId, ctx) {
    const res = await http(ctx, { method: 'POST', url: `${BASE}/requests/${encodeURIComponent(nativeId)}/cancel`,
      headers: auth(ctx), timeoutMs: 30_000 });
    if (res.ok) return { outcome: 'cancelled', message: 'Higgsfield cancelled the queued job; it is refunded.' };
    if ([400, 409, 422].includes(res.status)) {
      return { outcome: 'too_late', message: `Higgsfield cancels only a queued request; this one had started or finished (${describeBody(res)}).` };
    }
    if (res.status === 404) throw new Error(`Higgsfield has no request ${nativeId} for this key`);
    throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
  },
};
