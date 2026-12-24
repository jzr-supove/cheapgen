// The canonical request. Fills in the tool's own defaults before any provider
// sees the request, so every provider receives explicit values, and checks the
// request against the model's options so a bad option fails before any network call.
import fs from 'node:fs';
import path from 'node:path';
import { usageError } from './errors.js';
import { frameSize } from './pricing/formulas.js';
import { probeImage, probeAudio, probeVideo, nearestRatio } from './media.js';
import { variantFor } from './catalog.js';

/**
 * @typedef {object} CanonicalRequest
 * @property {string} model
 * @property {'video'|'image'} kind
 * @property {string} [frameSeries]
 * @property {'text-to-video'|'image-to-video'|'reference-to-video'|'video-edit'|'video-extend'|'text-to-image'|'image-edit'} mode
 * @property {string} [prompt]
 * @property {string} [image]          URL, or absolute local path when imageIsLocal
 * @property {boolean} [imageIsLocal]
 * @property {InputImage} [lastImage]  image-to-video: the last frame
 * @property {InputImage[]} [refImages]  reference-to-video: the reference images, in the order given
 * @property {InputAudio[]} [refAudio]   reference-to-video: the reference audio files, in the order given
 * @property {InputVideo[]} [refVideos]  reference-to-video: the reference videos, in the order given
 * @property {InputVideo} [sourceVideo]  video-edit and video-extend: the video to change or continue
 * @property {boolean} [videoInput]    true when the request carries any input video
 * @property {number|null} [inputSeconds]  total length of the input videos; null when a URL video's length is unknown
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
 * @property {boolean} [draft]        a 480p draft the provider can finish at a higher resolution
 * @property {{ job: string, draftId: string }} [finish]  finishes this draft (see drafts.js)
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

/**
 * @typedef {object} InputAudio
 * @property {string} source    URL, or absolute local path when isLocal
 * @property {boolean} isLocal
 * @property {'wav'|'mp3'} [type]  local files only, read from the file's bytes
 * @property {number} [bytes]
 * @property {number|null} [seconds]  null when the file doesn't state its length
 */

/**
 * @typedef {object} InputVideo
 * @property {string} source    URL, or absolute local path when isLocal
 * @property {boolean} isLocal
 * @property {'mp4'|'mov'} [type]  local files only, read from the file's bytes
 * @property {number} [bytes]
 * @property {number} [seconds]
 * @property {number} [width]
 * @property {number} [height]
 */

/** No provider takes a larger input image. */
export const MAX_INPUT_IMAGE_BYTES = 30_000_000;
/** What the video models accept as a first frame, last frame or reference image. */
const FRAME_SIDE = Object.freeze({ min: 300, max: 6000 });
const FRAME_RATIO = Object.freeze({ min: 0.4, max: 2.5 });
const MAX_AUDIO_BYTES = 15_000_000;
const MIN_AUDIO_SECONDS = 2;
/** Encoders pad a clip by a few hundredths of a second; providers allow about this much. */
const AUDIO_SLACK_SECONDS = 0.2;
const REFERENCE_MODE = 'reference-to-video';
const EDIT_MODE = 'video-edit';
const EXTEND_MODE = 'video-extend';
/** ByteDance's limit for an input video. */
export const MAX_INPUT_VIDEO_BYTES = 200_000_000;
/** Slack on input video lengths, as for audio: containers round a clip's length. */
const VIDEO_SLACK_SECONDS = 0.2;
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
export function buildCanonicalRequest(modelId, flags, catalog, options) {
  const draft = flags.draft ? draftResolution(modelId, flags, catalog) : null;
  const request = buildRequestWithoutOptions(modelId, draft ? { ...flags, res: draft } : flags, catalog, options);
  const seed = parseSeed(flags.seed);
  if (seed === undefined && !draft) return request;
  return Object.freeze({ ...request, ...(draft ? { draft: true } : {}), ...(seed === undefined ? {} : { seed }) });
}

