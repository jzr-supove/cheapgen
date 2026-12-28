// Kie adapter. API: https://docs.kie.ai
//
// Endpoint paths and field names follow Kie's docs.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { http, describeBody } from '../http.js';
import { SubmitRejected, SubmitUnknown } from './errors.js';
import { postJob, getJson, readError, fileBlob, uploadLabel, asRejection, videoFields, videoMedia, imageFields, editImages, optionFields, endpointPath, modelId, finishFields } from './common.js';
import { loadKiePriceList, kieUnitPrice, USD_PER_CREDIT } from './kie-price-list.js';
import { cost } from '../pricing/formulas.js';
import { pricedRequest, promptFor } from '../request.js';

const BASE = 'https://api.kie.ai';
const UPLOAD_URL = 'https://kieai.redpandaai.co/api/file-stream-upload';
export { USD_PER_CREDIT };

const auth = (ctx) => ({ Authorization: `Bearer ${ctx.key}` });

const VIDEO_INPUTS = { first: 'first_frame_url', last: 'last_frame_url', refImages: 'reference_image_urls',
  refAudio: 'reference_audio_urls', refVideos: 'reference_video_urls', source: { field: 'reference_video_urls', list: true } };

const STATES = { waiting: 'queued', queuing: 'queued', generating: 'running', success: 'succeeded', fail: 'failed' };

/**
 * What a finished job cost, or null. The field also reads 0 before the charge is known, so 0
 * counts only for a failed job.
 */
function chargeOf(state, credits) {
  const known = typeof credits === 'number' && Number.isFinite(credits)
    && ((state === 'succeeded' && credits > 0) || (state === 'failed' && credits >= 0));
  return known ? credits * USD_PER_CREDIT : null;
}

const UPLOAD_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };

/** The extension for an upload's generated name: from its content type, else the file's own. */
function uploadExtension(type, filePath) {
  const own = path.extname(filePath).slice(1).toLowerCase();
  return UPLOAD_EXTENSIONS[type] ?? (/^[a-z0-9]{1,8}$/.test(own) ? own : 'bin');
}

/** The address of an uploaded file: Kie answers { code, msg, data: { downloadUrl, ... } }. */
function uploadedUrl(body) {
  const url = body?.data?.downloadUrl;
  return typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;
}

export default {
  id: 'kie',
  displayName: 'Kie',
  envVar: 'KIE_API_KEY',
  billing: { failedJobCharged: false, validationErrorMayCharge: false },

  buildRequest(r, inputs) {
    const { entry, imageUrls } = inputs;
    // Kie documents no way to name an input in the prompt; it gets the plain "@Image1" form.
    // Kie refuses to finish a draft without output_format (422), though its docs don't call it required.
    const input = r.finish ? { ...finishFields(r, entry), output_format: 'mp4' } : r.kind === 'image'
      ? { prompt: r.prompt, ...imageFields(r, entry, 'resolution'), ...editImages(r, entry, imageUrls) }
      : { prompt: promptFor(r, 'plain'), ...videoFields(r, { entry }), ...videoMedia(r, entry, VIDEO_INPUTS, inputs), ...optionFields(r) };
    // A video model with a Kie id per mode lists them under `modes`; the others have one id for every mode.
    const model = r.kind === 'video' && entry.modes ? endpointPath(r, entry) : modelId(r, entry);
    return { method: 'POST', url: `${BASE}/api/v1/jobs/createTask`, body: { model, input } };
  },

  /**
   * Price from Kie's public list, matched on the entry's `live.kieDescription` (a video entry for
   * a request with an input video names Kie's "with video" row). An image edit has its own rows:
   * `live.kieEditDescription` for the output, and the input fee's `kieDescription`.
   */
  async livePrice(r, ctx, { bundled, frameSizes }) {
    const entry = bundled?.entry;
    const editing = r.mode === 'image-edit';
    const description = editing ? entry?.live?.kieEditDescription : entry?.live?.kieDescription;
    if (!description) return null;
    const rows = await loadKiePriceList(ctx);
    const unitUsd = rows ? kieUnitPrice(rows, description, entry.pricing.type) : null;
    if (unitUsd === null) return null;
    const pricing = { ...entry.pricing, usd: unitUsd };
    const fee = entry.pricing.inputFee;
    if (editing && fee?.kieDescription) {
      const feeUsd = kieUnitPrice(rows, fee.kieDescription, 'perImage');
      if (feeUsd === null) return null;
      pricing.inputFee = { ...fee, usdPerImage: feeUsd };
    }
    return { usd: cost(pricing, pricedRequest(r), frameSizes), unit: entry.pricing.type };
  },

  async balance(ctx) {
    const res = await http(ctx, { url: `${BASE}/api/v1/chat/credit`, headers: auth(ctx), timeoutMs: 15_000 });
    const credits = res.ok && res.json?.code === 200 ? res.json.data : null;
    return typeof credits === 'number' ? credits * USD_PER_CREDIT : null;
  },

  /**
   * Kie stores an upload under the name it is given, and a second upload with the same name
   * replaces the first (its docs add that the change can lag behind a cache). So every upload
   * gets a name of its own: two files called photo.png never share an address, and the local
   * file name isn't sent.
   */
  async upload(filePath, ctx, contentType) {
    return asRejection(`${uploadLabel(contentType)} to Kie`, async () => {
      const { blob, type } = fileBlob(filePath, contentType);
      const name = `${randomUUID()}.${uploadExtension(type, filePath)}`;
      const form = new FormData();
      form.append('file', blob, name);
      form.append('uploadPath', 'images');
      form.append('fileName', name);
      const res = await http(ctx, { method: 'POST', url: UPLOAD_URL, headers: auth(ctx), body: form, timeoutMs: 300_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${describeBody(res)}`);
      return uploadedUrl(res.json);
    });
  },

  async submit(r, ctx, inputs) {
    const { url, body } = this.buildRequest(r, inputs);
    const res = await postJob(ctx, { url, headers: auth(ctx), json: body });
    const j = res.json;
    if (!j || typeof j.code !== 'number') throw new SubmitUnknown(`unexpected response: ${describeBody(res)}`);
    if (j.code === 200 && j.data?.taskId) return { nativeId: String(j.data.taskId) };
    if (j.code >= 500 || j.code === 200) throw new SubmitUnknown(`Kie code ${j.code}: ${describeBody(res)}`);
    throw new SubmitRejected(`Kie code ${j.code}: ${describeBody(res)}`, { code: j.code });
  },

  async status(nativeId, ctx) {
    const j = await getJson(ctx, `${BASE}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(nativeId)}`, auth(ctx));
    if (j?.code !== 200 || !j.data) throw readError(`Kie code ${j?.code}: ${j?.msg ?? 'no task data'}`, j?.code);
    const d = j.data;
    const state = STATES[d.state] ?? 'running';
    let outputs = [];
    if (state === 'succeeded') {
      try { outputs = JSON.parse(d.resultJson || '{}').resultUrls ?? []; } catch { outputs = []; }
    }
    const error = state === 'failed'
      ? { code: d.failCode || null, message: d.failMsg || 'the job failed', providerFault: /^5/.test(String(d.failCode ?? '')) }
      : undefined;
    const actualUsd = chargeOf(state, d.creditsConsumed);
    return { state, outputs, ...(error ? { error } : {}), ...(actualUsd === null ? {} : { actualUsd }) };
  },
};
