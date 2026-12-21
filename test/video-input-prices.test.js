// Price rules for requests with an input video (reference video, video edit, video extend):
// which price entry applies, and which seconds are billed. Unit tests on made-up entries; the
// real rates live in data/prices.json.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cost } from '../src/pricing/formulas.js';
import { matchEntry } from '../src/pricing/index.js';
import { approx } from './helpers/harness.js';

const FRAMES = { 'seedance-2.5': { '720p': { '16:9': [1280, 720] } } };
const base = { model: 'seedance-2.5', frameSeries: 'seedance-2.5', kind: 'video', resolution: '720p', aspectRatio: '16:9',
  audio: true, count: 1 };
const clip = (seconds) => ({ source: 'https://x.example/c.mp4', isLocal: false, seconds });
const withVideo = (out, clips) => ({ ...base, mode: 'reference-to-video', duration: out, refImages: [], refAudio: [],
  refVideos: clips.map(clip), videoInput: true, inputSeconds: clips.reduce((a, b) => a + b, 0) });

describe('which entry applies', () => {
  const entries = [
    { provider: 'p', model: 'seedance-2.5', mode: '*', when: { resolution: '720p' }, pricing: { type: 'perSecond', usd: 0.3 } },
    { provider: 'p', model: 'seedance-2.5', mode: '*', when: { resolution: '720p', videoInput: true },
      pricing: { type: 'perSecond', usd: 0.2, billedSeconds: 'inputPlusOutput' } },
    { provider: 'p', model: 'seedance-2.5', mode: 'video-edit', when: { resolution: '720p' },
      pricing: { type: 'perSecond', usd: 0.4, billedSeconds: 'input' } },
    { provider: 'q', model: 'seedance-2.5', mode: '*', when: { resolution: '720p' }, pricing: { type: 'perSecond', usd: 0.3 } },
  ];

  test('a request with no input video never takes a with-video entry', () => {
    assert.equal(matchEntry(entries, 'p', { ...base, mode: 'text-to-video', duration: 5 }).pricing.usd, 0.3);
  });

  test('a reference request with a video takes the with-video entry', () => {
    assert.equal(matchEntry(entries, 'p', withVideo(5, [3])).pricing.usd, 0.2);
  });

  test('a reference request with a video never falls back to a no-video entry', () => {
    assert.equal(matchEntry(entries, 'q', withVideo(5, [3])), null);
  });

  test('video-edit and video-extend take only an entry for that exact mode', () => {
    const edit = { ...base, mode: 'video-edit', duration: 8, sourceVideo: clip(8), videoInput: true, inputSeconds: 8 };
    assert.equal(matchEntry(entries, 'p', edit).pricing.usd, 0.4);
    assert.equal(matchEntry(entries, 'p', { ...edit, mode: 'video-extend', duration: 5 }), null);
    assert.equal(matchEntry(entries, 'q', edit), null);
  });
});

