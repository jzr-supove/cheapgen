// Minimal audio files built in memory, so no binary fixtures are needed. They are structurally
// valid up to the fields a header reader needs (type, format, length), not playable sound.
// Every builder returns a Buffer.
import fs from 'node:fs';
import path from 'node:path';

// ---- WAV: RIFF container with a PCM "fmt " chunk and a "data" chunk ---------------------------

/**
 * @param {number} seconds
 * @param {{ channels?: number, sampleRate?: number, bitsPerSample?: number, extraChunkBytes?: number }} opts
 *   extraChunkBytes: size of a "LIST" chunk placed before the data chunk, as recorders often add.
 */
export function wavBytes(seconds, { channels = 1, sampleRate = 8000, bitsPerSample = 16, extraChunkBytes = 0 } = {}) {
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataBytes = Math.round(seconds * sampleRate) * blockAlign;

  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'ascii');
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8); // PCM
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(byteRate, 16);
  fmt.writeUInt16LE(blockAlign, 20);
  fmt.writeUInt16LE(bitsPerSample, 22);

  const extra = extraChunkBytes > 0 ? Buffer.alloc(8 + extraChunkBytes + (extraChunkBytes % 2)) : Buffer.alloc(0);
  if (extra.length) {
    extra.write('LIST', 0, 'ascii');
    extra.writeUInt32LE(extraChunkBytes, 4);
  }

  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(dataBytes, 4);

  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmt, extra, dataHead, Buffer.alloc(dataBytes)]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

// ---- MP3: MPEG-1 Layer III frames, 128 kbit/s, 44.1 kHz, stereo -------------------------------

const MP3_FRAME_BYTES = 417; // floor(144 * 128000 / 44100), no padding
const MP3_SAMPLES_PER_FRAME = 1152;
const MP3_SAMPLE_RATE = 44100;
const MP3_SIDE_INFO_BYTES = 32; // MPEG-1 stereo

const mp3Frame = () => {
  const frame = Buffer.alloc(MP3_FRAME_BYTES);
  frame.set([0xFF, 0xFB, 0x90, 0x00], 0);
  return frame;
};

/** The number of audio frames in an MP3 made by `mp3Bytes(seconds)`. */
export const mp3FrameCount = (seconds) => Math.round((seconds * MP3_SAMPLE_RATE) / MP3_SAMPLES_PER_FRAME);

/** The exact length, in seconds, of an MP3 made by `mp3Bytes(seconds)`. */
export const mp3Seconds = (seconds) => (mp3FrameCount(seconds) * MP3_SAMPLES_PER_FRAME) / MP3_SAMPLE_RATE;

/**
 * @param {number} seconds
 * @param {{ header?: 'Xing'|'Info'|null, id3Bytes?: number }} opts
 *   header: the tag in the first frame that carries the frame count ("Xing" for variable bit rate
 *   files, "Info" for constant ones); null leaves it out, so the length isn't stated anywhere.
 *   id3Bytes: size of an ID3v2 tag body placed before the first frame.
 */
export function mp3Bytes(seconds, { header = 'Xing', id3Bytes = 0 } = {}) {
  const frames = mp3FrameCount(seconds);
  const parts = [];
  if (id3Bytes > 0) {
    const tag = Buffer.alloc(10 + id3Bytes);
    tag.write('ID3', 0, 'ascii');
    tag[3] = 4; // version 2.4
    // The size is "syncsafe": four bytes of seven bits each.
    tag[6] = (id3Bytes >>> 21) & 0x7F;
    tag[7] = (id3Bytes >>> 14) & 0x7F;
    tag[8] = (id3Bytes >>> 7) & 0x7F;
    tag[9] = id3Bytes & 0x7F;
    parts.push(tag);
  }
  if (header) {
    const first = mp3Frame();
    const at = 4 + MP3_SIDE_INFO_BYTES;
    first.write(header, at, 'ascii');
    first.writeUInt32BE(0x00000003, at + 4); // flags: frame count and byte count follow
    first.writeUInt32BE(frames, at + 8);
    first.writeUInt32BE((frames + 1) * MP3_FRAME_BYTES, at + 12);
    parts.push(first);
  }
  for (let i = 0; i < frames; i += 1) parts.push(mp3Frame());
  return Buffer.concat(parts);
}

/** Writes `bytes` to <dir>/<name> and returns the absolute path. */
export function writeAudio(dir, name, bytes) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}
