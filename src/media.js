// Reads what cheapgen needs to know about a local input file without decoding it: the image
// type (from the file's first bytes, never its name), its size in bytes, and its width and height.
import fs from 'node:fs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** JPEG markers that start a frame header (SOF0-SOF15), which carries the size. */
const isFrameMarker = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
/** Markers with no length field: the fill byte, TEM, RST0-RST7 and SOI. */
const isBareMarker = (m) => m === 0x01 || (m >= 0xd0 && m <= 0xd8);

export const IMAGE_MIME = Object.freeze({ png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' });

/** Reads up to `length` bytes at `position`; shorter when the file ends first. */
function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, position);
  return n === length ? buf : buf.subarray(0, n);
}

function pngSize(fd) {
  const head = readAt(fd, 8, 16);
  if (head.length < 16 || head.toString('latin1', 4, 8) !== 'IHDR') return null;
  return { width: head.readUInt32BE(8), height: head.readUInt32BE(12) };
}

/** The Exif orientation (1-8) from an APP1 segment's bytes, or 1 when it has none. */
function exifOrientation(seg) {
  if (seg.length < 14 || seg.toString('latin1', 0, 6) !== 'Exif\0\0') return 1;
  const tiff = seg.subarray(6);
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const u16 = (o) => (order === 'II' ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (order === 'II' ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (u16(at) === 0x0112) {
      const value = u16(at + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** Walks the segments up to the frame header. Orientations 5-8 turn the picture on its side. */
function jpegSize(fd, fileBytes) {
  let pos = 2;
  let orientation = 1;
  while (pos + 4 <= fileBytes) {
    const head = readAt(fd, pos, 4);
    if (head.length < 4 || head[0] !== 0xff) return null;
    const marker = head[1];
    if (marker === 0xff) { pos += 1; continue; }
    if (isBareMarker(marker)) { pos += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = head.readUInt16BE(2);
    if (length < 2) return null;
    if (isFrameMarker(marker)) {
      const frame = readAt(fd, pos + 4, 5);
      if (frame.length < 5) return null;
      const height = frame.readUInt16BE(1);
      const width = frame.readUInt16BE(3);
      return orientation >= 5 ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(readAt(fd, pos + 4, Math.min(length - 2, 65_533)));
    pos += 2 + length;
  }
  return null;
}

function webpSize(fd) {
  const head = readAt(fd, 12, 18);
  if (head.length < 18) return null;
  const chunk = head.toString('latin1', 0, 4);
  const data = head.subarray(8);
  if (chunk === 'VP8 ') {
    if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
    return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (data[0] !== 0x2f) return null;
    const bits = data.readUInt32LE(1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { width: data.readUIntLE(4, 3) + 1, height: data.readUIntLE(7, 3) + 1 };
  }
  return null;
}

/**
 * @param {string} filePath
 * @returns {{ type: 'png'|'jpeg'|'webp', bytes: number, width: number, height: number } | null}
 *          null when the file isn't a PNG, JPEG or WebP image whose size can be read
 */
export function probeImage(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    const head = readAt(fd, 0, 12);
    let type = null;
    let size = null;
    if (head.length >= 8 && head.subarray(0, 8).equals(PNG_SIGNATURE)) {
      type = 'png';
      size = pngSize(fd);
    } else if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      type = 'jpeg';
      size = jpegSize(fd, bytes);
    } else if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') {
      type = 'webp';
      size = webpSize(fd);
    }
    if (!type || !size || !(size.width > 0) || !(size.height > 0)) return null;
    return { type, bytes, width: size.width, height: size.height };
  } finally {
    fs.closeSync(fd);
  }
}

export const AUDIO_MIME = Object.freeze({ wav: 'audio/wav', mp3: 'audio/mpeg' });

/** Length of a WAV file: the data chunk's bytes divided by the format chunk's byte rate. */
function wavSeconds(fd, fileBytes) {
  let pos = 12;
  let byteRate = null;
  while (pos + 8 <= fileBytes) {
    const head = readAt(fd, pos, 8);
    if (head.length < 8) return null;
    const id = head.toString('latin1', 0, 4);
    const size = head.readUInt32LE(4);
    if (id === 'fmt ') {
      const fmt = readAt(fd, pos + 8, 12);
      if (fmt.length < 12) return null;
      byteRate = fmt.readUInt32LE(8);
    } else if (id === 'data') {
      if (!(byteRate > 0)) return null;
      // A recorder that didn't go back to fill in the size leaves 0 or the maximum: use the rest of the file.
      const rest = fileBytes - (pos + 8);
      const dataBytes = size === 0 || size > rest ? rest : size;
      return dataBytes / byteRate;
    }
    pos += 8 + size + (size % 2);
  }
  return null;
}

const MP3_BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** The fields of an MPEG Layer III frame header, or null when the four bytes aren't one. */
function mp3Header(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || (buf[1] & 0xe0) !== 0xe0) return null;
  const version = (buf[1] >> 3) & 3; // 3: MPEG-1, 2: MPEG-2, 0: MPEG-2.5
  const layer = (buf[1] >> 1) & 3; // 1: Layer III
  const bitrateIndex = buf[2] >> 4;
  const rateIndex = (buf[2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const mono = (buf[3] >> 6) === 3;
  return {
    sampleRate: MP3_SAMPLE_RATES[version][rateIndex],
    kbps: (version === 3 ? MP3_BITRATES_V1 : MP3_BITRATES_V2)[bitrateIndex],
    samplesPerFrame: version === 3 ? 1152 : 576,
    sideInfoBytes: version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17),
    hasCrc: (buf[1] & 1) === 0,
  };
}

/**
 * An MP3's first frame and its length. The length comes from the frame count in the first
 * frame's Xing, Info or VBRI tag; a file without one has no stated length (`seconds: null`).
 * Null when the file doesn't start with an MPEG Layer III frame (after an ID3v2 tag, if any).
 */
function mp3Info(fd) {
  let start = 0;
  const tag = readAt(fd, 0, 10);
  if (tag.length === 10 && tag.toString('latin1', 0, 3) === 'ID3') {
    const size = ((tag[6] & 0x7f) << 21) | ((tag[7] & 0x7f) << 14) | ((tag[8] & 0x7f) << 7) | (tag[9] & 0x7f);
    start = 10 + size + (tag[5] & 0x10 ? 10 : 0);
  }
  const frame = readAt(fd, start, 200);
  const h = mp3Header(frame);
  if (!h) return null;
  let frames = null;
  const xingAt = 4 + (h.hasCrc ? 2 : 0) + h.sideInfoBytes;
  const xing = frame.toString('latin1', xingAt, xingAt + 4);
  if ((xing === 'Xing' || xing === 'Info') && frame.length >= xingAt + 12 && (frame.readUInt32BE(xingAt + 4) & 1)) {
    frames = frame.readUInt32BE(xingAt + 8);
  } else if (frame.toString('latin1', 36, 40) === 'VBRI' && frame.length >= 54) {
    frames = frame.readUInt32BE(50);
  }
  return { seconds: frames > 0 ? (frames * h.samplesPerFrame) / h.sampleRate : null };
}

/**
 * @param {string} filePath
 * @returns {{ type: 'wav'|'mp3', bytes: number, seconds: number|null } | null}  `seconds` is null
 *          when the file doesn't state its length; null overall when it is neither WAV nor MP3
 */
export function probeAudio(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    const head = readAt(fd, 0, 12);
    if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') {
      return { type: 'wav', bytes, seconds: wavSeconds(fd, bytes) };
    }
    const mp3 = mp3Info(fd);
    return mp3 ? { type: 'mp3', bytes, seconds: mp3.seconds } : null;
  } finally {
    fs.closeSync(fd);
  }
}

export const VIDEO_MIME = Object.freeze({ mp4: 'video/mp4', mov: 'video/quicktime' });

/** Boxes that hold other boxes on the way to a video track's size. */
const VIDEO_CONTAINERS = new Set(['moov', 'trak', 'mdia']);
/** No real header box is this large; a bigger one means the file isn't what it claims. */
const MAX_HEADER_BOX = 64 * 1024 * 1024;

/**
 * The boxes in `[start, end)` as `{ type, at, size, header }`. A box whose size runs past the end,
 * or is too small to be one, ends the list.
 */
function boxes(fd, start, end) {
  const out = [];
  let pos = start;
  while (pos + 8 <= end) {
    const head = readAt(fd, pos, 16);
    if (head.length < 8) break;
    let size = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) {
      if (head.length < 16) break;
      size = Number(head.readBigUInt64BE(8));
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < header || pos + size > end) break;
    out.push({ type, at: pos, size, header });
    pos += size;
  }
  return out;
}

/** The body of a box, when it is small enough to be a header. */
function boxBody(fd, box) {
  const length = box.size - box.header;
  if (length > MAX_HEADER_BOX) return null;
  return readAt(fd, box.at + box.header, length);
}

/** Seconds from an `mvhd` body (versions 0 and 1). */
function mvhdSeconds(body) {
  if (!body || body.length < 20) return null;
  const v1 = body[0] === 1;
  if (v1 && body.length < 32) return null;
  const timescale = v1 ? body.readUInt32BE(20) : body.readUInt32BE(12);
  const duration = v1 ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
  return timescale > 0 ? duration / timescale : null;
}

/** Width and height from a `tkhd` body: the last 8 bytes, 16.16 fixed point. */
function tkhdSize(body) {
  if (!body || body.length < 84) return null;
  const at = body.length - 8;
  return { width: Math.round(body.readUInt32BE(at) / 65536), height: Math.round(body.readUInt32BE(at + 4) / 65536) };
}

/** The handler type of an `hdlr` body ("vide", "soun", ...). */
const hdlrType = (body) => (body && body.length >= 12 ? body.toString('latin1', 8, 12) : null);

/** The size of the first track whose handler is "vide", or null. */
function videoTrackSize(fd, moov) {
  for (const trak of boxes(fd, moov.at + moov.header, moov.at + moov.size).filter((b) => b.type === 'trak')) {
    const inTrak = boxes(fd, trak.at + trak.header, trak.at + trak.size);
    const tkhd = inTrak.find((b) => b.type === 'tkhd');
    const mdia = inTrak.find((b) => b.type === 'mdia');
    if (!tkhd || !mdia) continue;
    const hdlr = boxes(fd, mdia.at + mdia.header, mdia.at + mdia.size).find((b) => b.type === 'hdlr');
    if (hdlrType(hdlr && boxBody(fd, hdlr)) !== 'vide') continue;
    return tkhdSize(boxBody(fd, tkhd));
  }
  return null;
}

/**
 * What a local MP4 or MOV file is: its type (from the `ftyp` box's major brand: "qt  " is MOV),
 * size in bytes, length in seconds (`mvhd`) and the video track's width and height (`tkhd`).
 * @param {string} filePath
 * @returns {{ type: 'mp4'|'mov', bytes: number, seconds: number, width: number, height: number } | null}
 *          null when the file isn't an MP4 or MOV with a video track that states its size and length
 */
export function probeVideo(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    const top = boxes(fd, 0, bytes);
    const ftyp = top[0]?.type === 'ftyp' ? top[0] : null;
    if (!ftyp) return null;
    const brand = readAt(fd, ftyp.at + ftyp.header, 4).toString('latin1');
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) return null;
    const mvhd = boxes(fd, moov.at + moov.header, moov.at + moov.size).find((b) => b.type === 'mvhd');
    const seconds = mvhdSeconds(mvhd && boxBody(fd, mvhd));
    const size = videoTrackSize(fd, moov);
    if (!(seconds > 0) || !size || !(size.width > 0) || !(size.height > 0)) return null;
    return { type: brand === 'qt  ' ? 'mov' : 'mp4', bytes, seconds, width: size.width, height: size.height };
  } finally {
    fs.closeSync(fd);
  }
}

/** The ratio in `ratios` ("16:9", ...) closest to width ÷ height, compared on a log scale. */
export function nearestRatio(width, height, ratios) {
  if (!(width > 0) || !(height > 0)) return null;
  const target = Math.log(width / height);
  let best = null;
  let bestGap = Infinity;
  for (const ratio of ratios) {
    const [w, h] = String(ratio).split(':').map(Number);
    if (!(w > 0) || !(h > 0)) continue;
    const gap = Math.abs(Math.log(w / h) - target);
    if (gap < bestGap - 1e-12) { best = ratio; bestGap = gap; }
  }
  return best;
}