/** The resolution of a --draft request, or null for an unknown model (reported with the other checks). */
function draftResolution(modelId, flags, catalog) {
  const model = catalog.models[modelId];
  if (!model) return null;
  if (!model.draft) {
    const having = Object.keys(catalog.models).filter((id) => catalog.models[id].draft);
    throw usageError(`${modelId} has no drafts${having.length ? `; --draft works with ${having.join(', ')}` : ''}`);
  }
  const { resolution, finishResolutions } = model.draft;
  if (flags.res !== undefined && flags.res !== resolution) {
    throw usageError(`a draft is always ${resolution}: leave out --res ${flags.res}. Finishing the draft makes it `
      + `${finishResolutions.join(' or ')}.`);
  }
  return resolution;
}

/** The largest seed taken: every provider that documents a seed takes a 32-bit signed integer. */
export const MAX_SEED = 2_147_483_647;

/** --seed as an integer from 0 to MAX_SEED, or undefined when it isn't given. */
function parseSeed(value) {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (!/^\d+$/.test(text) || Number(text) > MAX_SEED) {
    throw usageError(`--seed must be a whole number from 0 to ${MAX_SEED}, got "${value}"`);
  }
  return Number(text);
}

function buildRequestWithoutOptions(modelId, flags, catalog, { cwd, requirePrompt, allowVariants = false }) {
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

  const lastGiven = [flags['last-image'] ?? []].flat();
  const refImagesGiven = [flags['ref-image'] ?? []].flat();
  const refAudioGiven = [flags['ref-audio'] ?? []].flat();
  const refVideosGiven = [flags['ref-video'] ?? []].flat();
  const editGiven = [flags['edit-video'] ?? []].flat();
  const extendGiven = [flags['extend-video'] ?? []].flat();
  if (model.kind === 'image') {
    const flag = [['--last-image', lastGiven], ['--ref-image', refImagesGiven], ['--ref-audio', refAudioGiven],
      ['--ref-video', refVideosGiven], ['--edit-video', editGiven], ['--extend-video', extendGiven],
      ['--input-seconds', flags['input-seconds'] === undefined ? [] : [1]]].find(([, v]) => v.length)?.[0];
    if (flag) throw usageError(`${flag} applies to video models; ${modelId} is an image model`);
  }
  const source = model.kind === 'image' ? null : sourceFlag(modelId, flags, { given, lastGiven, refImagesGiven, refAudioGiven,
    refVideosGiven, editGiven, extendGiven });

  let image;
  let imageIsLocal = false;
  if (model.kind !== 'image' && given.length === 1) {
    if (isUrl(given[0])) image = given[0];
    else {
      image = path.resolve(cwd, given[0]);
      if (!fs.existsSync(image)) throw usageError(`--image file not found: ${given[0]}`);
      imageIsLocal = true;
      // A first frame cheapgen can read is checked against the model's limits; other files pass as they are.
      const info = readImage(image);
      if (info) checkFrame(info, given[0], '--image');
    }
  }

  // An edited or extended video keeps the input's shape; 16:9 stands in only for pricing by frame size.
  const aspectRatio = source ? DEFAULTS.aspectRatio : flags.aspect ?? (editing ? AUTO_ASPECT : DEFAULTS.aspectRatio);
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
  const resolution = flags.res ?? (model.resolutions.includes(DEFAULTS.resolution) ? DEFAULTS.resolution : model.resolutions[0]);
  const variant = variantFor(model, resolution);
  if (!model.resolutions.includes(resolution) && !(variant && allowVariants)) {
    throw usageError(`${modelId} doesn't support ${resolution}. Choose one of: ${model.resolutions.join(', ')}`
      + (variant ? `. ${variant.note} To allow that, run: cheapgen config set allowVariants true` : ''));
  }

  let duration = DEFAULTS.duration;
  let autoDuration = false;
  if (flags.duration !== undefined && source?.mode !== EDIT_MODE) {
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
  if (source?.mode !== EDIT_MODE && !autoDuration && (duration < min || duration > max)) {
    throw usageError(`${modelId} supports durations from ${min} to ${max} seconds, got ${duration}`);
  }

  if (flags.audio && flags['no-audio']) throw usageError('pass either --audio or --no-audio, not both');
  const audio = flags['no-audio'] ? false : DEFAULTS.audio;

  // The model takes a first frame, a first and last frame, or references: never a mix.
  const referencing = refImagesGiven.length + refAudioGiven.length + refVideosGiven.length > 0;
  if (lastGiven.length > 1) throw usageError(`${modelId} takes one --last-image, got ${lastGiven.length}`);
  if (referencing && (given.length || lastGiven.length)) {
    throw usageError('--ref-image, --ref-video and --ref-audio can\'t be combined with --image or --last-image: the model '
      + 'takes a first frame, a first and last frame, or references, not a mix');
  }
  if (lastGiven.length && !given.length) throw usageError('--last-image needs --image (the first frame)');
  const lastImage = lastGiven.length ? frameImage(lastGiven[0], cwd, '--last-image') : undefined;
  const references = referencing
    ? referenceInputs(modelId, model, { refImagesGiven, refAudioGiven, refVideosGiven }, prompt, cwd) : {};
  const sourceVideo = source ? sourceInput(modelId, model, source, cwd) : undefined;
  const videos = sourceVideo ? [sourceVideo] : references.refVideos ?? [];
  const inputSeconds = videos.length ? totalInputSeconds(videos, flags['input-seconds']) : undefined;
  if (!videos.length && flags['input-seconds'] !== undefined) {
    throw usageError('--input-seconds is the length of input videos given as URLs; no video was given');
  }
  if (typeof inputSeconds === 'number' && flags['input-seconds'] !== undefined) {
    checkGivenLength(modelId, model, source, inputSeconds, videos);
  }
  if (source?.mode === EDIT_MODE) {
    // The edited video is as long as the input, and never shorter than the model's shortest video
    // (a 2 s input on the 2.0 models gives 4 s).
    // An input a little over the longest video (within the slack) gives the longest video.
    duration = inputSeconds === null ? null
      : Math.min(Math.max(Math.ceil(inputSeconds - 1e-9), model.durations.min), model.durations.max);
  }

  return withMode(model, {
    model: modelId, kind: 'video', frameSeries: model.frameSeries ?? modelId,
    mode: source ? source.mode : referencing ? REFERENCE_MODE : image ? 'image-to-video' : 'text-to-video',
    prompt, image, imageIsLocal, resolution, aspectRatio, duration, autoDuration, maxDuration: max, audio, count: 1,
    ...(image && !referencing && !source ? { aspectChosen: flags.aspect !== undefined } : {}),
    ...(lastImage ? { lastImage } : {}),
    ...references,
    ...(sourceVideo ? { sourceVideo } : {}),
    ...(videos.length ? { videoInput: true, inputSeconds } : {}),
    ...(variant ? { variant: Object.freeze({ id: variant.id, provider: variant.provider, label: variant.label, note: variant.note }) } : {}),
  });
}

/** The reference images, videos and audio of a reference-to-video request, checked against the model's limits. */
function referenceInputs(modelId, model, { refImagesGiven: imagesGiven, refAudioGiven: audioGiven, refVideosGiven: videosGiven },
  prompt, cwd) {
  const limits = model.references;
  if (!limits || !model.modes.includes(REFERENCE_MODE)) throw usageError(`${modelId} doesn't take reference inputs`);
  if (videosGiven.length && !limits.maxVideos) throw usageError(`${modelId} doesn't take reference videos`);
  if (videosGiven.length > (limits.maxVideos ?? 0)) {
    throw usageError(`${modelId} takes at most ${limits.maxVideos} reference videos, got ${videosGiven.length}`);
  }
  if (imagesGiven.length > limits.maxImages) {
    throw usageError(`${modelId} takes at most ${limits.maxImages} reference images, got ${imagesGiven.length}`);
  }
  if (audioGiven.length > limits.maxAudio) {
    throw usageError(`${modelId} takes at most ${limits.maxAudio} reference audio files, got ${audioGiven.length}`);
  }
  if (audioGiven.length && !imagesGiven.length && !videosGiven.length && !limits.audioAlone) {
    throw usageError(`${modelId} can't use reference audio alone: add at least one reference image (--ref-image) or video (--ref-video)`);
  }
  const refImages = imagesGiven.map((src) => frameImage(src, cwd, '--ref-image'));
  const maxSeconds = limits.maxAudioSeconds;
  const refAudio = audioGiven.map((src) => inputAudio(src, cwd, modelId, maxSeconds));
  const total = refAudio.reduce((sum, a) => sum + (a.seconds ?? 0), 0);
  if (maxSeconds && total > maxSeconds + AUDIO_SLACK_SECONDS) {
    throw usageError(`the --ref-audio files add up to ${total.toFixed(1)} seconds. ${modelId} takes at most ${maxSeconds} `
      + 'seconds of reference audio in total.');
  }
  const { min: minVideo, max: maxVideo } = { min: limits.minVideoSeconds ?? 2, max: limits.maxVideoSeconds };
  const refVideos = videosGiven.map((src) => inputVideo(src, cwd, '--ref-video', modelId, { min: minVideo, max: maxVideo }));
  const videoTotal = refVideos.reduce((sum, v) => sum + (v.seconds ?? 0), 0);
  if (maxVideo && videoTotal > maxVideo + VIDEO_SLACK_SECONDS) {
    throw usageError(`the --ref-video files add up to ${videoTotal.toFixed(1)} seconds. ${modelId} takes at most ${maxVideo} `
      + 'seconds of reference video in total.');
  }
  const counts = { image: refImages.length, audio: refAudio.length, video: refVideos.length };
  const what = { image: 'reference image', audio: 'reference audio file', video: 'reference video' };
  for (const name of promptNames(prompt)) {
    const have = counts[name.kind];
    if (name.number < 1 || name.number > have) {
      const w = what[name.kind];
      throw usageError(`the prompt names @${name.kind}${name.number}, but ${have === 0 ? `no ${w} was` : `only ${have} ${w}${have === 1 ? ' was' : 's were'}`} given`);
    }
  }
  return { refImages: Object.freeze(refImages), refAudio: Object.freeze(refAudio),
    ...(refVideos.length ? { refVideos: Object.freeze(refVideos) } : {}) };
}

/**
 * Which of --edit-video and --extend-video was given, checked against the other flags, or null.
 * @returns {{ mode: 'video-edit'|'video-extend', flag: string, src: string } | null}
 */
function sourceFlag(modelId, flags, g) {
  if (g.editGiven.length && g.extendGiven.length) throw usageError('pass either --edit-video or --extend-video, not both');
  const [flag, list, mode] = g.editGiven.length ? ['--edit-video', g.editGiven, EDIT_MODE]
    : g.extendGiven.length ? ['--extend-video', g.extendGiven, EXTEND_MODE] : [];
  if (!flag) return null;
  if (list.length > 1) throw usageError(`${flag} takes one video, got ${list.length}`);
  const other = [['--image', g.given], ['--last-image', g.lastGiven], ['--ref-image', g.refImagesGiven],
    ['--ref-audio', g.refAudioGiven], ['--ref-video', g.refVideosGiven]].find(([, v]) => v.length)?.[0];
  if (other) throw usageError(`${flag} can't be combined with ${other}`);
  if (mode === EDIT_MODE && flags.duration !== undefined) {
    throw usageError('--duration doesn\'t apply to --edit-video: the edited video is as long as the input');
  }
  if (mode === EXTEND_MODE && flags.duration !== undefined && ['auto', '-1'].includes(String(flags.duration).trim().toLowerCase())) {
    throw usageError('--duration auto doesn\'t apply to --extend-video: give the length of the new part in seconds');
  }
  if (flags.aspect !== undefined) throw usageError(`--aspect doesn't apply to ${flag}: the result keeps the input video's shape`);
  return { mode, flag, src: list[0] };
}

/** The video to edit or extend, checked against the model's limits for that use. */
function sourceInput(modelId, model, source, cwd) {
  if (!model.modes.includes(source.mode)) {
    throw usageError(`${modelId} doesn't support ${source.mode}. It supports: ${model.modes.join(', ')}`);
  }
  const range = source.mode === EDIT_MODE ? model.videoInput?.editSeconds : model.videoInput?.extendSeconds;
  return inputVideo(source.src, cwd, source.flag, modelId, range ?? {});
}

/** Holds a length that includes --input-seconds to the limits a measured file meets. */
function checkGivenLength(modelId, model, source, seconds, videos) {
  if (source) {
    const { min, max } = (source.mode === EDIT_MODE ? model.videoInput?.editSeconds : model.videoInput?.extendSeconds) ?? {};
    if ((min && seconds < min - VIDEO_SLACK_SECONDS) || (max && seconds > max + VIDEO_SLACK_SECONDS)) {
      throw usageError(`--input-seconds ${seconds} is outside what ${modelId} takes for ${source.flag}: ${min ?? 0} to ${max} seconds`);
    }
    return;
  }
  const urls = videos.filter((v) => !v.isLocal).length;
  const urlSeconds = Math.round((seconds - videos.reduce((sum, v) => sum + (v.isLocal ? v.seconds : 0), 0)) * 1000) / 1000;
  const min = model.references?.minVideoSeconds ?? 2;
  if (urlSeconds < urls * min - VIDEO_SLACK_SECONDS) {
    throw usageError(`--input-seconds ${urlSeconds} is too short for ${urls} reference video${urls > 1 ? 's' : ''} given as URLs: `
      + `each is at least ${min} seconds long, so at least ${urls * min} seconds in total`);
  }
  const max = model.references?.maxVideoSeconds;
  if (max && seconds > max + VIDEO_SLACK_SECONDS) {
    throw usageError(`the --ref-video videos add up to ${seconds} seconds with --input-seconds. ${modelId} takes at most ${max} `
      + 'seconds of reference video in total.');
  }
}

/** The input videos' total length: measured local files plus --input-seconds for the URLs; null when unknown. */
function totalInputSeconds(videos, given) {
  const urls = videos.filter((v) => !v.isLocal).length;
  if (given !== undefined) {
    if (!urls) throw usageError('--input-seconds is the length of input videos given as URLs; every video given is a local file, which is measured');
    const n = Number(String(given).trim());
    if (!Number.isFinite(n) || n <= 0) throw usageError(`--input-seconds must be a number of seconds above 0, got "${given}"`);
  }
  if (urls && given === undefined) return null;
  const local = videos.reduce((sum, v) => sum + (v.isLocal ? v.seconds : 0), 0);
  return Math.round((local + (urls ? Number(given) : 0)) * 1000) / 1000;
}

/** An input video: a URL is passed through unread; a local MP4 or MOV is measured and checked. */
function inputVideo(src, cwd, flag, modelId, { min, max } = {}) {
  if (isUrl(src)) return Object.freeze({ source: src, isLocal: false });
  const file = path.resolve(cwd, src);
  if (!fs.existsSync(file)) throw usageError(`${flag} file not found: ${src}`);
  let info = null;
  try { info = probeVideo(file); } catch { info = null; }
  if (!info) throw usageError(`${flag} ${src} isn't an MP4 or MOV video cheapgen can read. Input videos must be MP4 or MOV.`);
  if (info.bytes > MAX_INPUT_VIDEO_BYTES) {
    throw usageError(`${flag} ${src} is ${(info.bytes / 1e6).toFixed(1)} MB. Input videos can be at most ${MAX_INPUT_VIDEO_BYTES / 1e6} MB.`);
  }
  if (Math.min(info.width, info.height) < FRAME_SIDE.min || Math.max(info.width, info.height) > FRAME_SIDE.max) {
    throw usageError(`${flag} ${src} is ${info.width}×${info.height} pixels. Each side must be between ${FRAME_SIDE.min} and `
      + `${FRAME_SIDE.max} pixels.`);
  }
  if ((min && info.seconds < min - VIDEO_SLACK_SECONDS) || (max && info.seconds > max + VIDEO_SLACK_SECONDS)) {
    throw usageError(`${flag} ${src} is ${info.seconds.toFixed(1)} seconds long. ${modelId} takes ${min ?? 0} to ${max} seconds here.`);
  }
  return Object.freeze({ source: file, isLocal: true, ...info });
}

// An input named in the prompt: "@image1", "@Image 1" or "[Image1]" (the spellings fal,
// WaveSpeed and Replicate document), and the same for audio.
const PROMPT_NAME = /(?<![\w@])@(image|audio|video) ?(\d+)(?!\w)|\[(image|audio|video) ?(\d+)\]/gi;
const PROMPT_NAME_STYLES = Object.freeze({
  plain: (kind, n) => `@${kind}${n}`,
  spaced: (kind, n) => `@${kind} ${n}`,
  bracket: (kind, n) => `[${kind}${n}]`,
});
const capitalized = (kind) => kind[0].toUpperCase() + kind.slice(1).toLowerCase();

/** The inputs a prompt names, as `{ kind: 'image'|'audio'|'video', number }`. */
export function promptNames(prompt) {
  if (typeof prompt !== 'string') return [];
  return [...prompt.matchAll(PROMPT_NAME)].map((m) => ({ kind: (m[1] ?? m[3]).toLowerCase(), number: Number(m[2] ?? m[4]) }));
}

/**
 * The prompt with each named input written the way one provider documents it: `plain`
 * ("@Image1"), `spaced` ("@Image 1") or `bracket` ("[Image1]"). Only a reference-to-video
 * request has names; any other prompt is returned as it is.
 */
export function promptFor(request, style) {
  if (request.mode !== REFERENCE_MODE || typeof request.prompt !== 'string') return request.prompt;
  const write = PROMPT_NAME_STYLES[style];
  return request.prompt.replace(PROMPT_NAME, (_, k1, n1, k2, n2) => write(capitalized(k1 ?? k2), Number(n1 ?? n2)));
}

/** What a local image file is, or null when it isn't a PNG, JPEG or WebP that can be read. */
function readImage(file) {
  try { return probeImage(file); } catch { return null; }
}

/** Refuses an image the video models don't accept as a frame or a reference. */
function checkFrame(info, src, flag) {
  if (info.bytes > MAX_INPUT_IMAGE_BYTES) {
    throw usageError(`${flag} ${src} is ${(info.bytes / 1e6).toFixed(1)} MB. Input images can be at most `
      + `${MAX_INPUT_IMAGE_BYTES / 1e6} MB.`);
  }
  const size = `${info.width}×${info.height}`;
  if (Math.min(info.width, info.height) < FRAME_SIDE.min || Math.max(info.width, info.height) > FRAME_SIDE.max) {
    throw usageError(`${flag} ${src} is ${size} pixels. Each side must be between ${FRAME_SIDE.min} and ${FRAME_SIDE.max} pixels.`);
  }
  const ratio = info.width / info.height;
  if (ratio < FRAME_RATIO.min || ratio > FRAME_RATIO.max) {
    throw usageError(`${flag} ${src} is ${size} pixels. Its width divided by its height must be between `
      + `${FRAME_RATIO.min} and ${FRAME_RATIO.max}.`);
  }
}

/** A last frame or reference image: a URL is passed through unread; a local file is measured and checked. */
function frameImage(src, cwd, flag) {
  if (isUrl(src)) return Object.freeze({ source: src, isLocal: false });
  const file = path.resolve(cwd, src);
  if (!fs.existsSync(file)) throw usageError(`${flag} file not found: ${src}`);
  const info = readImage(file);
  if (!info) throw usageError(`${flag} ${src} isn't a PNG, JPEG or WebP image. It must be one of those three.`);
  checkFrame(info, src, flag);
  return Object.freeze({ source: file, isLocal: true, ...info });
}

/** A reference audio file: a URL is passed through unread; a local file is measured and checked. */
function inputAudio(src, cwd, modelId, maxSeconds) {
  if (isUrl(src)) return Object.freeze({ source: src, isLocal: false });
  const file = path.resolve(cwd, src);
  if (!fs.existsSync(file)) throw usageError(`--ref-audio file not found: ${src}`);
  let info = null;
  try { info = probeAudio(file); } catch { info = null; }
  if (!info) throw usageError(`--ref-audio ${src} isn't a WAV or MP3 file. Reference audio must be one of those two.`);
  if (info.bytes > MAX_AUDIO_BYTES) {
    throw usageError(`--ref-audio ${src} is ${(info.bytes / 1e6).toFixed(1)} MB. Reference audio can be at most `
      + `${MAX_AUDIO_BYTES / 1e6} MB.`);
  }
  // An MP3 that doesn't state its length is passed on unchecked.
  if (info.seconds !== null && maxSeconds
    && (info.seconds < MIN_AUDIO_SECONDS - AUDIO_SLACK_SECONDS || info.seconds > maxSeconds + AUDIO_SLACK_SECONDS)) {
    throw usageError(`--ref-audio ${src} is ${info.seconds.toFixed(1)} seconds long. ${modelId} takes reference audio of `
      + `${MIN_AUDIO_SECONDS} to ${maxSeconds} seconds.`);
  }
  return Object.freeze({ source: file, isLocal: true, ...info });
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
  const seed = request.seed === undefined ? {} : { seed: request.seed };
  if (request.kind === 'image') {
    return { size: request.size, aspectRatio: request.aspectRatio, count: request.count,
      ...(request.images ? { inputImages: request.images.length } : {}), ...seed };
  }
  return {
    resolution: request.resolution,
    duration: request.autoDuration ? 'auto' : request.duration,
    aspectRatio: request.aspectRatio,
    audio: request.audio,
    ...(request.image ? { image: true } : {}),
    ...(request.lastImage ? { lastImage: true } : {}),
    ...(request.refImages ? { refImages: request.refImages.length, refAudio: request.refAudio.length } : {}),
    ...(request.refVideos ? { refVideos: request.refVideos.length } : {}),
    ...(request.sourceVideo ? { sourceVideo: true } : {}),
    ...(request.videoInput ? { inputSeconds: loggedSeconds(request) } : {}),
    ...(request.draft ? { draft: true } : {}),
    ...(request.finish ? { draftJob: request.finish.job } : {}),
    ...seed,
  };
}

/** The input videos' length for the log. A draft's is exact, because finishing the draft is priced from it. */
function loggedSeconds({ inputSeconds, draft, finish }) {
  return inputSeconds === null || draft || finish ? inputSeconds : Math.round(inputSeconds * 10) / 10;
}

/** "12.0s" for a known length, "length unknown" otherwise. */
const lengthOf = (seconds) => (typeof seconds === 'number' ? `${seconds.toFixed(1)}s` : 'length unknown');

/** What a video request was given besides the prompt, e.g. "first + last frame" or "2 images, 1 audio". */
function describeInputs(r) {
  if (r.lastImage) return ['first + last frame'];
  if (r.sourceVideo) return [`${lengthOf(r.inputSeconds) === 'length unknown' ? 'input length unknown' : `${lengthOf(r.inputSeconds)} input`}`];
  if (r.mode !== REFERENCE_MODE) return [];
  const images = r.refImages.length;
  const videos = r.refVideos?.length ?? 0;
  const counts = [...(images ? [`${images} image${images === 1 ? '' : 's'}`] : []),
    ...(videos ? [`${videos} video${videos === 1 ? '' : 's'} (${lengthOf(r.inputSeconds)})`] : []),
    ...(r.refAudio.length ? [`${r.refAudio.length} audio`] : [])];
  return [counts.join(', ')];
}

/** A one-line description, e.g. "seedance-2.0-mini · text-to-video · 480p · 5s · 16:9 · audio on". */
export function describeRequest(r) {
  if (r.finish) return `${r.model} · finish draft ${r.finish.job} · ${r.resolution}${describeLength(r)}`;
  return [describeWithoutOptions(r), ...(r.seed === undefined ? [] : [`seed ${r.seed}`]), ...(r.draft ? ['draft'] : [])].join(' · ');
}

const describeLength = (r) => (r.autoDuration ? ` · auto (up to ${r.maxDuration}s)`
  : typeof r.duration === 'number' ? ` · ${r.duration}s` : '');

function describeWithoutOptions(r) {
  if (r.kind === 'image') {
    const inputs = r.images ? [`${r.images.length} image${r.images.length === 1 ? '' : 's'}`] : [];
    return [r.model, r.mode, ...inputs, r.size, r.aspectRatio].join(' · ');
  }
  const audio = r.audio ? 'audio on' : 'audio off';
  if (r.mode === EDIT_MODE) return [r.model, r.mode, ...describeInputs(r), r.resolution, audio].join(' · ');
  if (r.mode === EXTEND_MODE) return [r.model, r.mode, ...describeInputs(r), r.resolution, `+${r.duration}s`, audio].join(' · ');
  return [r.model, r.mode, ...describeInputs(r), r.resolution, r.autoDuration ? `auto (up to ${r.maxDuration}s)` : `${r.duration}s`,
    r.aspectRatio, audio].join(' · ');
}
