// The reader of local video files, `probeVideo` in src/media.js: type, size, length and frame size
// of an MP4 or MOV, read from its boxes with no dependency. The files are built in
// test/helpers/video-files.js (ftyp, moov > mvhd, trak > tkhd, mdia > hdlr), not real video.
//
// Assumptions where the spec leaves a choice:
// - an MP4 with only an audio track, a file that is cut off before its moov box and a moov box
//   with no ftyp before it have no video to measure, so the result is null (the CLI then refuses
//   the file, as for any file that isn't a readable MP4 or MOV);
// - the frame size is the tkhd of the first track whose hdlr says "vide", even when an audio
//   track comes first and states a size of its own.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pngBytes } from './helpers/images.js';
import { wavBytes, mp3Bytes } from './helpers/audio.js';
import {
  videoBytes, mp4Bytes, movBytes, writeVideo, writeLargeVideo, videoTempDir, NOT_A_VIDEO,
} from './helpers/video-files.js';

const probe = async (file) => {
  const media = await import('../src/media.js');
  assert.equal(typeof media.probeVideo, 'function', 'src/media.js exports probeVideo');
  return media.probeVideo(file);
};
const near = (actual, expected, msg = 'seconds') => {
  assert.equal(typeof actual, 'number', `${msg} is a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= 0.001, `${msg}: ${actual} is not within 0.001 of ${expected}`);
};

describe('probeVideo: type, size, length and frame size', () => {
  test('an MP4: type mp4, its size in bytes, 5 seconds, 1280x720', async (t) => {
    const bytes = mp4Bytes({ seconds: 5, timescale: 1000, width: 1280, height: 720 });
    const file = path.join(videoTempDir(t), 'a.mp4');
    writeVideo(path.dirname(file), 'a.mp4', bytes);
    const info = await probe(file);
    assert.ok(info, 'an MP4 is recognised');
    assert.equal(info.type, 'mp4');
    assert.equal(info.bytes, bytes.length);
    assert.equal(info.bytes, fs.statSync(file).size);
    near(info.seconds, 5);
    assert.equal(info.width, 1280);
    assert.equal(info.height, 720);
  });

  test('a MOV (major brand "qt  "): type mov, 6 seconds from a 600 ticks per second clock, 1920x1080', async (t) => {
    const bytes = movBytes({ timescale: 600, duration: 3600, width: 1920, height: 1080 });
    const dir = videoTempDir(t);
    const info = await probe(path.join(dir, writeVideo(dir, 'a.mov', bytes)));
    assert.ok(info, 'a MOV is recognised');
    assert.equal(info.type, 'mov');
    assert.equal(info.bytes, bytes.length);
    near(info.seconds, 6);
    assert.equal(info.width, 1920);
    assert.equal(info.height, 1080);
  });

  // The length is the header's duration divided by its timescale, whatever the clock.
  const LENGTHS = [
    ['1000 ticks per second, 12345 ticks', 1000, 12345, 12.345],
    ['90000 ticks per second, 450000 ticks', 90000, 450000, 5],
    ['600 ticks per second, 4800 ticks', 600, 4800, 8],
    ['24 ticks per second, 36 ticks', 24, 36, 1.5],
    ['30000 ticks per second, 1001000 ticks', 30000, 1_001_000, 1_001_000 / 30000],
  ];
  for (const [name, timescale, duration, seconds] of LENGTHS) {
    test(`length: ${name} is ${seconds.toFixed(3)} seconds`, async (t) => {
      const dir = videoTempDir(t);
      const info = await probe(path.join(dir, writeVideo(dir, 'a.mp4', mp4Bytes({ timescale, duration }))));
      near(info?.seconds, seconds);
    });
  }

  // The frame size is stored in 16.16 fixed point; each case has two different sides, so a reader that
  // swaps them or forgets to shift fails.
  const SIZES = [[1280, 720], [720, 1280], [3840, 2160], [300, 301], [6000, 4000], [1080, 1080]];
  for (const [width, height] of SIZES) {
    test(`frame size ${width}x${height}`, async (t) => {
      const dir = videoTempDir(t);
      const info = await probe(path.join(dir, writeVideo(dir, 'a.mp4', mp4Bytes({ width, height }))));
      assert.equal(info?.width, width);
      assert.equal(info?.height, height);
    });
  }

  // Brands: only "qt  " makes a MOV; the file name never matters.
  for (const [brand, type] of [['isom', 'mp4'], ['mp42', 'mp4'], ['M4V ', 'mp4'], ['avc1', 'mp4'], ['qt  ', 'mov']]) {
    test(`major brand "${brand}" is ${type}`, async (t) => {
      const dir = videoTempDir(t);
      const info = await probe(path.join(dir, writeVideo(dir, 'clip.bin', videoBytes({ brand }))));
      assert.equal(info?.type, type);
    });
  }

  test('the type comes from the brand, not the name: a MOV named .mp4 and an MP4 named .mov', async (t) => {
    const dir = videoTempDir(t);
    assert.equal((await probe(path.join(dir, writeVideo(dir, 'really-a-mov.mp4', movBytes()))))?.type, 'mov');
    assert.equal((await probe(path.join(dir, writeVideo(dir, 'really-an-mp4.mov', mp4Bytes()))))?.type, 'mp4');
  });
});

describe('probeVideo: finds the video track by its handler, not by its position', () => {
  test('an audio track first, with a size of 0x0: the video track\'s size is returned', async (t) => {
    const dir = videoTempDir(t);
    const info = await probe(path.join(dir, writeVideo(dir, 'a.mp4', mp4Bytes({ width: 1280, height: 720, audioTrack: 'first' }))));
    assert.ok(info);
    assert.equal(info.width, 1280);
    assert.equal(info.height, 720);
  });

  test('an audio track first that states a size of its own (111x222): still the video track\'s', async (t) => {
    const dir = videoTempDir(t);
    const bytes = mp4Bytes({ width: 1920, height: 1080, audioTrack: 'first', audioWidth: 111, audioHeight: 222 });
    const info = await probe(path.join(dir, writeVideo(dir, 'a.mp4', bytes)));
    assert.equal(info?.width, 1920);
    assert.equal(info?.height, 1080);
  });

  test('an audio track after the video track', async (t) => {
    const dir = videoTempDir(t);
    const info = await probe(path.join(dir, writeVideo(dir, 'a.mov', movBytes({ width: 640, height: 360, audioTrack: 'last', audioWidth: 111, audioHeight: 222 }))));
    assert.equal(info?.width, 640);
    assert.equal(info?.height, 360);
  });

  test('the media data box before the moov box (a file that was not made for streaming)', async (t) => {
    const dir = videoTempDir(t);
    const bytes = mp4Bytes({ seconds: 7, width: 1280, height: 720, mdat: 'before' });
    const info = await probe(path.join(dir, writeVideo(dir, 'a.mp4', bytes)));
    assert.ok(info);
    near(info.seconds, 7);
    assert.equal(info.width, 1280);
    assert.equal(info.bytes, bytes.length);
  });
});

describe('probeVideo: a large file is measured from its header only', () => {
  test('a 201 MiB file made by growing a small one: its size in bytes, and the header still read', async (t) => {
    const dir = videoTempDir(t);
    const total = 201 * 1024 * 1024;
    writeLargeVideo(dir, 'big.mp4', total, { seconds: 9, width: 1280, height: 720 });
    const info = await probe(path.join(dir, 'big.mp4'));
    assert.ok(info, 'the header of a large file is still read');
    assert.equal(info.bytes, total);
    near(info.seconds, 9);
    assert.equal(info.width, 1280);
    assert.equal(info.height, 720);
  });
});

describe('probeVideo: what is not a video is null', () => {
  const CASES = [
    ['text', NOT_A_VIDEO],
    ['a PNG', pngBytes(1280, 720)],
    ['a WAV', wavBytes(3)],
    ['an MP3', mp3Bytes(3)],
    ['an empty file', Buffer.alloc(0)],
    ['a file of 4 bytes', Buffer.from([0, 0, 0, 8])],
    ['an MP4 with only an audio track', mp4Bytes({ video: false, audioTrack: 'first' })],
    ['an MP4 cut off before its moov box (ftyp only)', mp4Bytes({ mdat: 'none' }).subarray(0, 28)],
    ['a moov box with no ftyp box before it', videoBytes().subarray(videoBytes().readUInt32BE(0))],
  ];
  for (const [name, bytes] of CASES) {
    test(`${name}: null`, async (t) => {
      const dir = videoTempDir(t);
      assert.equal(await probe(path.join(dir, writeVideo(dir, 'a.mp4', bytes))), null);
    });
  }
});
