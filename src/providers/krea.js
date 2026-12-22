// Krea adapter. API: https://www.krea.ai/docs/developers (OpenAPI: https://api.krea.ai/openapi.json).
// Krea sells Seedance at ByteDance's list price ("0% markup"), doesn't bill failed or cancelled jobs,
// and can cancel any unfinished job. It has no balance or price API: an empty API balance shows up
// as a 402 when submitting, which is a clear rejection.
//
// Krea's own prompt enhancement is turned off through each model's `request.fixedFields`, so the
// plain model runs. Its 2.0, 2.0 Fast and Mini endpoints ignore generate_audio (the entries are
// `audioAlways`), so the field isn't sent for them.
import { http, describeBody } from '../http.js';
import { SubmitUnknown } from './errors.js';
import { postJob, readError, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, optionFields, finishFields } from './common.js';
import { promptFor } from '../request.js';

const BASE = 'https://api.krea.ai';
const auth = (ctx) => ({ Authorization: `Bearer ${ctx.key}` });

const STATES = { backlogged: 'queued', queued: 'queued', scheduled: 'queued', processing: 'running', sampling: 'running',
  'intermediate-complete': 'running', finalizing: 'running', completed: 'succeeded', failed: 'failed', cancelled: 'cancelled' };

/** Failure codes that are Krea's or its provider's fault, not the request's. */
const PROVIDER_FAULTS = new Set(['internal', 'provider_error', 'timeout', 'model_unavailable']);

const VIDEO_INPUTS = { first: 'start_image', last: 'end_image', refImages: 'reference_images', refAudio: 'reference_audios',
  refVideos: 'reference_videos' };

/** Krea documents no way to name an input in the prompt; it gets the plain "@Image1" form. */
function body(r, entry, inputs = {}) {
  if (r.finish) return finishFields(r, entry);
  const fields = videoFields(r, { entry });
  if (entry.audioAlways) delete fields.generate_audio;
  return { prompt: promptFor(r, 'plain'), ...fields, ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r),
    ...(entry.request?.fixedFields ?? {}) };
}

async function readJob(nativeId, ctx) {
  const res = await http(ctx, { url: `${BASE}/jobs/${encodeURIComponent(nativeId)}`, headers: auth(ctx), timeoutMs: 30_000 });
  if (!res.ok) throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
  return res.json ?? {};
}

export default {
  id: 'krea',
  displayName: 'Krea',
  envVar: 'KREA_API_KEY',
  // failedJobFree: Krea bills only completed jobs, so `spend` counts a failed one as $0.
  billing: { failedJobCharged: false, validationErrorMayCharge: false, failedJobFree: true },
  /** POST /files takes files up to 250 MB. */
  maxUploadBytes: 250_000_000,
  // Krea's Seedance endpoints take a fixed ratio only, so image-to-video needs --aspect (see supports()).
  followsImageAspect: false,

  buildRequest(r, inputs) {
    return { method: 'POST', url: `${BASE}/generate/video/${inputs.entry.id}`, body: body(r, inputs.entry, inputs) };
  },

  async livePrice() {
    return null;
  },

  async balance() {
    return null;
  },

  /** Uploads to the workspace's Drive; `content_url` is an authenticated link Krea accepts as a job input. */
  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to Krea`, async () => {
      const { blob, name } = fileBlob(filePath, contentType);
      const form = new FormData();
      form.append('file', blob, name);
      form.append('name', name);
      const res = await http(ctx, { method: 'POST', url: `${BASE}/files`, headers: auth(ctx), body: form, timeoutMs: 300_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
      return res.json?.content_url;
    });
  },

  async submit(r, ctx, inputs) {
    const { url, body: json } = this.buildRequest(r, inputs);
    const res = await postJob(ctx, { url, headers: auth(ctx), json });
    const id = res.json?.job_id;
    if (!id) throw new SubmitUnknown(`no job id in the response: ${describeBody(res)}`);
    return { nativeId: String(id) };
  },

  async status(nativeId, ctx) {
    const j = await readJob(nativeId, ctx);
    const state = STATES[j.status] ?? 'running';
    if (state === 'succeeded') {
      const urls = j.result?.urls;
      return { state, outputs: (Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string') };
    }
    if (state === 'failed') {
      const code = typeof j.error?.code === 'string' ? j.error.code : null;
      const message = j.error?.message ? String(j.error.message) : code ?? 'the job failed';
      return { state, outputs: [], error: { code, message, providerFault: PROVIDER_FAULTS.has(code) } };
    }
    if (state === 'cancelled') {
      return { state, outputs: [], error: { code: null, message: 'the job was cancelled', providerFault: false } };
    }
    return { state, outputs: [] };
  },

  /**
   * Krea cancels any unfinished job and doesn't bill it. A job that finished first stays completed,
   * and one still going when it is read again (the cancel hasn't landed, or it was finalizing) may
   * yet complete, so that cancel is only requested.
   */
  async cancel(nativeId, ctx) {
    const res = await http(ctx, { method: 'DELETE', url: `${BASE}/jobs/${encodeURIComponent(nativeId)}`,
      headers: auth(ctx), timeoutMs: 30_000 });
    if (res.status === 404) throw new Error(`Krea has no job ${nativeId} for this key`);
    if (!res.ok) throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
    const requested = { outcome: 'requested', message: 'Krea is cancelling the job. It isn\'t billed unless it finishes first.' };
    let j;
    try {
      j = await readJob(nativeId, ctx);
    } catch {
      return requested; // The DELETE was accepted; only the follow-up read failed.
    }
    if (j.status === 'completed') return { outcome: 'too_late', message: 'The job had already finished.' };
    if (j.status === 'failed') return { outcome: 'too_late', message: 'The job had already failed; failed jobs aren\'t billed.' };
    if (j.status === 'cancelled') return { outcome: 'cancelled', message: 'Krea cancelled the job; cancelled jobs aren\'t billed.' };
    return requested;
  },
};