describe('billed seconds', () => {
  test('output only is the default: rate × output seconds, the input is free', () => {
    approx(cost({ type: 'perSecond', usd: 0.22 }, withVideo(5, [12]), FRAMES), 1.10);
  });

  test('inputPlusOutput: rate × (input + output)', () => {
    approx(cost({ type: 'perSecond', usd: 0.125, billedSeconds: 'inputPlusOutput' }, withVideo(5, [2]), FRAMES), 0.875);
  });

  test('minClipSeconds counts each short clip as that long', () => {
    const p = { type: 'perSecond', usd: 0.1, billedSeconds: 'inputPlusOutput', minClipSeconds: 2 };
    approx(cost(p, withVideo(5, [1, 1.5, 3]), FRAMES), 0.1 * (5 + 2 + 2 + 3));
  });

  test('minInputShareOfOutput: billed input is never under that share of the output', () => {
    const p = { type: 'perSecond', usd: 0.1, billedSeconds: 'inputPlusOutput', minClipSeconds: 2, minInputShareOfOutput: 0.667 };
    approx(cost(p, withVideo(12, [2]), FRAMES), 0.1 * (12 + 12 * 0.667));
    approx(cost(p, withVideo(3, [6]), FRAMES), 0.1 * (3 + 6));
  });

  test('input: rate × input seconds (an edit billed per source second)', () => {
    const edit = { ...base, mode: 'video-edit', duration: 8, sourceVideo: clip(7.5), videoInput: true, inputSeconds: 7.5 };
    approx(cost({ type: 'perSecond', usd: 0.396, billedSeconds: 'input' }, edit, FRAMES), 0.396 * 7.5);
  });

  test('perToken bills the tokens of input + output seconds at the output frame size', () => {
    const p = { type: 'perToken', usdPer1kTokens: 0.0128, fps: 24, billedSeconds: 'inputPlusOutput' };
    const tokens = (1280 * 720 * (5 + 4) * 24) / 1024;
    approx(cost(p, withVideo(5, [4]), FRAMES), (tokens / 1000) * 0.0128);
  });

  test('an unknown input length makes a price that needs it unknown (throws), but not an output-only price', () => {
    const unknown = { ...withVideo(5, [3]), refVideos: [{ source: 'https://x.example/c.mp4', isLocal: false }], inputSeconds: null };
    assert.throws(() => cost({ type: 'perSecond', usd: 0.2, billedSeconds: 'inputPlusOutput' }, unknown, FRAMES), /--input-seconds/);
    approx(cost({ type: 'perSecond', usd: 0.22 }, unknown, FRAMES), 1.10);
  });

  test('inputRoundsUp rounds the billed input up to whole seconds, after the other rules', () => {
    const p = { type: 'perSecond', usd: 0.135, billedSeconds: 'inputPlusOutput', minClipSeconds: 2, minInputShareOfOutput: 2 / 3,
      inputRoundsUp: true };
    approx(cost(p, withVideo(5, [2]), FRAMES), 0.135 * (5 + 4));
    approx(cost(p, withVideo(5, [5]), FRAMES), 0.135 * 10);
    approx(cost(p, withVideo(5, [2.4, 2.4]), FRAMES), 0.135 * (5 + 5));
  });

  test('minBilledInputSeconds and maxBilledInputSeconds clamp the billed input', () => {
    const edit = (s) => ({ ...base, mode: 'video-edit', duration: Math.ceil(s), sourceVideo: clip(s), videoInput: true, inputSeconds: s });
    const p = { type: 'perSecond', usd: 0.396, billedSeconds: 'input', minBilledInputSeconds: 4, maxBilledInputSeconds: 30,
      inputRoundsUp: true };
    approx(cost(p, edit(2.5), FRAMES), 0.396 * 4);
    approx(cost(p, edit(7.5), FRAMES), 0.396 * 8);
    approx(cost(p, edit(45), FRAMES), 0.396 * 30);
    const ext = { type: 'perSecond', usd: 0.198, billedSeconds: 'inputPlusOutput', minClipSeconds: 2, minInputShareOfOutput: 2 / 3,
      maxBilledInputSeconds: 30, inputRoundsUp: true };
    approx(cost(ext, { ...edit(40), mode: 'video-extend', duration: 5 }, FRAMES), 0.198 * (30 + 5));
  });

  test('a URL clip measured only by --input-seconds takes minClipSeconds like any clip', () => {
    const p = { type: 'perSecond', usd: 0.1, billedSeconds: 'inputPlusOutput', minClipSeconds: 2 };
    const r = { ...withVideo(5, [1]), refVideos: [{ source: 'https://x.example/a.mp4', isLocal: false }], inputSeconds: 1 };
    approx(cost(p, r, FRAMES), 0.1 * (5 + 2));
  });

  test('several URL clips measured only as a total share it evenly, and minClipSeconds applies to each', () => {
    const p = { type: 'perSecond', usd: 0.1, billedSeconds: 'inputPlusOutput', minClipSeconds: 3 };
    const url = (n) => ({ source: `https://x.example/${n}.mp4`, isLocal: false });
    // two URL clips, 5 s together: 2.5 s each, each billed as 3 s
    const r = { ...withVideo(5, [5]), refVideos: [url(1), url(2)], inputSeconds: 5 };
    approx(cost(p, r, FRAMES), 0.1 * (5 + 6));
    // beside a measured 4 s clip, the URLs share what is left: (9 - 4) / 2 = 2.5 s each
    const mixed = { ...withVideo(5, [5]), refVideos: [url(1), { ...url(2), isLocal: true, seconds: 4 }, url(3)], inputSeconds: 9 };
    approx(cost(p, mixed, FRAMES), 0.1 * (5 + 4 + 6));
  });
});
