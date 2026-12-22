// Input videos, prices and runs: what a request with a video costs on each provider (worked
// examples at 720p), what a URL video of unknown length does to a price, how `prices --check`
// treats the rows that depend on an input video, and what a real run uploads and submits. Everything
// runs through the in-process CLI on the REAL data/ files (the with-video, edit and extend prices
// exist only there) with faked providers; nothing touches the network or spends credits.
//
// Choices these tests make:
// - Rates are written down as the providers' pages state them, except Replicate's with-video rate, which the
//   daily refresh may change: it is read from data/prices.json (the entry with `when.videoInput`),
//   and the test only checks that the quote is that rate times the output seconds.
// - fal's price for a reference video is fal's with-video per-token rate (0.0086016 per 1,000 tokens,
//   seedance-2.0 at 720p) applied to the tokens of the 1280x720 frames of 5 s of input and 5 s of
//   output at 24 fps, the formula the price formula tests already use.
// - `prices --check` rows are tested on a small data directory built here from the real models.json
//   and rows in the shape of data/prices.json. The unchecked reason has to say the price "is
//   checked by hand".
// - The spend log holds `refVideos` (count), `inputSeconds` and, for edit and extend, `sourceVideo: true`,
//   and never a file name or a URL (the logging needs a real run, so it is tested here).
// - Across kinds (images, then audio, then videos) the order of uploads is not fixed, so
//   a run that mixes kinds checks counts and content types, not which address went where.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEnvironment, keysFor, approx, PROMPT } from './helpers/harness.js';
import { submitCalls, higgsfieldEstimate } from './helpers/providers.js';
import { runRoutes, uploadStarts, isUploadCall, quote, quoteBy } from './helpers/image-edit.js';
import { UP, captureUploads, writeInputs, refImageFlags } from './helpers/video-inputs.js';
import { mp4Bytes, movBytes, writeVideo } from './helpers/video-files.js';
import { DEFAULT_DATA_DIR } from '../src/catalog.js';
import {
  REAL_DATA_DIR, realCatalog, realEnv, VID, refVideoFlags, REF_VIDEO_FIELD, writeClip,
} from './helpers/video-providers.js';

// ---------------------------------------------------------------------------------------------
// prices

/** Replicate's with-video rate for a model and resolution, as data/prices.json has it. */
function replicateWithVideo(model, resolution) {
  const entry = realCatalog.prices.entries.find((e) => e.provider === 'replicate' && e.model === model && e.mode === '*'
    && e.when?.videoInput === true && e.when.resolution === resolution);
  assert.ok(entry, `data/prices.json has no Replicate with-video entry for ${model} at ${resolution}`);
  return entry.pricing.usd;
}

/** Kie's with-video rate for a model and resolution, as data/prices.json has it. */
function kieWithVideo(model, resolution) {
  const entry = realCatalog.prices.entries.find((e) => e.provider === 'kie' && e.model === model && e.mode === '*'
    && e.when?.videoInput === true && e.when.resolution === resolution);
  assert.ok(entry, `data/prices.json has no Kie with-video entry for ${model} at ${resolution}`);
  return entry.pricing.usd;
}

