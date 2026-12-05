// The canonical request. Fills in the tool's own defaults before any provider
// sees the request, so every provider receives explicit values, and checks the
// request against the model's options so a bad option fails before any network call.
import fs from 'node:fs';
import path from 'node:path';
import { usageError } from './errors.js';
import { frameSize } from './pricing/formulas.js';
import { probeImage, nearestRatio } from './media.js';
import { variantFor } from './catalog.js';

/**
 * @typedef {object} CanonicalRequest
 * @property {string} model
 * @property {'video'|'image'} kind
 * @property {string} [frameSeries]
 * @property {'text-to-video'|'image-to-video'|'text-to-image'|'image-edit'} mode
 * @property {string} [prompt]
 * @property {string} [image]          URL, or absolute local path when imageIsLocal
 * @property {boolean} [imageIsLocal]
 * @property {InputImage[]} [images]   image-edit: the input images, in the order given
 * @property {number|null} [inputPixels]  image-edit: total pixels of the inputs; null when any is a URL
 * @property {string|null} [effectiveAspect]  image-edit with aspect "auto": the model's ratio closest to
 *                                     the first input; null when that input is a URL
 * @property {string} [resolution]     video
 * @property {string} [size]           image
 * @property {string} aspectRatio
 * @property {number} [duration]       seconds; -1 when autoDuration
 * @property {boolean} [autoDuration]  the provider picks the length; priced at the maximum
 * @property {number} [maxDuration]
 * @property {boolean} [audio]
 * @property {number} count
 */

/**
 * @typedef {object} InputImage
 * @property {string} source    URL, or absolute local path when isLocal
 * @property {boolean} isLocal
 * @property {'png'|'jpeg'|'webp'} [type]  local files only, read from the file's bytes
 * @property {number} [bytes]
 * @property {number} [width]
 * @property {number} [height]
 */

/** No provider takes a larger input image. */
export const MAX_INPUT_IMAGE_BYTES = 30_000_000;
export const AUTO_ASPECT = 'auto';

export const DEFAULTS = Object.freeze({ resolution: '720p', duration: 5, aspectRatio: '16:9', audio: true, size: '1K' });

const isUrl = (s) => /^https?:\/\//i.test(s);

/**
 * @param {string} modelId
 * @param {object} flags   parsed command-line values
 * @param {object} catalog
 * @param {{ cwd: string, requirePrompt: boolean, allowVariants?: boolean }} opts  `allowVariants`
 *        accepts a resolution that only a provider's variant of the model sells
 * @returns {CanonicalRequest}
 */
export function buildCanonicalRequest(modelId, flags, catalog, { cwd, requirePrompt, allowVariants = false }) {
  if (!modelId) throw usageError('name a model, for example: cheapgen quote seedance-2.0-mini');
  const model = catalog.models[modelId];
  if (!model) {
    throw usageError(`unknown model "${modelId}". Run \`cheapgen models\` to see the supported models.`);
  }

  const prompt = flags.prompt;
  if (requirePrompt && (typeof prompt !== 'string' || !prompt.trim())) {
    throw usageError('--prompt is required');
  }

  // --image is repeatable on the command line; other callers may pass one value.
  const given = flags.image === undefined ? [] : [flags.image].flat();
  const editing = model.kind === 'image' && given.length > 0;
  if (model.kind !== 'image' && given.length > 1) {
    throw usageError(`${modelId} takes one --image (the first frame), got ${given.length}`);
  }

  let image;
  let imageIsLocal = false;
  if (model.kind !== 'image' && given.length === 1) {
    if (isUrl(given[0])) image = given[0];
    else {
      image = path.resolve(cwd, given[0]);
      if (!fs.existsSync(image)) throw usageError(`--image file not found: ${given[0]}`);
      imageIsLocal = true;
    }
  }

  const aspectRatio = flags.aspect ?? (editing ? AUTO_ASPECT : DEFAULTS.aspectRatio);
  if (aspectRatio === AUTO_ASPECT && !editing) {
    throw usageError('--aspect auto follows an input image, so it needs --image on an image model. '
      + `Choose one of: ${model.aspectRatios.join(', ')}`);
  }
  if (aspectRatio !== AUTO_ASPECT && !model.aspectRatios.includes(aspectRatio)) {
    throw usageError(`${modelId} doesn't support aspect ratio ${aspectRatio}. Choose one of: ${model.aspectRatios.join(', ')}`);
  }

  if (model.kind === 'image') {
    for (const f of ['res', 'duration', 'audio', 'no-audio']) {
      if (flags[f] !== undefined) throw usageError(`--${f} doesn't apply to image models`);
    }
    const size = flags.size ?? (model.sizes?.includes(DEFAULTS.size) ? DEFAULTS.size : model.sizes?.[0]);
    if (model.sizes && !model.sizes.includes(size)) {
      throw usageError(`${modelId} doesn't support size ${size}. Choose one of: ${model.sizes.join(', ')}`);
    }
    const frameSeries = model.frameSeries ?? modelId;
    if (!editing) {
      // Pixels for providers that take explicit sizes; null when the model has no table.
      const pixels = frameSize({ frameSeries, size, aspectRatio }, catalog.frameSizes);
      return withMode(model, { model: modelId, kind: 'image', frameSeries,
        mode: 'text-to-image', prompt, size, aspectRatio, pixels, count: 1 });
    }

    if (!model.modes.includes('image-edit')) {
      throw usageError(`${modelId} is a text-to-image model; it doesn't take input images`);
    }
    const max = model.edit?.maxImages;
    if (max && given.length > max) {
      throw usageError(`${modelId} takes at most ${max} input images, got ${given.length}`);
    }
    const images = given.map((src) => inputImage(src, cwd));
    const first = images[0];
    const effectiveAspect = aspectRatio !== AUTO_ASPECT ? null
      : first.isLocal ? nearestRatio(first.width, first.height, model.aspectRatios) : null;
    const sizedBy = aspectRatio === AUTO_ASPECT ? effectiveAspect : aspectRatio;
    const pixels = sizedBy ? frameSize({ frameSeries, size, aspectRatio: sizedBy }, catalog.frameSizes) : null;
    const inputPixels = images.every((i) => i.isLocal) ? images.reduce((sum, i) => sum + i.width * i.height, 0) : null;
    return withMode(model, { model: modelId, kind: 'image', frameSeries, mode: 'image-edit', prompt, size, aspectRatio,
      effectiveAspect, pixels, images: Object.freeze(images), inputPixels, count: 1 });
  }

  if (flags.size !== undefined) throw usageError('--size applies to image models; use --res for video');
  const resolution = flags.res ?? DEFAULTS.resolution;
  const variant = variantFor(model, resolution);
  if (!model.resolutions.includes(resolution) && !(variant && allowVariants)) {
    throw usageError(`${modelId} doesn't support ${resolution}. Choose one of: ${model.resolutions.join(', ')}`
      + (variant ? `. ${variant.note} To allow that, run: cheapgen config set allowVariants true` : ''));
  }

  let duration = DEFAULTS.duration;
  let autoDuration = false;
  if (flags.duration !== undefined) {
    const raw = String(flags.duration).trim().toLowerCase();
    if (raw === 'auto' || raw === '-1') {
      if (!flags['allow-auto-duration']) {
        throw usageError('--duration auto lets the provider choose the length, so the cost is only known afterwards. '
          + 'Pass a number of seconds, or add --allow-auto-duration to accept the maximum possible cost.');
      }
      autoDuration = true;
      duration = -1;
    } else {
      duration = Number(raw);
      if (!Number.isInteger(duration)) throw usageError(`--duration must be a whole number of seconds, got "${flags.duration}"`);
    }
  }
  const { min, max } = model.durations;
  if (!autoDuration && (duration < min || duration > max)) {
    throw usageError(`${modelId} supports durations from ${min} to ${max} seconds, got ${duration}`);
  }

  if (flags.audio && flags['no-audio']) throw usageError('pass either --audio or --no-audio, not both');
  const audio = flags['no-audio'] ? false : DEFAULTS.audio;

  return withMode(model, {
    model: modelId, kind: 'video', frameSeries: model.frameSeries ?? modelId,
    mode: image ? 'image-to-video' : 'text-to-video',
    prompt, image, imageIsLocal, resolution, aspectRatio, duration, autoDuration, maxDuration: max, audio, count: 1,
    ...(variant ? { variant: Object.freeze({ id: variant.id, provider: variant.provider, label: variant.label, note: variant.note }) } : {}),
  });
}

