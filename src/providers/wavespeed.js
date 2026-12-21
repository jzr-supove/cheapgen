// WaveSpeed adapter. API: https://wavespeed.ai/docs
// WaveSpeed refunds jobs that fail on its side, and has balance and price APIs.
import { http, describeBody } from '../http.js';
import { SubmitRejected, SubmitUnknown } from './errors.js';
import { postJob, getJson, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, imageFields, editImages, optionFields, endpointPath } from './common.js';
import { pricedRequest, promptFor } from '../request.js';

const BASE = 'https://api.wavespeed.ai/api/v3';
const auth = (ctx) => ({ Authorization: `Bearer ${ctx.key}` });

const STATES = { created: 'queued', pending: 'queued', processing: 'running', completed: 'succeeded', failed: 'failed',
  cancelled: 'cancelled', timeout: 'failed', deleted: 'failed' };

const modelPath = endpointPath;

const VIDEO_INPUTS = { first: 'image', last: 'last_image', refImages: 'reference_images', refAudio: 'reference_audios',
  refVideos: 'reference_videos', source: 'video' };

/** WaveSpeed names inputs in the prompt as "@Image 1", "@Audio 1". */
function body(r, entry, inputs = {}) {
  return r.kind === 'image'
    ? { prompt: r.prompt, ...imageFields(r, entry, 'size'), ...editImages(r, entry, inputs.imageUrls), ...optionFields(r) }
    : { prompt: promptFor(r, 'spaced'), ...videoFields(r, { entry }), ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r) };
}

export default {
  id: 'wavespeed',
  displayName: 'WaveSpeed',
  envVar: 'WAVESPEED_API_KEY',
  billing: { failedJobCharged: false, validationErrorMayCharge: false },
  /** The upload cheapgen uses (media/upload/binary) takes files up to 100 MB. */
  maxUploadBytes: 100_000_000,

  buildRequest(r, inputs) {
    return { method: 'POST', url: `${BASE}/${modelPath(r, inputs.entry)}`, body: body(r, inputs.entry, inputs) };
  },

  async livePrice(r, ctx, { entry }) {
    // The price API fetches and measures every input video, so a request with one is priced from
    // the table: the files may not be uploaded yet, and the user's own addresses needn't be sent.
    if (r.videoInput) return null;
    // The price API prices the request as it will be sent. Files that aren't uploaded yet stand
    // in as placeholder addresses: the price depends on how many inputs there are, not on which.
    // A video's frames, reference images and audio are left out: they don't change the price,
    // and the price API fails on media it can't fetch.
    const stand = r.images?.map((img, i) => (img.isLocal ? `https://example.com/input-${i + 1}.png` : img.source));
    const res = await http(ctx, { method: 'POST', url: `${BASE}/model/price`, headers: auth(ctx), timeoutMs: 10_000,
      json: { model_id: modelPath(r, entry), input: body(r.autoDuration ? pricedRequest(r) : r, entry, { imageUrls: stand }) } });
    const data = res.ok && res.json?.code === 200 ? res.json.data : null;
    // discounted_price is what the account pays; price is the list price.
    const price = typeof data?.discounted_price === 'number' ? data.discounted_price : data?.price;
    return typeof price === 'number' ? { usd: price, unit: 'request' } : null;
  },

  async balance(ctx) {
    const res = await http(ctx, { url: `${BASE}/balance`, headers: auth(ctx), timeoutMs: 15_000 });
    const balance = res.ok && res.json?.code === 200 ? res.json.data?.balance : null;
    return typeof balance === 'number' ? balance : null;
  },

  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to WaveSpeed`, async () => {
      const { blob, name } = fileBlob(filePath, contentType);
      const form = new FormData();
      form.append('file', blob, name);
      const res = await http(ctx, { method: 'POST', url: `${BASE}/media/upload/binary`, headers: auth(ctx), body: form, timeoutMs: 300_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
      return res.json?.data?.download_url;
    });
  },

  async submit(r, ctx, inputs) {
    const { url, body: json } = this.buildRequest(r, inputs);
    // Insufficient credits is code 1407, with HTTP 400 (rejected by postJob) or inside a 200 envelope.
    const res = await postJob(ctx, { url, headers: auth(ctx), json });
    const j = res.json;
    if (!j || typeof j.code !== 'number') throw new SubmitUnknown(`unexpected response: ${describeBody(res)}`);
    if (j.code === 200 && j.data?.id) return { nativeId: String(j.data.id) };
    if (j.code === 200 || (j.code >= 500 && j.code < 600)) throw new SubmitUnknown(`WaveSpeed code ${j.code}: ${describeBody(res)}`);
    throw new SubmitRejected(`WaveSpeed code ${j.code}: ${describeBody(res)}`, { code: j.code });
  },

  async status(nativeId, ctx) {
    const j = await getJson(ctx, `${BASE}/predictions/${encodeURIComponent(nativeId)}/result`, auth(ctx));
    const d = j?.data ?? {};
    const state = STATES[d.status] ?? 'running';
    const outputs = state === 'succeeded' ? (d.outputs ?? []).filter((u) => typeof u === 'string') : [];
    const error = state === 'failed' ? { code: null, message: d.error || 'the job failed', providerFault: false } : undefined;
    return { state, outputs, ...(error ? { error } : {}) };
  },
};
