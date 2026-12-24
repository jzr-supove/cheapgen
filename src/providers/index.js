// The provider registry and the catalog-based "does this provider offer the request" check.
import kie from './kie.js';
import replicate from './replicate.js';
import wavespeed from './wavespeed.js';
import fal from './fal.js';
import higgsfield from './higgsfield.js';
import openrouter from './openrouter.js';
import krea from './krea.js';
import { entryFor, variantFor } from '../catalog.js';

export const ADAPTERS = Object.freeze({ kie, replicate, wavespeed, fal, higgsfield, openrouter, krea });

/** Modes that take a video to change or continue. */
const VIDEO_SOURCE_MODES = new Set(['video-edit', 'video-extend']);

/**
 * Does `providerId` offer this request, according to data/models.json? A provider-level
 * `modes`, `resolutions`, `durations`, `sizes` or `aspectRatios` entry narrows the model's options, and
 * `autoDuration: false` means the provider can't let the model pick the length. An image edit
 * also has to fit the provider's edit block: its input count, file size and total-pixel limits,
 * and a way to follow the input image when no aspect ratio was given.
 * @returns {{ ok: true, entry: object } | { ok: false, reason: string }}
 */
export function supports(catalog, providerId, r) {
  const entry = entryFor(catalog, providerId, r);
  const no = (reason) => ({ ok: false, reason: `${providerId} ${reason}` });
  if (!entry) return no(`doesn't offer ${r.model}`);
  if (r.draft && !entry.draft) return no(`doesn't make drafts of ${r.model}`);
  // Only the provider that made a draft is asked to finish it, and it has checked the rest already.
  if (r.finish) return entry.draft ? { ok: true, entry } : no(`doesn't finish drafts of ${r.model}`);
  if (r.mode === 'image-edit') {
    const why = editProblem(r, entry.edit);
    if (why) return no(why);
  } else if ((entry.modes || VIDEO_SOURCE_MODES.has(r.mode)) && typeof entry.modes?.[r.mode] !== 'string') {
    // Editing and extending a video need an endpoint of their own on record; no provider gets them by default.
    return no(`doesn't offer ${r.model} as ${r.mode}`);
  }
  const local = localKindProblem(r, ADAPTERS[providerId]);
  if (local) return no(local);
  const followsImage = entry.followsImageAspect ?? ADAPTERS[providerId]?.followsImageAspect;
  if (r.mode === 'image-to-video' && followsImage === false && !r.aspectChosen) {
    // Without --aspect the other providers follow the image; this one would force the default 16:9.
    return no('can\'t follow the first image\'s shape (give --aspect to use it)');
  }
  if (entry.audioAlways && r.kind === 'video' && r.audio === false) {
    return no(`always adds audio to ${r.model} (it can't make a silent video)`);
  }
  if (r.mode === 'reference-to-video') {
    const why = referenceProblem(r, entry, ADAPTERS[providerId]);
    if (why) return no(why);
  }
  if (r.videoInput) {
    const why = videoProblem(r, entry, ADAPTERS[providerId]);
    if (why) return no(why);
  }
  if (r.seed !== undefined && !takesSeed(entry, r.mode)) return no(`doesn't take --seed for ${r.model}${seedModeNote(entry)}`);
  if (r.resolution && entry.resolutions && !entry.resolutions.includes(r.resolution)) {
    return no(`doesn't offer ${r.model} at ${r.resolution}`);
  }
  // A resolution the model doesn't list itself is sold only by the provider whose variant has it.
  const model = catalog.models[r.model];
  if (r.resolution && model.resolutions && !model.resolutions.includes(r.resolution)
    && variantFor(model, r.resolution)?.provider !== providerId) {
    return no(`doesn't offer ${r.model} at ${r.resolution}`);
  }
  if (r.size && entry.sizes && !entry.sizes.includes(r.size)) return no(`doesn't offer ${r.model} at size ${r.size}`);
  if (entry.aspectRatios && r.aspectRatio !== 'auto' && !entry.aspectRatios.includes(r.aspectRatio)) {
    return no(`doesn't offer ${r.model} at ${r.aspectRatio}`);
  }
  if (entry.autoDuration === false && r.autoDuration) return no(`doesn't offer ${r.model} with --duration auto`);
  if (entry.durations && !r.autoDuration && (r.duration < entry.durations.min || r.duration > entry.durations.max)) {
    return no(`offers ${r.model} only from ${entry.durations.min} to ${entry.durations.max} seconds`);
  }
  return { ok: true, entry };
}

