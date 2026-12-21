// Price formulas. Pure arithmetic: no I/O.

/**
 * Pixel size [width, height] for a request, from frame-sizes.json.
 * @returns {[number, number] | null}
 */
export function frameSize(request, frameSizes) {
  const series = request.frameSeries ?? request.model;
  const key = request.resolution ?? request.size;
  return frameSizes?.[series]?.[key]?.[request.aspectRatio] ?? null;
}

/**
 * Cost in USD of one request under one pricing entry.
 * @param {object} pricing     the `pricing` object of a prices.json entry
 * @param {object} request     canonical request ({ model, frameSeries, resolution|size, aspectRatio, duration, count })
 * @param {object} frameSizes  parsed frame-sizes.json
 * @returns {number}
 */
export function cost(pricing, request, frameSizes) {
  const count = request.count ?? 1;
  return baseCost(pricing, request, frameSizes, count) + inputFee(pricing.inputFee, request) * count;
}

/**
 * What the input images of an edit add to one output: a fee per image (after any free ones),
 * or a fee per megapixel of input.
 */
function inputFee(fee, request) {
  const images = request.images;
  if (!fee || !images?.length) return 0;
  let usd = 0;
  if (fee.usdPerImage) usd += Math.max(0, images.length - (fee.free ?? 0)) * fee.usdPerImage;
  if (fee.usdPerMp) {
    const mp = fee.mpDefinition ?? 1e6;
    usd += images.reduce((sum, i) => sum + Math.ceil(needPixels(i) / mp - 1e-12), 0) * fee.usdPerMp;
  }
  return usd;
}

function needPixels(image) {
  if (!(image.width > 0) || !(image.height > 0)) throw new Error('the size of an input image given as a URL is unknown');
  return image.width * image.height;
}

function baseCost(pricing, request, frameSizes, count) {
  switch (pricing.type) {
    case 'perSecond':
      return pricing.usd * billedSeconds(pricing, request) * count;
    case 'perImage':
      return pricing.usd * count;
    case 'perToken': {
      const [w, h] = needSize(request, frameSizes);
      const tokens = (w * h * billedSeconds(pricing, request) * pricing.fps) / 1024;
      return (tokens / 1000) * pricing.usdPer1kTokens * count;
    }
    case 'perMegapixel': {
      const [w, h] = needSize(request, frameSizes);
      const mpUnit = pricing.mpDefinition ?? 1e6;
      const round = pricing.roundUp === false ? (x) => x : (x) => Math.ceil(x - 1e-12);
      const outputMp = round((w * h) / mpUnit);
      if (pricing.usdPerInputMp && request.images?.length) request.images.forEach(needPixels);
      const inputMp = request.inputPixels ? round(request.inputPixels / mpUnit) : 0;
      const perImage = (pricing.usdPerRun ?? 0) + outputMp * (pricing.usdPerOutputMp ?? 0)
        + inputMp * (pricing.usdPerInputMp ?? 0);
      return perImage * count;
    }
    case 'tiered': {
      const [w, h] = needSize(request, frameSizes);
      const tier = pricing.tiers.find((t) => w * h <= t.maxPixels);
      if (!tier) throw new Error(`no price tier covers ${w}x${h}`);
      return tier.usd * count;
    }
    default:
      throw new Error(`unknown pricing type: ${pricing.type}`);
  }
}

/**
 * The seconds a per-second or per-token price bills, by the entry's `billedSeconds`:
 * - "output" (the default): the output's length;
 * - "input": the input video's length (an edit billed per source second);
 * - "inputPlusOutput": both, with each input clip counted as at least `minClipSeconds`, and the
 *   billed input never under `minInputShareOfOutput` × the output.
 * The billed input is then clamped and rounded by `billedInput`.
 */
function billedSeconds(pricing, request) {
  const rule = pricing.billedSeconds ?? 'output';
  if (rule === 'output') return need(request.duration, 'duration');
  const clips = inputClips(request);
  const minClip = pricing.minClipSeconds ?? 0;
  if (rule === 'input') return billedInput(pricing, clips.reduce((sum, c) => sum + Math.max(c, minClip), 0));
  if (rule !== 'inputPlusOutput') throw new Error(`unknown billedSeconds: ${rule}`);
  const out = need(request.duration, 'duration');
  const input = Math.max(clips.reduce((sum, c) => sum + Math.max(c, minClip), 0), (pricing.minInputShareOfOutput ?? 0) * out);
  return billedInput(pricing, input) + out;
}

/** The input seconds billed: clamped to `minBilledInputSeconds`..`maxBilledInputSeconds`, then rounded up if `inputRoundsUp`. */
function billedInput(pricing, seconds) {
  let s = Math.max(seconds, pricing.minBilledInputSeconds ?? 0);
  if (pricing.maxBilledInputSeconds !== undefined) s = Math.min(s, pricing.maxBilledInputSeconds);
  return pricing.inputRoundsUp ? Math.ceil(s - 1e-9) : s;
}

/**
 * The lengths of the input video clips. Local files are measured; videos given as URLs share
 * evenly what --input-seconds leaves after the local ones.
 */
function inputClips(request) {
  if (typeof request.inputSeconds !== 'number') {
    throw new Error('the price depends on the input video\'s length, which is unknown: give --input-seconds');
  }
  const videos = request.sourceVideo ? [request.sourceVideo] : request.refVideos ?? [];
  if (!videos.length) return [request.inputSeconds];
  const local = videos.filter((v) => typeof v.seconds === 'number').map((v) => v.seconds);
  if (local.length === videos.length) return local;
  const urls = videos.length - local.length;
  const rest = Math.max(request.inputSeconds - local.reduce((a, b) => a + b, 0), 0);
  return [...local, ...Array(urls).fill(rest / urls)];
}

function need(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`price needs a numeric ${name}`);
  return value;
}

function needSize(request, frameSizes) {
  const size = frameSize(request, frameSizes);
  if (!size) {
    throw new Error(`no frame size for ${request.frameSeries ?? request.model} `
      + `${request.resolution ?? request.size} ${request.aspectRatio}`);
  }
  return size;
}