/** The warning shown when a request is for a provider's variant of the model. */
export function variantWarning(request) {
  return `${request.resolution} on ${request.model} is a variant: ${request.variant.note}`;
}

/** One input image: a URL is passed through unread; a local file is measured and checked. */
function inputImage(src, cwd) {
  if (isUrl(src)) return Object.freeze({ source: src, isLocal: false });
  const file = path.resolve(cwd, src);
  if (!fs.existsSync(file)) throw usageError(`--image file not found: ${src}`);
  let info = null;
  try { info = probeImage(file); } catch { info = null; }
  if (!info) throw usageError(`--image ${src} isn't a PNG, JPEG or WebP image. Input images must be one of those three.`);
  if (info.bytes > MAX_INPUT_IMAGE_BYTES) {
    throw usageError(`--image ${src} is ${(info.bytes / 1e6).toFixed(1)} MB. Input images can be at most `
      + `${MAX_INPUT_IMAGE_BYTES / 1e6} MB.`);
  }
  return Object.freeze({ source: file, isLocal: true, ...info });
}

function withMode(model, request) {
  if (!model.modes.includes(request.mode)) {
    throw usageError(`${request.model} doesn't support ${request.mode}. It supports: ${model.modes.join(', ')}`);
  }
  return Object.freeze(request);
}

/**
 * The request as priced: an auto duration is priced at the model's maximum, and an edit that
 * follows its input image at the ratio worked out from that image.
 */
export function pricedRequest(request) {
  if (request.autoDuration) return { ...request, duration: request.maxDuration };
  if (request.aspectRatio === AUTO_ASPECT && request.effectiveAspect) return { ...request, aspectRatio: request.effectiveAspect };
  return request;
}

/** Parameters written to the spend log. Never the prompt. */
export function logParams(request) {
  if (request.kind === 'image') {
    return { size: request.size, aspectRatio: request.aspectRatio, count: request.count,
      ...(request.images ? { inputImages: request.images.length } : {}) };
  }
  return {
    resolution: request.resolution,
    duration: request.autoDuration ? 'auto' : request.duration,
    aspectRatio: request.aspectRatio,
    audio: request.audio,
    ...(request.image ? { image: true } : {}),
  };
}

/** A one-line description, e.g. "seedance-2.0-mini · text-to-video · 480p · 5s · 16:9 · audio on". */
export function describeRequest(r) {
  if (r.kind === 'image') {
    const inputs = r.images ? [`${r.images.length} image${r.images.length === 1 ? '' : 's'}`] : [];
    return [r.model, r.mode, ...inputs, r.size, r.aspectRatio].join(' · ');
  }
  return [r.model, r.mode, r.resolution, r.autoDuration ? `auto (up to ${r.maxDuration}s)` : `${r.duration}s`,
    r.aspectRatio, r.audio ? 'audio on' : 'audio off'].join(' · ');
}