/** Why a provider can't take these reference inputs, or null when it can. */
function referenceProblem(r, entry, adapter) {
  if (r.refAudio?.length && !r.refImages?.length && !r.refVideos?.length && !entry.references?.audioAlone) {
    return `doesn't say it takes reference audio alone for ${r.model} (add a reference image)`;
  }
  const types = adapter?.audioUploadTypes;
  const refused = types && r.refAudio?.find((a) => a.isLocal && !types.includes(a.type));
  if (refused) {
    return `can't take a local ${refused.type.toUpperCase()} file: its upload accepts ${types.map((t) => t.toUpperCase()).join(', ')} `
      + 'audio only (give the file as a URL instead)';
  }
  return null;
}

/**
 * Why a provider can't take the request's local files, or null when it can. An adapter's
 * `localInputs` lists the kinds of local file it can send ('image', 'video', 'audio'); without one,
 * every kind is allowed.
 */
export function localKindProblem(r, adapter) {
  const kinds = adapter?.localInputs;
  if (!kinds) return null;
  const localVideo = [r.sourceVideo, ...(r.refVideos ?? [])].some((v) => v?.isLocal);
  const localAudio = (r.refAudio ?? []).some((a) => a?.isLocal);
  const localImage = r.imageIsLocal || r.lastImage?.isLocal
    || [...(r.images ?? []), ...(r.refImages ?? [])].some((i) => i?.isLocal);
  const refused = [['video', localVideo], ['audio', localAudio], ['image', localImage]]
    .find(([kind, given]) => given && !kinds.includes(kind));
  return refused ? `can't take a local ${refused[0]} file: it has no upload (give the file as an https URL)` : null;
}

/** True when the provider entry documents a seed for this mode: `seed: true`, or a list of modes. */
const takesSeed = (entry, mode) => entry.seed === true || (Array.isArray(entry.seed) && entry.seed.includes(mode));
const seedModeNote = (entry) => (Array.isArray(entry.seed) ? ` except as ${entry.seed.join(', ')}` : '');

/** Why a provider can't take these input videos (upload type and size, file size, pixels, total size), or null when it can. */
function videoProblem(r, entry, adapter) {
  const videos = r.sourceVideo ? [r.sourceVideo] : r.refVideos ?? [];
  const local = videos.filter((v) => v.isLocal);
  const types = adapter?.videoUploadTypes;
  const refused = types && local.find((v) => !types.includes(v.type));
  if (refused) {
    return `can't take a local ${refused.type.toUpperCase()} video: its upload accepts ${types.map((t) => t.toUpperCase()).join(', ')} `
      + 'only (give the file as a URL instead)';
  }
  const max = adapter?.maxUploadBytes;
  if (max && local.some((v) => v.bytes > max)) return `uploads files up to ${max / 1e6} MB (give the video as a URL instead)`;
  const { maxVideoMB, videoPixels, maxVideoTotalMB: totalMB } = entry.references ?? {};
  if (maxVideoMB && local.some((v) => v.bytes > maxVideoMB * 1e6)) {
    return `takes input videos up to ${maxVideoMB} MB each for ${r.model}`;
  }
  const badSize = videoPixels && local.find((v) => v.width * v.height < videoPixels.min || v.width * v.height > videoPixels.max);
  if (badSize) {
    return `takes input videos of about 480p to 720p for ${r.model} (this one is ${badSize.width}×${badSize.height})`;
  }
  if (totalMB && r.refVideos && local.reduce((sum, v) => sum + v.bytes, 0) > totalMB * 1e6) {
    return `takes reference videos up to ${totalMB} MB in total for ${r.model}`;
  }
  return null;
}

/** Why a provider can't take this image edit, or null when it can. */
function editProblem(r, edit) {
  if (!edit) return `doesn't offer ${r.model} with input images`;
  const images = r.images ?? [];
  if (images.length > edit.maxImages) return `takes at most ${edit.maxImages} input images for ${r.model}`;
  if (edit.maxFileMB && images.some((i) => i.bytes > edit.maxFileMB * 1e6)) {
    return `takes input images up to ${edit.maxFileMB} MB each for ${r.model}`;
  }
  if (edit.maxTotalMP && typeof r.inputPixels === 'number' && r.inputPixels > edit.maxTotalMP * 1e6) {
    return `takes at most ${edit.maxTotalMP} megapixels of input images in total for ${r.model}`;
  }
  if (r.aspectRatio === 'auto' && !edit.follow && !r.effectiveAspect) {
    return `needs --aspect for ${r.model}: it can't follow an input image given as a URL`;
  }
  return null;
}
