// Replicate adapter. API: https://replicate.com/docs/reference/http
// Replicate has no balance or price API.
import { http, describeBody } from '../http.js';
import { SubmitUnknown } from './errors.js';
import { postJob, getJson, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, imageFields, editImages, optionFields, modelId } from './common.js';
import { promptFor } from '../request.js';

const BASE = 'https://api.replicate.com/v1';
const auth = (ctx) => ({ Authorization: `Bearer ${ctx.key}` });

const VIDEO_INPUTS = { first: 'image', last: 'last_frame_image', refImages: 'reference_images', refAudio: 'reference_audios',
  refVideos: 'reference_videos' };

/** Replicate's own upload takes files under 100 MB. */
const MAX_UPLOAD_BYTES = 100_000_000;

const STATES = { starting: 'queued', processing: 'running', succeeded: 'succeeded', failed: 'failed', canceled: 'cancelled' };

export default {
  id: 'replicate',
  displayName: 'Replicate',
  envVar: 'REPLICATE_API_TOKEN',
  // failedJobFree: Replicate reports no charges, but never bills a failed run of these models
  // (a cancelled one may be billed), so `spend` counts it as $0.
  billing: { failedJobCharged: false, validationErrorMayCharge: false, failedJobFree: true },
  maxUploadBytes: MAX_UPLOAD_BYTES,

  buildRequest(r, inputs) {
    const { entry, imageUrls } = inputs;
    // Replicate names inputs in the prompt as [Image1], [Audio1].
    const input = r.kind === 'image'
      ? { prompt: r.prompt, ...imageFields(r, entry, 'size'), ...editImages(r, entry, imageUrls), ...optionFields(r) }
      : { prompt: promptFor(r, 'bracket'), ...videoFields(r, { entry }), ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r) };
    return { method: 'POST', url: `${BASE}/models/${modelId(r, entry)}/predictions`, body: { input } };
  },

  async balance() {
    return null;
  },

  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to Replicate`, async () => {
      const { blob, name, type } = fileBlob(filePath, contentType);
      const form = new FormData();
      form.append('content', blob, name);
      form.append('filename', name);
      form.append('type', type);
      const res = await http(ctx, { method: 'POST', url: `${BASE}/files`, headers: auth(ctx), body: form, timeoutMs: 300_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
      return res.json?.urls?.get;
    });
  },

  async submit(r, ctx, inputs) {
    const { url, body } = this.buildRequest(r, inputs);
    const res = await postJob(ctx, { url, headers: auth(ctx), json: body });
    if (!res.json?.id) throw new SubmitUnknown(`no prediction id in the response: ${describeBody(res)}`);
    return { nativeId: String(res.json.id) };
  },

  async status(nativeId, ctx) {
    const j = await getJson(ctx, `${BASE}/predictions/${encodeURIComponent(nativeId)}`, auth(ctx));
    const state = STATES[j?.status] ?? 'running';
    const out = j?.output;
    const outputs = state === 'succeeded' ? (Array.isArray(out) ? out : out ? [out] : []).filter((u) => typeof u === 'string') : [];
    const error = state === 'failed' || state === 'cancelled'
      ? { code: null, message: typeof j.error === 'string' ? j.error : state === 'cancelled' ? 'the job was cancelled' : 'the job failed',
          providerFault: false }
      : undefined;
    return { state, outputs, ...(error ? { error } : {}) };
  },

  /** Asks Replicate to stop a prediction; its answer is the prediction as it now stands. */
  async cancel(nativeId, ctx) {
    const res = await http(ctx, { method: 'POST', url: `${BASE}/predictions/${encodeURIComponent(nativeId)}/cancel`,
      headers: auth(ctx), timeoutMs: 30_000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
    const status = res.json?.status;
    if (status === 'canceled' && res.json?.started_at) {
      return { outcome: 'requested', message: 'Replicate stopped the job after it had started. The time it ran may be charged.' };
    }
    if (status === 'canceled') return { outcome: 'cancelled', message: 'Replicate cancelled the job before it started.' };
    if (status === 'succeeded' || status === 'failed') {
      return { outcome: 'too_late', message: `The job had already ${status === 'succeeded' ? 'finished' : 'failed'}.` };
    }
    return { outcome: 'requested', message: 'Replicate was asked to stop the job. The time it ran may be charged.' };
  },
};
