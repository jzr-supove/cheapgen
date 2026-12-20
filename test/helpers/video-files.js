// Shared pieces for the tests of last frames, reference images, reference audio and input videos
// on the video models: addresses, the two commands that read a request, a check that a request is
// refused before anything is sent, and builders of minimal MP4 / MOV files (see the end).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROMPT } from './harness.js';

export { envFor, quote, unavailableIds, quoteBy } from './image-edit.js';

export const VIDEO_MODELS = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5'];
export const FAMILY_2_0 = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0'];

export const IMG = (name) => `https://media.cheapgen-test.example/in/${name}.png`;
export const AUD = (name) => `https://media.cheapgen-test.example/in/${name}.mp3`;
export const imgs = (n, flag = '--ref-image') => Array.from({ length: n }, (_, i) => [flag, IMG(`ref${i + 1}`)]).flat();
export const auds = (n) => Array.from({ length: n }, (_, i) => ['--ref-audio', AUD(`ref${i + 1}`)]).flat();

/** The two commands that read a request. Each takes a model and flags and returns argv. */
export const COMMANDS = {
  quote: (model, ...flags) => ['quote', model, '--json', ...flags],
  'run --dry-run': (model, ...flags) => ['run', model, '--prompt', PROMPT, '--json', '--dry-run', ...flags],
};

/**
 * Runs `argv` and checks it is a usage error (exit 2) that sent no request of any kind, with
 * every string in `parts` in the message. Returns the result.
 */
export async function refuse(e, argv, parts = []) {
  const before = e.calls.length;
  const r = await e.run(argv);
  assert.equal(r.code, 2, `expected exit 2: ${r.stdout}${r.stderr}`);
  assert.equal(e.calls.length, before, 'no request of any kind, not even a price lookup');
  const message = r.error?.message ?? `${r.stdout}${r.stderr}`;
  for (const part of parts) assert.ok(message.includes(part), `the message should contain "${part}": ${message}`);
  return r;
}

/** Runs `argv` and checks it succeeded. */
export async function accept(e, argv) {
  const r = await e.run(argv);
  assert.equal(r.code, 0, `expected exit 0: ${r.stdout}${r.stderr}`);
  return r;
}

// ---- minimal MP4 / MOV files ------------------------------------------------------------------
// ISO base media files built in memory, so no binary fixtures are needed. They carry what a header
// reader needs (ftyp, moov > mvhd, trak > tkhd, mdia > hdlr) and a stub mdat, not playable video.

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};

const IDENTITY_MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

/** A version 0 movie header: 100 bytes. */
function mvhd(timescale, duration) {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(timescale, 12);
  b.writeUInt32BE(duration, 16);
  b.writeUInt32BE(0x00010000, 20); // rate 1.0
  b.writeUInt16BE(0x0100, 24); // volume 1.0
  IDENTITY_MATRIX.forEach((v, i) => b.writeUInt32BE(v, 36 + i * 4));
  b.writeUInt32BE(3, 96); // next track id
  return box('mvhd', b);
}

/** A version 0 track header: 84 bytes, width and height last, in 16.16 fixed point. */
function tkhd(trackId, duration, width, height) {
  const b = Buffer.alloc(84);
  b.writeUInt32BE(0x00000003, 0); // version 0, flags: enabled, in movie
  b.writeUInt32BE(trackId, 12);
  b.writeUInt32BE(duration, 20);
  IDENTITY_MATRIX.forEach((v, i) => b.writeUInt32BE(v, 40 + i * 4));
  b.writeUInt32BE(width * 65536, 76);
  b.writeUInt32BE(height * 65536, 80);
  return box('tkhd', b);
}

/** A track: tkhd, then mdia with an mdhd and an hdlr naming the handler ("vide" or "soun"). */
function trak(trackId, handler, timescale, duration, width, height) {
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(timescale, 12);
  mdhd.writeUInt32BE(duration, 16);
  const hdlr = Buffer.concat([Buffer.alloc(8), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from('Handler\0', 'latin1')]);
  return box('trak', tkhd(trackId, duration, width, height), box('mdia', box('mdhd', mdhd), box('hdlr', hdlr)));
}

/**
 * The bytes of an MP4 (ftyp major brand "isom") or, with `brand: 'qt  '`, a MOV.
 * @param {object} [opts]
 * @param {number} [opts.seconds=5]       length; ignored when `duration` is given
 * @param {number} [opts.timescale=1000]  ticks per second in the movie header
 * @param {number} [opts.duration]        movie header duration in ticks (default seconds x timescale)
 * @param {number} [opts.width=1280]
 * @param {number} [opts.height=720]
 * @param {string} [opts.brand='isom']    ftyp major brand
 * @param {false|'first'|'last'} [opts.audioTrack=false]  also add a "soun" track before or after the video track
 * @param {number} [opts.audioWidth=0]    tkhd size of that audio track (real ones are 0x0)
 * @param {number} [opts.audioHeight=0]
 * @param {boolean} [opts.video=true]     false leaves the video track out (an audio-only file)
 * @param {'after'|'before'|'none'} [opts.mdat='after']  where the stub media data box sits relative to moov, or none
 */
export function videoBytes({ seconds = 5, timescale = 1000, duration, width = 1280, height = 720, brand = 'isom',
  audioTrack = false, audioWidth = 0, audioHeight = 0, video = true, mdat = 'after' } = {}) {
  const ticks = duration ?? Math.round(seconds * timescale);
  const ftyp = box('ftyp', Buffer.from(brand, 'latin1'), Buffer.alloc(4), Buffer.from(brand, 'latin1'), Buffer.from('isom', 'latin1'));
  const tracks = [];
  if (video) tracks.push(trak(1, 'vide', timescale, ticks, width, height));
  const sound = audioTrack ? trak(2, 'soun', timescale, ticks, audioWidth, audioHeight) : null;
  if (sound) tracks[audioTrack === 'first' ? 'unshift' : 'push'](sound);
  const moov = box('moov', mvhd(timescale, ticks), ...tracks);
  if (mdat === 'none') return Buffer.concat([ftyp, moov]);
  const media = box('mdat', Buffer.alloc(16, 0x5a));
  return Buffer.concat(mdat === 'before' ? [ftyp, media, moov] : [ftyp, moov, media]);
}

/** An MP4 (brand "isom") and a MOV (brand "qt  "). Same options as videoBytes. */
export const mp4Bytes = (opts) => videoBytes({ ...opts, brand: 'isom' });
export const movBytes = (opts) => videoBytes({ ...opts, brand: 'qt  ' });

/** Bytes that are not a video: text, with a name that may say otherwise. */
export const NOT_A_VIDEO = Buffer.from('just some words, not a video file at all');

/** Writes `bytes` to <dir>/<name> and returns the file name given (relative to `dir`). */
export function writeVideo(dir, name, bytes) {
  fs.writeFileSync(path.join(dir, name), bytes);
  return name;
}

/**
 * Writes a valid MP4 / MOV header followed by a media data box whose declared size covers the rest
 * of a file of `totalBytes`, then grows the file to that size without writing the data (a sparse
 * file where the system allows it). The header stays valid, so only the size is wrong.
 */
export function writeLargeVideo(dir, name, totalBytes, opts = {}) {
  const head = videoBytes({ ...opts, mdat: 'none' });
  const mdatHead = Buffer.alloc(8);
  mdatHead.writeUInt32BE(totalBytes - head.length, 0);
  mdatHead.write('mdat', 4, 'latin1');
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat([head, mdatHead]));
  fs.truncateSync(file, totalBytes);
  return name;
}

/** A temp dir removed when the test ends. */
export function videoTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-video-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