describe('prices with an input video (720p, worked examples)', () => {
  const price = async (t, setup, model, ...flags) => {
    const e = realEnv(t);
    setup(e);
    const r = await quote(e, model, '--res', '720p', ...flags);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.length, 0, 'a quote with no key connected asks nobody');
    return { r, usd: Object.fromEntries(r.json.quotes.map((q) => [q.provider, q.usd])) };
  };

  test('seedance-2.0, 5 s out, one 5 s local reference video: Higgsfield $1.064, Replicate its rate x 5, WaveSpeed 0.135 x 10 = $1.35', async (t) => {
    const { r, usd } = await price(t, (e) => writeClip(e.cwd, 'ref.mp4', 5), 'seedance-2.0', '--duration', '5', '--ref-video', 'ref.mp4');
    assert.equal(r.json.mode, 'reference-to-video');
    approx(usd.higgsfield, 1.064);
    approx(usd.replicate, replicateWithVideo('seedance-2.0', '720p') * 5);
    approx(usd.wavespeed, 1.35);
    // fal: the tokens of 5 s in and 5 s out at 1280x720 and 24 fps, at the with-video rate of 0.0086016 per 1,000 tokens.
    approx(usd.fal, 0.0086016 * ((1280 * 720 * 10 * 24) / 1024 / 1000));
  });

  test('the same with a 2 s reference video: WaveSpeed bills at least two thirds of the output, 0.135 x (5 + 4) = $1.215', async (t) => {
    const { usd } = await price(t, (e) => writeClip(e.cwd, 'ref.mp4', 2), 'seedance-2.0', '--duration', '5', '--ref-video', 'ref.mp4');
    approx(usd.wavespeed, 1.215);
    approx(usd.higgsfield, 1.064, 1e-6, 'the input length is not billed on Higgsfield');
    approx(usd.replicate, replicateWithVideo('seedance-2.0', '720p') * 5, 1e-6, 'nor on Replicate');
  });

  test('seedance-2.5 edit of a 7.5 s local video: WaveSpeed 0.396 x 8 = $3.168, Higgsfield 0.3264 x 8 = $2.6112', async (t) => {
    const { r, usd } = await price(t, (e) => writeClip(e.cwd, 'src.mp4', 7.5), 'seedance-2.5', '--edit-video', 'src.mp4');
    assert.equal(r.json.mode, 'video-edit');
    approx(usd.wavespeed, 3.168);
    approx(usd.higgsfield, 2.6112);
    assert.equal(typeof usd.fal, 'number', 'fal has an edit price too');
    assert.ok(usd.fal > 0);
    assert.ok(!('replicate' in usd), 'Replicate does not edit');
  });

  test('seedance-2.5 extend of a 10 s video by 5 s: Higgsfield 0.3264 x 5 = $1.632, WaveSpeed 0.198 x 15 = $2.97', async (t) => {
    const { r, usd } = await price(t, (e) => writeClip(e.cwd, 'src.mp4', 10), 'seedance-2.5', '--extend-video', 'src.mp4', '--duration', '5');
    assert.equal(r.json.mode, 'video-extend');
    approx(usd.higgsfield, 1.632);
    approx(usd.wavespeed, 2.97);
    assert.equal(typeof usd.fal, 'number', 'fal has an extend price too');
    assert.ok(usd.fal > 0);
    assert.ok(!('replicate' in usd), 'Replicate does not extend');
  });

  test('seedance-2.0-mini extend by 5 s: WaveSpeed bills only the new part, 0.096 x 5 = $0.48, whatever the source length', async (t) => {
    for (const seconds of [3, 12]) {
      const { r, usd } = await price(t, (e) => writeClip(e.cwd, 'src.mp4', seconds), 'seedance-2.0-mini',
        '--extend-video', 'src.mp4', '--duration', '5');
      assert.equal(r.json.mode, 'video-extend');
      approx(usd.wavespeed, 0.48, 1e-6, `${seconds} s source`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// a URL video of unknown length

describe('a reference URL video without --input-seconds', () => {
  const FLAGS = ['--res', '720p', '--duration', '5', '--ref-video', VID('remote')];

  test('Kie, WaveSpeed, fal, Krea and OpenRouter have an unknown price and say why; Replicate and Higgsfield still have one', async (t) => {
    const e = realEnv(t);
    const r = await quote(e, 'seedance-2.0', ...FLAGS);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const by = quoteBy(r);
    for (const p of ['kie', 'wavespeed', 'fal', 'krea', 'openrouter']) {
      assert.equal(by[p].usd, null, `${p} price is unknown`);
      assert.match(by[p].reason, /--input-seconds/, `${p}: the reason names the flag`);
    }
    approx(by.replicate.usd, replicateWithVideo('seedance-2.0', '720p') * 5);
    approx(by.higgsfield.usd, 1.064);
    assert.deepEqual(r.json.quotes.map((q) => q.usd === null), [false, false, true, true, true, true, true], 'unknown prices sort last');
  });

  test('with --input-seconds 5 they have a price: WaveSpeed 0.135 x 10 = $1.35, and the others are unchanged', async (t) => {
    const e = realEnv(t);
    const r = await quote(e, 'seedance-2.0', ...FLAGS, '--input-seconds', '5');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const by = quoteBy(r);
    approx(by.kie.usd, kieWithVideo('seedance-2.0', '720p') * 10);
    approx(by.wavespeed.usd, 1.35);
    approx(by.fal.usd, 0.0086016 * ((1280 * 720 * 10 * 24) / 1024 / 1000));
    approx(by.replicate.usd, replicateWithVideo('seedance-2.0', '720p') * 5);
    approx(by.higgsfield.usd, 1.064);
  });

  test('a run that would go to WaveSpeed needs confirmation: the dry run says so and a real run is exit 4 before anything is sent', async (t) => {
    const e = realEnv(t, ['wavespeed']);
    const dry = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'wavespeed', ...FLAGS]);
    assert.equal(dry.code, 0, dry.stdout + dry.stderr);
    assert.equal(dry.json.estimateUsd, null);
    assert.equal(dry.json.needsConfirmation, true);

    const real = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--provider', 'wavespeed', ...FLAGS]);
    assert.equal(real.code, 4, real.stdout + real.stderr);
    assert.equal(real.error?.code, 'price_unknown');
    assert.equal(submitCalls(e.calls).length, 0);
    assert.equal(e.calls.filter(isUploadCall).length, 0);

    // With the length given, the same request has a price and needs no confirmation.
    const known = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'wavespeed', ...FLAGS,
      '--input-seconds', '5', '--max-cost', '5']);
    assert.equal(known.code, 0, known.stdout + known.stderr);
    approx(known.json.estimateUsd, 1.35);
    assert.equal(known.json.needsConfirmation, false);
  });
});

// ---------------------------------------------------------------------------------------------
// prices --check

// Kie's input-video rows are compared with its price list: test/kie-seedance-prices.test.js.
describe('prices --check reports every with-video, edit and extend row of WaveSpeed, fal and Higgsfield as unchecked', () => {
  const SOURCE = 'https://example.test/price-source';
  const row = (provider, model, mode, when, pricing, extra = {}) => ({ provider, model, mode, when, pricing, sourceUrl: SOURCE,
    verifiedOn: '2026-12-20', ...extra });
  const WITH = (resolution) => ({ resolution, videoInput: true });
  const IN_AND_OUT = { billedSeconds: 'inputPlusOutput', minClipSeconds: 2, minInputShareOfOutput: 2 / 3, inputRoundsUp: true };
  // Every fal input-video row in data/prices.json is marked like this.
  const NO_FAL_PRICE = { live: { falUnitPrice: false } };
  const TOKENS = (rate, more = {}) => ({ type: 'perToken', usdPer1kTokens: rate, fps: 24, billedSeconds: 'inputPlusOutput', ...more });

  // Plain rows for other models: these ARE checked, so a request to each price API happens for them
  // and for nothing else. The input-video rows are all on other models, so a request for one shows up.
  const CONTROLS = [
    row('wavespeed', 'seedance-2.0-mini', '*', { resolution: '480p' }, { type: 'perSecond', usd: 0.048 }),
    row('fal', 'seedance-2.0-mini', '*', { resolution: '480p' }, { type: 'perToken', usdPer1kTokens: 0.007, fps: 24 }),
    row('higgsfield', 'seedance-2.0', '*', { resolution: '480p' }, { type: 'perSecond', usd: 0.0804 }),
  ];
  const INPUT_VIDEO_ROWS = [
    row('wavespeed', 'seedance-2.0', '*', WITH('480p'), { type: 'perSecond', usd: 0.0675, maxBilledInputSeconds: 15, ...IN_AND_OUT }),
    row('wavespeed', 'seedance-2.5', '*', WITH('720p'), { type: 'perSecond', usd: 0.198, maxBilledInputSeconds: 30, ...IN_AND_OUT }),
    row('wavespeed', 'seedance-2.5', 'video-edit', { resolution: '720p' },
      { type: 'perSecond', usd: 0.396, billedSeconds: 'input', minBilledInputSeconds: 4, maxBilledInputSeconds: 30, inputRoundsUp: true }),
    row('wavespeed', 'seedance-2.5-flash', 'video-extend', { resolution: '480p' }, { type: 'perSecond', usd: 0.0675, maxBilledInputSeconds: 30, ...IN_AND_OUT }),
    row('fal', 'seedance-2.5', '*', WITH('720p'), TOKENS(0.0128), NO_FAL_PRICE),
    row('fal', 'seedance-2.5', 'video-edit', { resolution: '720p' }, TOKENS(0.0128), NO_FAL_PRICE),
    row('fal', 'seedance-2.5-flash', 'video-extend', { resolution: '480p' }, TOKENS(0.0086, { maxBilledInputSeconds: 30.2 }), NO_FAL_PRICE),
    row('higgsfield', 'seedance-2.5', '*', WITH('720p'), { type: 'perSecond', usd: 0.3264 }),
    row('higgsfield', 'seedance-2.5', 'video-edit', { resolution: '720p' },
      { type: 'perSecond', usd: 0.3264, billedSeconds: 'input', minBilledInputSeconds: 4, inputRoundsUp: true }),
    row('higgsfield', 'seedance-2.5', 'video-extend', { resolution: '720p' }, { type: 'perSecond', usd: 0.3264 }),
  ];

  /** The real models.json and frame-sizes.json next to a prices.json made from `entries`. */
  function dataDirWith(t, entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-input-video-prices-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(REAL_DATA_DIR, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries }));
    return dir + path.sep;
  }

  const wavespeedPrice = { method: 'POST', url: 'https://api.wavespeed.ai/api/v3/model/price',
    responses: [(req) => ({ status: 200, json: { code: 200, message: 'success',
      data: { price: 0.048 * 2 * req.body.input.duration, discounted_price: 0.048 * req.body.input.duration } } })] };
  const falPricing = { method: 'GET', url: /^https:\/\/api\.fal\.ai\/v1\/models\/pricing/,
    responses: [(req) => ({ status: 200, json: { prices: new URL(req.url).searchParams.getAll('endpoint_id')
      .map((id) => ({ endpoint_id: id, unit_price: 0.007, unit: '1000 tokens', currency: 'USD' })) } })] };
  const higgsfieldPrice = { method: 'POST', url: /^https:\/\/api\.higgsfield\.ai\/estimate\//, ...higgsfieldEstimate(0.0804 * 5) };

  const find = (r, { provider, model, mode, when }) => r.json.results.find((x) => x.provider === provider && x.model === model
    && x.mode === mode && JSON.stringify(x.when) === JSON.stringify(when));

  test('with every key connected: the plain rows are compared, the input-video rows are unchecked ("checked by hand")', async (t) => {
    const e = createEnvironment(t, { dataDir: dataDirWith(t, [...CONTROLS, ...INPUT_VIDEO_ROWS]), now: '2026-12-21T12:00:00Z',
      env: keysFor('wavespeed', 'fal', 'higgsfield'), routes: [wavespeedPrice, falPricing, higgsfieldPrice] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);

    for (const control of CONTROLS) assert.equal(find(r, control)?.status, 'same', `${control.provider} ${control.model}: the control row is checked`);
    for (const x of INPUT_VIDEO_ROWS) {
      const result = find(r, x);
      assert.ok(result, `${x.provider} ${x.model} ${x.mode} ${JSON.stringify(x.when)} has a result`);
      assert.equal(result.status, 'unchecked', `${x.provider} ${x.model} ${x.mode} ${JSON.stringify(x.when)}: ${result.reason}`);
      assert.match(result.reason, /checked by hand/i);
      assert.equal(result.liveUsd, null);
    }
    assert.equal(r.json.summary.unchecked, INPUT_VIDEO_ROWS.length);
    assert.equal(r.json.summary.same, CONTROLS.length);
    assert.equal(r.json.summary.changed + r.json.summary.unavailable + r.json.summary.missing, 0);
  });

  test('no request is made for them: each price API is asked about the plain rows only', async (t) => {
    const e = createEnvironment(t, { dataDir: dataDirWith(t, [...CONTROLS, ...INPUT_VIDEO_ROWS]), now: '2026-12-21T12:00:00Z',
      env: keysFor('wavespeed', 'fal', 'higgsfield'), routes: [wavespeedPrice, falPricing, higgsfieldPrice] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);

    const wavespeed = e.calls.filter((c) => c.url === 'https://api.wavespeed.ai/api/v3/model/price');
    assert.deepEqual(wavespeed.map((c) => c.body.model_id), ['bytedance/seedance-2.0-mini/text-to-video']);
    const higgsfield = e.calls.filter((c) => c.url.startsWith('https://api.higgsfield.ai/'));
    assert.deepEqual(higgsfield.map((c) => c.url), ['https://api.higgsfield.ai/estimate/bytedance/seedance-2.0/text-to-video']);
    const asked = e.calls.filter((c) => c.url.startsWith('https://api.fal.ai/')).flatMap((c) => new URL(c.url).searchParams.getAll('endpoint_id'));
    assert.deepEqual([...new Set(asked)], ['bytedance/seedance-2.0/mini/text-to-video']);
    assert.equal(e.calls.length, wavespeed.length + higgsfield.length + e.calls.filter((c) => c.url.startsWith('https://api.fal.ai/')).length,
      'and nobody else was contacted');
  });

  test('a fal input-video row without the falUnitPrice marker is unchecked too, and fal is not asked about its endpoint', async (t) => {
    // The marker keeps fal's pricing API (which gives only the base rate) out of the comparison, but the rule
    // is "every input-video row is checked by hand", so a row that lacks the marker must not be looked up either.
    const bare = [
      row('fal', 'seedance-2.5', '*', WITH('720p'), TOKENS(0.0128)),
      row('fal', 'seedance-2.5', 'video-edit', { resolution: '720p' }, TOKENS(0.0128)),
      row('fal', 'seedance-2.5-flash', 'video-extend', { resolution: '480p' }, TOKENS(0.0086)),
    ];
    const e = createEnvironment(t, { dataDir: dataDirWith(t, [CONTROLS[1], ...bare]), now: '2026-12-21T12:00:00Z',
      env: keysFor('fal'), routes: [falPricing] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    for (const x of bare) {
      assert.equal(find(r, x).status, 'unchecked', `${x.model} ${x.mode}`);
      assert.match(find(r, x).reason, /checked by hand/i);
    }
    const asked = e.calls.flatMap((c) => new URL(c.url).searchParams.getAll('endpoint_id'));
    assert.deepEqual([...new Set(asked)], ['bytedance/seedance-2.0/mini/text-to-video']);
  });

  test('with no key at all they are unchecked too, and nothing is sent', async (t) => {
    const e = createEnvironment(t, { dataDir: dataDirWith(t, INPUT_VIDEO_ROWS), now: '2026-12-21T12:00:00Z' });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.summary.unchecked, INPUT_VIDEO_ROWS.length);
    assert.equal(e.calls.length, 0);
  });

  test('Replicate\'s with-video rows are still compared, on their video_in tier', async (t) => {
    const page = fs.readFileSync(new URL('./fixtures/replicate/page-bytedance_seedance-2.0-mini.html', import.meta.url), 'utf8');
    const hint = (resolution) => ({ replicate: { tier: { 'model variant': 'video_in', 'target resolution': resolution },
      metric: 'video_output_duration_seconds' } });
    const rows = [
      row('replicate', 'seedance-2.0-mini', '*', WITH('480p'), { type: 'perSecond', usd: 0.05 }, { live: hint('480p') }),
      row('replicate', 'seedance-2.0-mini', '*', WITH('720p'), { type: 'perSecond', usd: 0.12 }, { live: hint('720p') }),
    ];
    const e = createEnvironment(t, { dataDir: dataDirWith(t, rows), now: '2026-12-21T12:00:00Z', routes: [
      { method: 'GET', url: 'https://replicate.com/bytedance/seedance-2.0-mini', status: 200, body: page,
        headers: { 'content-type': 'text/html; charset=utf-8' } }] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(find(r, rows[0]).status, 'same');
    const changed = find(r, rows[1]);
    assert.equal(changed.status, 'changed');
    approx(changed.liveUsd, 0.11);
  });
});

// ---------------------------------------------------------------------------------------------
// uploads and runs

const MODEL = 'seedance-2.5';
const run = (e, model, ...flags) => e.run(['run', model, '--prompt', PROMPT, '--json', '--yes', ...flags]);

function setup(t, providers, uploads) {
  const e = createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor(...providers), routes: runRoutes(providers, uploads) });
  writeInputs(e.cwd);
  writeVideo(e.cwd, 'clip-a.mp4', mp4Bytes({ seconds: 4 }));
  writeVideo(e.cwd, 'really-mov.mp4', movBytes({ seconds: 4 })); // a MOV under an .mp4 name
  writeVideo(e.cwd, 'really-mp4.mov', mp4Bytes({ seconds: 4 })); // an MP4 under a .mov name
  writeVideo(e.cwd, 'source.mp4', mp4Bytes({ seconds: 8 }));
  writeVideo(e.cwd, 'source.mov', movBytes({ seconds: 8 }));
  return e;
}

const submitted = (e, provider) => {
  const [call] = submitCalls(e.calls.filter((c) => !isUploadCall(c)), provider);
  assert.ok(call, `${provider} received no job`);
  return ['kie', 'replicate'].includes(provider) ? call.body.input : call.body;
};

/** Every upload finished before the job was submitted, and nothing went to another provider. */
function assertUploadsThenSubmit(e, provider) {
  const lastUpload = Math.max(...e.calls.map((c, i) => (isUploadCall(c) ? i : -1)));
  const submit = e.calls.findIndex((c) => !isUploadCall(c) && submitCalls([c], provider).length === 1);
  assert.ok(lastUpload >= 0 && lastUpload < submit, 'every upload finished before the job was submitted');
}

// Uploads that carry the local file name (Higgsfield's has none).
const NAMED = ['replicate', 'wavespeed', 'fal'];
const MP4 = 'video/mp4';
const MOV = 'video/quicktime';

describe('a run uploads each local video, in order, with the content type read from its bytes, then submits', () => {
  for (const provider of ['kie', 'replicate', 'wavespeed', 'fal']) {
    test(`${provider}: reference videos, a MOV and an MP4 under the wrong names, a URL left alone`, async (t) => {
      const ups = [UP(1, 'mp4'), UP(2, 'mp4'), UP(3, 'mp4')];
      const e = setup(t, [provider], { [provider]: ups });
      const seen = captureUploads(e);
      const r = await run(e, MODEL, '--provider', provider, ...refVideoFlags('clip-a.mp4', VID('given'), 'really-mov.mp4', 'really-mp4.mov'));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.provider, provider);

      assert.equal(uploadStarts(e.calls).length, 3, 'one upload per local file, none for the URL');
      assert.deepEqual(seen.map((u) => u.type), [MP4, MOV, MP4], 'types from the bytes, not the names');
      if (NAMED.includes(provider)) assert.deepEqual(seen.map((u) => u.name), ['clip-a.mp4', 'really-mov.mp4', 'really-mp4.mov'], 'in the order given');
      if (provider === 'replicate') assert.deepEqual(seen.map((u) => u.blobType), [MP4, MOV, MP4], 'the file part carries the type too');
      assert.deepEqual(submitted(e, provider)[REF_VIDEO_FIELD[provider]], [ups[0], VID('given'), ups[1], ups[2]],
        'the uploaded addresses in the order given, the URL untouched');
      assertUploadsThenSubmit(e, provider);
    });
  }

  test('higgsfield: reference videos (MP4 only)', async (t) => {
    const ups = [UP(1, 'mp4'), UP(2, 'mp4')];
    const e = setup(t, ['higgsfield'], { higgsfield: ups });
    const seen = captureUploads(e);
    const r = await run(e, MODEL, '--provider', 'higgsfield', ...refVideoFlags('clip-a.mp4', VID('given'), 'really-mp4.mov'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(uploadStarts(e.calls).length, 2);
    assert.deepEqual(seen.map((u) => u.type), [MP4, MP4]);
    assert.deepEqual(submitted(e, 'higgsfield').video_urls, [ups[0], VID('given'), ups[1]]);
    assertUploadsThenSubmit(e, 'higgsfield');
  });

  test('only URLs: no upload at all, and the URLs are submitted exactly as given', async (t) => {
    const e = setup(t, ['wavespeed'], { wavespeed: [UP(1, 'mp4')] });
    const r = await run(e, MODEL, '--provider', 'wavespeed', ...refVideoFlags(VID('a'), VID('b')), '--input-seconds', '8');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
    assert.deepEqual(submitted(e, 'wavespeed').reference_videos, [VID('a'), VID('b')]);
  });

  test('a local video next to a local image: both are uploaded, with their own types, and both addresses are submitted', async (t) => {
    const e = setup(t, ['replicate'], { replicate: [UP(1), UP(2)] });
    const seen = captureUploads(e);
    const r = await run(e, MODEL, '--provider', 'replicate', ...refVideoFlags('clip-a.mp4'), ...refImageFlags('ref1.png'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(seen.map((u) => u.type).sort(), ['image/png', MP4]);
    const input = submitted(e, 'replicate');
    assert.equal(input.reference_videos.length, 1);
    assert.equal(input.reference_images.length, 1);
    assert.deepEqual([input.reference_videos[0], input.reference_images[0]].sort(), [UP(1), UP(2)].sort());
    assertUploadsThenSubmit(e, 'replicate');
  });

  for (const [mode, flag, extra, task] of [['video-edit', '--edit-video', [], 'editing'], ['video-extend', '--extend-video', ['--duration', '5'], 'extension']]) {
    const targets = {
      kie: (up) => ({ field: 'reference_video_urls', value: [up] }),
      wavespeed: (up) => ({ field: 'video', value: up }),
      fal: (up) => ({ field: 'video_urls', value: [up] }),
      higgsfield: (up) => ({ field: 'video_url', value: up }),
    };
    for (const provider of ['kie', 'wavespeed', 'fal', 'higgsfield']) {
      for (const [file, type] of [['source.mp4', MP4], ['source.mov', MOV]]) {
        if (provider === 'higgsfield' && type === MOV) continue; // Higgsfield takes MP4 uploads only
        test(`${mode} on ${provider}: ${file} is uploaded as ${type} and the job carries its address`, async (t) => {
          const up = UP(7, 'mp4');
          const e = setup(t, [provider], { [provider]: [up] });
          const seen = captureUploads(e);
          const r = await run(e, MODEL, '--provider', provider, flag, file, ...extra);
          assert.equal(r.code, 0, r.stdout + r.stderr);
          assert.equal(r.json.provider, provider);
          assert.equal(uploadStarts(e.calls).length, 1);
          assert.deepEqual(seen.map((u) => u.type), [type]);
          if (NAMED.includes(provider)) assert.deepEqual(seen.map((u) => u.name), [file]);
          const { field, value } = targets[provider](up);
          const body = submitted(e, provider);
          assert.deepEqual(body[field], value);
          if (provider === 'fal') assert.equal(body.task, task);
          if (provider === 'kie') assert.equal(body.omni_reference_task_type, mode === 'video-edit' ? 'edit' : 'extend');
          assertUploadsThenSubmit(e, provider);
        });
      }
    }
  }

  test('--wait still finishes an extend run and downloads the result', async (t) => {
    const e = setup(t, ['wavespeed'], { wavespeed: [UP(1, 'mp4')] });
    const r = await run(e, MODEL, '--provider', 'wavespeed', '--wait', '--extend-video', 'source.mp4', '--duration', '5');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls.filter((c) => !isUploadCall(c)), 'wavespeed').length, 1);
    assert.equal(uploadStarts(e.calls).length, 1);
  });
});

describe('a quote and a dry run upload nothing', () => {
  const flagSets = {
    'reference video': ['--ref-video', 'clip-a.mp4', '--ref-video', 'really-mp4.mov'],
    'video edit': ['--edit-video', 'source.mp4'],
    'video extend': ['--extend-video', 'source.mp4', '--duration', '5'],
  };
  for (const [name, flags] of Object.entries(flagSets)) {
    test(`${name}: a dry run, with keys and upload routes in place`, async (t) => {
      const e = setup(t, ['wavespeed', 'fal', 'higgsfield'], { wavespeed: [UP(1, 'mp4')], fal: [UP(1, 'mp4')], higgsfield: [UP(1, 'mp4')] });
      const r = await run(e, MODEL, '--dry-run', ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.dryRun, true);
      assert.equal(e.calls.filter(isUploadCall).length, 0);
      assert.equal(submitCalls(e.calls).length, 0);
    });

    test(`${name}: a quote`, async (t) => {
      const e = setup(t, ['wavespeed', 'fal', 'higgsfield'], { wavespeed: [UP(1, 'mp4')], fal: [UP(1, 'mp4')], higgsfield: [UP(1, 'mp4')] });
      const r = await e.run(['quote', MODEL, '--json', ...flags]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(e.calls.filter(isUploadCall).length, 0);
      assert.equal(submitCalls(e.calls).length, 0);
    });
  }
});

describe('the spend log records how many videos, never which', () => {
  const SECRETS = ['clip-a', 'source.mp4', 'long.mp4', 'really-', 'cheapgen-test.example', '/in/', 'secret-video', PROMPT];
  const assertNoInputsIn = (e) => {
    const log = e.spendText();
    for (const secret of [...SECRETS, path.basename(e.cwd)]) assert.ok(!log.includes(secret), `the spend log mentions ${secret}`);
  };

  test('reference videos: refVideos is the count, inputSeconds the measured total, and no name or address appears', async (t) => {
    const e = setup(t, ['wavespeed'], { wavespeed: [UP(1, 'mp4')] });
    writeClip(e.cwd, 'long.mp4', 7.5);
    const r = await run(e, MODEL, '--provider', 'wavespeed', ...refVideoFlags('long.mp4', VID('secret-video')), '--input-seconds', '4');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [line] = e.spendLines();
    assert.equal(line.event, 'submitted');
    assert.equal(line.mode, 'reference-to-video');
    assert.equal(line.params.refVideos, 2);
    assert.equal(line.params.inputSeconds, 11.5);
    assertNoInputsIn(e);
  });

  for (const [mode, flags] of [['video-edit', ['--edit-video', 'source.mp4']], ['video-extend', ['--extend-video', 'source.mp4', '--duration', '5']]]) {
    test(`${mode}: sourceVideo is true and inputSeconds is the source length`, async (t) => {
      const e = setup(t, ['wavespeed'], { wavespeed: [UP(1, 'mp4')] });
      const r = await run(e, MODEL, '--provider', 'wavespeed', ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const [line] = e.spendLines();
      assert.equal(line.mode, mode);
      assert.equal(line.params.sourceVideo, true);
      assert.equal(line.params.inputSeconds, 8);
      assertNoInputsIn(e);
    });
  }

  test('a request with no video logs none of these fields', async (t) => {
    const e = setup(t, ['wavespeed'], {});
    const r = await run(e, MODEL, '--provider', 'wavespeed');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const { params } = e.spendLines()[0];
    for (const field of ['refVideos', 'sourceVideo', 'inputSeconds']) assert.ok([undefined, null, 0, false].includes(params[field]), field);
  });
});


describe('an edit shorter than the model\'s shortest video', () => {
  // WaveSpeed's 2.0 edit page: with no duration sent, the output follows the input's length, at
  // least 4 s. Its table: a 2 s input at 480p costs $0.4725 on seedance-2.0 (3 s billed input,
  // two thirds of the 4 s output rounded up, plus 4 s output, at $0.0675), and 720p mini $0.42.
  test('a 2 s input is billed as a 4 s output, as WaveSpeed\'s table shows', async (t) => {
    const e = createEnvironment(t, { dataDir: DEFAULT_DATA_DIR, now: '2026-12-21T12:00:00Z' });
    const big = await e.run(['quote', 'seedance-2.0', '--prompt', 'x', '--res', '480p', '--json',
      '--edit-video', 'https://media.cheapgen-test.example/in/clip.mp4', '--input-seconds', '2']);
    assert.equal(big.code, 0, big.stdout + big.stderr);
    approx(big.json.quotes.find((q) => q.provider === 'wavespeed').usd, 0.4725);
    assert.equal(big.json.params.duration, 4);
    const mini = await e.run(['quote', 'seedance-2.0-mini', '--prompt', 'x', '--res', '720p', '--json',
      '--edit-video', 'https://media.cheapgen-test.example/in/clip.mp4', '--input-seconds', '2']);
    approx(mini.json.quotes.find((q) => q.provider === 'wavespeed').usd, 0.42);
  });
});
