// Helpers shared by the adapters.
import fs from 'node:fs';
import path from 'node:path';
import { http, NetworkError, describeBody } from '../http.js';
import { SubmitRejected, SubmitUnknown } from './errors.js';

export const SUBMIT_TIMEOUT_MS = 120_000;

/**
 * Sends a job submission and classifies transport-level failures:
 * network errors, timeouts and 5xx are unknown outcomes; 4xx are clear rejections.
 * The caller still checks the body for a job id and any provider envelope code.
 */
export async function postJob(ctx, req) {
  let res;
  try {
    res = await http(ctx, { ...req, method: 'POST', timeoutMs: SUBMIT_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof NetworkError) {
      throw new SubmitUnknown(err.timeout ? 'the submit request timed out' : err.message);
    }
    throw err;
  }
  if (res.status >= 500) throw new SubmitUnknown(`HTTP ${res.status}: ${describeBody(res)}`, { status: res.status });
  if (res.status >= 400) throw new SubmitRejected(`HTTP ${res.status}: ${describeBody(res)}`, { status: res.status });
  return res;
}

/** GET (retried by the HTTP layer) that throws a plain Error on a non-2xx answer. */
export async function getJson(ctx, url, headers) {
  const res = await http(ctx, { method: 'GET', url, headers, timeoutMs: 30_000 });
  if (!res.ok) throw readError(`HTTP ${res.status}: ${describeBody(res)}`, res.status);
  return res.json;
}

/** An error from a read, carrying the HTTP (or envelope) status so callers can tell 4xx from 5xx. */
export function readError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

/**
 * Reads a local file into a Blob for uploads. The MIME type is `contentType` when the caller
 * read the file's type from its bytes, else it comes from the extension.
 */
export function fileBlob(filePath, contentType) {
  const type = contentType ?? MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  return { blob: new Blob([fs.readFileSync(filePath)], { type }), name: path.basename(filePath), type };
}

/** What an upload is called in an error message: "the image" or "the audio file". */
export const uploadLabel = (contentType) => (contentType?.startsWith('audio/') ? 'the audio file' : 'the image');

/** Wraps an upload so any failure counts as a clear rejection: no job exists yet. */
export async function asRejection(what, fn) {
  try {
    const url = await fn();
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('no file URL in the response');
    return url;
  } catch (err) {
    if (err instanceof SubmitRejected) throw err;
    throw new SubmitRejected(`couldn't upload ${what}: ${err.message}`);
  }
}

/** Placeholder shown in dry runs for a local image that would be uploaded at run time. */
export const pendingUpload = (filePath) => `(local file ${path.basename(filePath)}, uploaded at run time)`;

/**
 * Video fields shared by most providers: resolution, duration, aspect ratio, audio. For
 * image-to-video, the entry's `request.imageToVideoAspect` replaces the ratio (a string) or
 * leaves it out (null).
 */
export function videoFields(r, { durationAsString = false, entry } = {}) {
  let duration = r.duration;
  if (r.autoDuration) duration = durationAsString ? 'auto' : -1;
  else if (durationAsString) duration = String(r.duration);
  const fields = { resolution: r.resolution, duration, aspect_ratio: r.aspectRatio, generate_audio: r.audio };
  const req = entry?.request;
  if (r.mode === 'image-to-video' && req && Object.hasOwn(req, 'imageToVideoAspect')) {
    if (req.imageToVideoAspect === null) delete fields.aspect_ratio;
    else fields.aspect_ratio = req.imageToVideoAspect;
  }
  return fields;
}

/**
 * The media fields of a video request under one provider's field names (`names`: first, last,
 * refImages, refAudio). A reference list with nothing in it is left out, and the entry's
 * `request.referenceFields` (a task type, where the provider has one) is added to a
 * reference-to-video request.
 */
export function videoMedia(r, entry, names, { imageUrl, lastImageUrl, refImageUrls, refAudioUrls } = {}) {
  if (r.mode === 'reference-to-video') {
    return {
      ...(refImageUrls?.length ? { [names.refImages]: refImageUrls } : {}),
      ...(refAudioUrls?.length ? { [names.refAudio]: refAudioUrls } : {}),
      ...(entry?.request?.referenceFields ?? {}),
    };
  }
  return { ...(imageUrl ? { [names.first]: imageUrl } : {}), ...(lastImageUrl ? { [names.last]: lastImageUrl } : {}) };
}

/**
 * Image size and aspect fields from the entry's `request` block. Without one,
 * the adapter's default size field is used and the canonical size is sent as is.
 *
 * An edit with aspect "auto" uses the provider's own way of following the input image
 * (`edit.follow`): a value for the aspect field, no aspect field at all (`aspect: null`), or a
 * size preset per canonical size. A provider with none gets the ratio worked out from the image.
 */
export function imageFields(r, entry, defaultSizeField) {
  const req = entry?.request ?? {};
  const size = req.size ?? { field: defaultSizeField };
  const auto = r.aspectRatio === 'auto';
  const follow = auto ? entry?.edit?.follow : undefined;
  let aspect = auto ? r.effectiveAspect : r.aspectRatio;
  if (follow) aspect = Object.hasOwn(follow, 'aspect') ? follow.aspect : null;
  let value;
  if (follow?.size) {
    value = follow.size[r.size] ?? r.size;
  } else if (size.pixels) {
    if (!Array.isArray(r.pixels)) throw new Error(`no pixel size for ${r.model} ${r.size} ${r.aspectRatio}`);
    const [width, height] = r.pixels;
    value = size.pixels === 'object' ? { width, height } : `${width}*${height}`;
  } else {
    value = size.values?.[r.size] ?? r.size;
  }
  return { ...(req.aspect === false || !aspect ? {} : { aspect_ratio: aspect }), [size.field]: value };
}

/** The input images of an edit, under the provider's field name; nothing for other modes. */
export const editImages = (r, entry, imageUrls) =>
  (r.mode === 'image-edit' ? { [entry.edit.field]: imageUrls ?? [] } : {});

/** The provider's model id: its edit id for an edit when it has a separate one. */
export const modelId = (r, entry) => (r.mode === 'image-edit' ? entry.edit?.id ?? entry.id : entry.id);

/** "<id>/<suffix>", or the id alone when the entry maps the mode to "". An edit has its own path. */
export function endpointPath(r, entry) {
  if (r.mode === 'image-edit' && entry.edit?.id) return entry.edit.id;
  const suffix = entry.modes?.[r.mode] ?? r.mode;
  return suffix ? `${entry.id}/${suffix}` : entry.id;
}
