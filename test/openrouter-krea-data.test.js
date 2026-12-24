// OpenRouter and Krea in the data files and in routing: the catalog entries (data/models.json), the
// price rows (data/prices.json), `supports()` including the new `audioAlways` entry field and
// `localInputs` adapter field, `prices --check`, and the routing outcome (both rank cheapest for
// seedance-2.5-flash at 720p). Specified in docs/features/openrouter-krea/spec.md.
//
// The catalog and price rows are read from the REAL data/ files: the frozen snapshot has neither
// provider. Rankings against other providers run on a data dir made of the real models, the
// snapshot prices of the other providers and the real OpenRouter and Krea rows, so a daily price
// refresh of the others can't change the outcome.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS, supports } from '../src/providers/index.js';
import { bundledPrice } from '../src/pricing/index.js';
import { createEnvironment, keysFor, approx, PROMPT } from './helpers/harness.js';
import { SNAPSHOT_PRICES } from './helpers/snapshot.js';
import { writeInputs } from './helpers/video-inputs.js';
import { writeClip } from './helpers/video-providers.js';
import {
  REAL_DATA_DIR, catalog, request, MODELS, FAMILY_2_0, NOW, RATES, RESOLUTIONS, tokens,
} from './helpers/new-providers.js';

const NEW = ['openrouter', 'krea'];
const IMAGE_MODELS = ['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite', 'seedream-5-flash', 'nano-banana-3', 'nano-banana-2.1',
  'nano-banana-pro', 'flux-2-pro'];
const SOURCE = { openrouter: 'https://openrouter.ai/api/v1/videos/models', krea: 'https://www.krea.ai/app/api/pricing' };
const MODES = { 'text-to-video': '', 'image-to-video': '', 'reference-to-video': '' };
const frame = (model, res, aspect = '16:9') => catalog.frameSizes[catalog.models[model].frameSeries][res][aspect];
const URLV = 'https://media.cheapgen-test.example/in/clip.mp4';

// ---------------------------------------------------------------------------------------------
// AC 1: the catalog

describe('data/models.json: OpenRouter', () => {
  const ID = { 'seedance-2.0-mini': 'bytedance/seedance-2.0-mini', 'seedance-2.0-fast': 'bytedance/seedance-2.0-fast',
    'seedance-2.0': 'bytedance/seedance-2.0', 'seedance-2.5-flash': 'bytedance/seedance-2.5-flash', 'seedance-2.5': 'bytedance/seedance-2.5' };

  for (const model of MODELS) {
    test(`${model}: its OpenRouter id, the three modes with an empty suffix, a seed, and image-to-video that follows the image`, () => {
      const entry = catalog.models[model].providers.openrouter;
      assert.ok(entry, `${model} has an openrouter entry`);
      assert.equal(entry.id, ID[model]);
      assert.deepEqual(entry.modes, MODES, 'no video-edit or video-extend');
      assert.equal(entry.seed, true);
      assert.ok(Object.hasOwn(entry.request ?? {}, 'imageToVideoAspect'), 'imageToVideoAspect is stated');
      assert.equal(entry.request.imageToVideoAspect, null, 'null: an image-to-video request leaves the aspect ratio out');
      assert.ok(!('fixedFields' in entry.request), 'no fixed fields');
      assert.ok(!('audioAlways' in entry), 'OpenRouter can make a silent video');
    });
  }

  test('resolutions: the model\'s own, except seedance-2.5, which has no 4k here', () => {
    for (const model of MODELS) {
      const own = catalog.models[model].resolutions;
      const entry = catalog.models[model].providers.openrouter;
      assert.deepEqual(entry.resolutions ?? own, model === 'seedance-2.5' ? ['480p', '720p', '1080p'] : own, model);
    }
    assert.deepEqual(catalog.models['seedance-2.0'].providers.openrouter.resolutions ?? catalog.models['seedance-2.0'].resolutions,
      ['480p', '720p', '1080p', '4k']);
  });

  test('automatic length: not on the 2.0 family, yes on the 2.5 family', () => {
    for (const model of FAMILY_2_0) assert.equal(catalog.models[model].providers.openrouter.autoDuration, false, model);
    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) {
      assert.notEqual(catalog.models[model].providers.openrouter.autoDuration, false, model);
    }
  });
});

describe('data/models.json: Krea', () => {
  const ID = { 'seedance-2.0-mini': 'bytedance/seedance-2-mini', 'seedance-2.0-fast': 'bytedance/seedance-2-fast',
    'seedance-2.0': 'bytedance/seedance-2', 'seedance-2.5-flash': 'bytedance/seedance-2-5-flash', 'seedance-2.5': 'bytedance/seedance-2-5' };

  for (const model of MODELS) {
    test(`${model}: its Krea path id, the three modes, the model's own resolutions, no auto length, a seed`, () => {
      const entry = catalog.models[model].providers.krea;
      assert.ok(entry, `${model} has a krea entry`);
      assert.equal(entry.id, ID[model]);
      assert.deepEqual(entry.modes, MODES);
      assert.equal(entry.autoDuration, false);
      assert.equal(entry.seed, true);
      assert.deepEqual(entry.resolutions ?? catalog.models[model].resolutions, catalog.models[model].resolutions);
      assert.ok(!Object.hasOwn(entry.request ?? {}, 'imageToVideoAspect'), 'Krea has no "follow the image" ratio: the aspect is always sent');
    });
  }

  test('4k is offered on seedance-2.0 and seedance-2.5', () => {
    for (const model of ['seedance-2.0', 'seedance-2.5']) {
      const entry = catalog.models[model].providers.krea;
      assert.ok((entry.resolutions ?? catalog.models[model].resolutions).includes('4k'), model);
    }
  });

  test('enhance_prompt is switched off for everything but Mini, which has no such field and refuses unknown ones', () => {
    assert.equal(catalog.models['seedance-2.0-mini'].providers.krea.request?.fixedFields, undefined);
    for (const model of ['seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5']) {
      assert.deepEqual(catalog.models[model].providers.krea.request.fixedFields, { enhance_prompt: false }, model);
    }
  });

  test('audioAlways is true for the 2.0 family (its endpoints ignore generate_audio) and absent on the 2.5 family', () => {
    for (const model of FAMILY_2_0) assert.equal(catalog.models[model].providers.krea.audioAlways, true, model);
    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) assert.ok(!catalog.models[model].providers.krea.audioAlways, model);
  });
});

describe('data/models.json: both', () => {
  test('no image model has either provider, and no entry of any other provider is audioAlways', () => {
    for (const model of IMAGE_MODELS) {
      for (const p of NEW) assert.equal(catalog.models[model].providers[p], undefined, `${model} on ${p}`);
    }
    for (const [model, m] of Object.entries(catalog.models)) {
      for (const [p, entry] of Object.entries(m.providers)) {
        if (!NEW.includes(p)) assert.ok(!('audioAlways' in entry), `${p} ${model}`);
        assert.ok(!('localInputs' in entry), `localInputs is an adapter field, not an entry field (${p} ${model})`);
      }
    }
  });

  test('every Seedance model lists both providers, magi-2 only Krea, and nothing else of theirs is in the catalog', () => {
    for (const model of MODELS) for (const p of NEW) assert.equal(typeof catalog.models[model].providers[p]?.id, 'string', `${model} ${p}`);
    const withNew = Object.entries(catalog.models).filter(([, m]) => NEW.some((p) => m.providers[p])).map(([id]) => id);
    assert.deepEqual(withNew.sort(), [...MODELS, 'seedance-2.6', 'seedance-2.6-flash', 'magi-2'].sort());
    // Krea sells magi-2; OpenRouter doesn't.
    assert.equal(typeof catalog.models['magi-2'].providers.krea?.id, 'string');
    assert.equal(catalog.models['magi-2'].providers.openrouter, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// AC 2: supports()

describe('supports()', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-newprov-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeInputs(dir);
  writeClip(dir, 'clip.mp4', 5);
  const refuses = (provider, model, flags, reason) => {
    const s = supports(catalog, provider, request(model, flags, dir));
    assert.equal(s.ok, false, `${provider} should refuse ${model} ${JSON.stringify(flags)}`);
    if (reason) assert.match(s.reason, reason);
    return s;
  };
  const accepts = (provider, model, flags) => {
    const s = supports(catalog, provider, request(model, flags, dir));
    assert.equal(s.ok, true, `${provider} ${model} ${JSON.stringify(flags)}: ${s.reason}`);
    return s;
  };

  test('both accept a plain request for every model at every resolution they offer', () => {
    for (const p of NEW) {
      for (const model of MODELS) {
        for (const res of RESOLUTIONS[p][model]) accepts(p, model, { res });
      }
    }
  });

  describe('video-edit and video-extend are refused on both providers, for every model', () => {
    for (const p of NEW) {
      for (const model of MODELS) {
        test(`${p} ${model}`, () => {
          refuses(p, model, { 'edit-video': URLV, 'input-seconds': '8', duration: undefined, res: undefined, aspect: undefined }, /video-edit/);
          refuses(p, model, { 'extend-video': URLV, 'input-seconds': '8', duration: '5', res: undefined, aspect: undefined }, /video-extend/);
        });
      }
    }
  });

  test('seedance-2.5 at 4k is refused on OpenRouter and taken by Krea; seedance-2.0 at 4k is taken by both', () => {
    refuses('openrouter', 'seedance-2.5', { res: '4k' }, /4k/);
    accepts('krea', 'seedance-2.5', { res: '4k' });
    for (const p of NEW) accepts(p, 'seedance-2.0', { res: '4k' });
    for (const res of ['480p', '720p', '1080p']) accepts('openrouter', 'seedance-2.5', { res });
  });

  test('--duration auto is refused on Krea (all models) and on the OpenRouter 2.0 family, taken by the OpenRouter 2.5 family', () => {
    const auto = { duration: 'auto', 'allow-auto-duration': true };
    for (const model of MODELS) refuses('krea', model, auto, /auto/);
    for (const model of FAMILY_2_0) refuses('openrouter', model, auto, /auto/);
    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) accepts('openrouter', model, auto);
  });

  describe('--no-audio', () => {
    for (const model of FAMILY_2_0) {
      test(`${model}: Krea refuses it with the audioAlways reason, OpenRouter takes it`, () => {
        const s = refuses('krea', model, { 'no-audio': true });
        assert.equal(s.reason, `krea always adds audio to ${model} (it can't make a silent video)`);
        accepts('openrouter', model, { 'no-audio': true });
        accepts('krea', model, { audio: true });
      });
    }
    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) {
      test(`${model}: both take it`, () => {
        for (const p of NEW) accepts(p, model, { 'no-audio': true });
      });
    }
  });

  describe('local files', () => {
    const REF_URL = ['https://media.cheapgen-test.example/in/a.png'];

    test('OpenRouter refuses a local video, with its reason; Krea takes it', () => {
      const flags = { 'ref-video': ['clip.mp4'] };
      const s = refuses('openrouter', 'seedance-2.0', flags);
      assert.equal(s.reason, 'openrouter can\'t take a local video file: it has no upload (give the file as an https URL)');
      accepts('krea', 'seedance-2.0', flags);
    });

    test('OpenRouter refuses a local audio file, with its reason; Krea takes it', () => {
      for (const file of ['plain.wav', 'plain.mp3']) {
        const flags = { 'ref-image': REF_URL, 'ref-audio': [file] };
        const s = refuses('openrouter', 'seedance-2.0', flags);
        assert.equal(s.reason, 'openrouter can\'t take a local audio file: it has no upload (give the file as an https URL)', file);
        accepts('krea', 'seedance-2.0', flags);
      }
    });

    test('OpenRouter takes a local image: as a first frame, a last frame and a reference image', () => {
      accepts('openrouter', 'seedance-2.0', { image: 'frame.png' });
      accepts('openrouter', 'seedance-2.0', { image: 'frame.png', 'last-image': 'last.jpg' });
      accepts('openrouter', 'seedance-2.0', { 'ref-image': ['ref1.png', 'ref2.jpg'] });
    });

    test('Krea takes a local file of every kind', () => {
      accepts('krea', 'seedance-2.0', { image: 'frame.png', 'last-image': 'last.jpg' });
      accepts('krea', 'seedance-2.0', { 'ref-image': ['ref1.png'], 'ref-video': ['clip.mp4'], 'ref-audio': ['plain.wav', 'plain.mp3'] });
    });

    test('files given as URLs are never refused for being files: OpenRouter takes URL videos and audio', () => {
      accepts('openrouter', 'seedance-2.0', { 'ref-image': REF_URL, 'ref-video': [URLV], 'ref-audio': ['https://media.cheapgen-test.example/in/a.mp3'],
        'input-seconds': '5' });
    });

    test('a local video among URL videos is still refused, whichever position it has', () => {
      refuses('openrouter', 'seedance-2.0', { 'ref-video': [URLV, 'clip.mp4'] }, /local video file/);
      refuses('openrouter', 'seedance-2.0', { 'ref-video': ['clip.mp4', URLV] }, /local video file/);
    });
  });

  describe('the fields work for any provider: audioAlways on an entry, localInputs on an adapter', () => {
    test('an entry with audioAlways refuses --no-audio and still takes a request that wants audio', () => {
      const copy = structuredClone(catalog);
      copy.models['seedance-2.0'].providers.wavespeed.audioAlways = true;
      const silent = supports(copy, 'wavespeed', request('seedance-2.0', { 'no-audio': true }, dir));
      assert.equal(silent.ok, false);
      assert.equal(silent.reason, 'wavespeed always adds audio to seedance-2.0 (it can\'t make a silent video)');
      assert.equal(supports(copy, 'wavespeed', request('seedance-2.0', {}, dir)).ok, true);
      assert.equal(supports(copy, 'fal', request('seedance-2.0', { 'no-audio': true }, dir)).ok, true, 'other entries are unaffected');
      assert.equal(supports(catalog, 'wavespeed', request('seedance-2.0', { 'no-audio': true }, dir)).ok, true, 'and so is the real catalog');
    });

    test('an adapter with localInputs refuses the kinds not in the list; without the field all three are allowed', (t) => {
      const flags = { 'ref-image': ['ref1.png'], 'ref-video': ['clip.mp4'], 'ref-audio': ['plain.wav'] };
      assert.equal(ADAPTERS.fal.localInputs, undefined);
      assert.equal(supports(catalog, 'fal', request('seedance-2.0', flags, dir)).ok, true, 'fal takes all three kinds');
      ADAPTERS.fal.localInputs = ['image', 'audio'];
      t.after(() => { delete ADAPTERS.fal.localInputs; });
      const s = supports(catalog, 'fal', request('seedance-2.0', flags, dir));
      assert.equal(s.ok, false);
      assert.equal(s.reason, 'fal can\'t take a local video file: it has no upload (give the file as an https URL)');
      ADAPTERS.fal.localInputs = ['image'];
      assert.match(supports(catalog, 'fal', request('seedance-2.0', { 'ref-image': ['ref1.png'], 'ref-audio': ['plain.wav'] }, dir)).reason,
        /local audio file/);
      ADAPTERS.fal.localInputs = ['image', 'video', 'audio'];
      assert.equal(supports(catalog, 'fal', request('seedance-2.0', flags, dir)).ok, true);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// AC 10: the price rows

describe('data/prices.json: OpenRouter and Krea rows', () => {
  // The rows of the 2.6 models and magi-2 have rates of their own; test/kie-seedance-prices.test.js and
  // test/magi-2.test.js cover them.
  const rows = (p) => catalog.prices.entries.filter((e) => e.provider === p && !e.model.startsWith('seedance-2.6')
    && e.model !== 'magi-2');
  const keyOf = (e) => `${e.model}|${e.when.resolution}|${e.when.videoInput === true ? 'video' : 'plain'}`;

  test('54 rows: OpenRouter has 13 resolutions x 2 = 26, Krea has 14 x 2 = 28', () => {
    assert.equal(rows('openrouter').length, 26);
    assert.equal(rows('krea').length, 28);
  });

  for (const p of NEW) {
    test(`${p}: exactly one plain row and one input-video row per model and resolution it offers, and nothing else`, () => {
      const expected = Object.entries(RESOLUTIONS[p]).flatMap(([model, list]) => list.flatMap((res) => [`${model}|${res}|plain`, `${model}|${res}|video`]));
      assert.deepEqual(rows(p).map(keyOf).sort(), expected.sort());
    });

    test(`${p}: every row is a per-token mode "*" row at 24 fps, verified 2026-12-21, from ${SOURCE[p]}`, () => {
      for (const e of rows(p)) {
        const label = keyOf(e);
        assert.equal(e.mode, '*', label);
        assert.equal(e.pricing.type, 'perToken', label);
        assert.equal(e.pricing.fps, 24, label);
        assert.equal(e.verifiedOn, '2026-12-21', label);
        assert.equal(e.sourceUrl, SOURCE[p], label);
        assert.deepEqual(Object.keys(e.when).sort(), e.when.videoInput ? ['resolution', 'videoInput'] : ['resolution'], label);
      }
    });

    test(`${p}: the rates are ByteDance's list price per 1,000 tokens, with and without an input video`, () => {
      for (const e of rows(p)) {
        const withVideo = e.when.videoInput === true;
        const expected = RATES[e.model][withVideo ? 'video' : 'base'][e.when.resolution];
        approx(e.pricing.usdPer1kTokens, expected, 1e-9, `${p} ${keyOf(e)}: ${e.pricing.usdPer1kTokens} is not ${expected}`);
      }
    });

    test(`${p}: the input-video rows bill input plus output seconds, the input at least 2/3 of the output and rounded up; the plain rows don't`, () => {
      for (const e of rows(p)) {
        const label = keyOf(e);
        if (e.when.videoInput === true) {
          assert.equal(e.pricing.billedSeconds, 'inputPlusOutput', label);
          approx(e.pricing.minInputShareOfOutput, 2 / 3, 1e-9, label);
          assert.equal(e.pricing.inputRoundsUp, true, label);
        } else {
          for (const f of ['billedSeconds', 'minInputShareOfOutput', 'inputRoundsUp']) assert.ok(!(f in e.pricing), `${label} has ${f}`);
        }
      }
    });
  }

  test('only Krea prices seedance-2.5 at 4k', () => {
    assert.ok(rows('krea').some((e) => e.model === 'seedance-2.5' && e.when.resolution === '4k'));
    assert.ok(!rows('openrouter').some((e) => e.model === 'seedance-2.5' && e.when.resolution === '4k'));
  });

  describe('what a request costs', () => {
    for (const p of NEW) {
      test(`${p}: a 5 s seedance-2.5-flash text-to-video clip at 720p 16:9 is 1280x720x24x5/1024 x 0.007/1000 = $0.756`, () => {
        const price = bundledPrice(catalog, p, request('seedance-2.5-flash'), NOW);
        assert.equal(price.source, 'bundled');
        approx(price.usd, (1280 * 720 * 24 * 5 / 1024) * (0.007 / 1000), 1e-9);
        approx(price.usd, 0.756, 1e-9);
      });

      test(`${p}: image-to-video and reference-to-video without a video cost the same as text-to-video`, () => {
        const plain = bundledPrice(catalog, p, request('seedance-2.0'), NOW).usd;
        approx(plain, (tokens(frame('seedance-2.0', '720p'), 5) / 1000) * 0.007, 1e-9);
        approx(bundledPrice(catalog, p, request('seedance-2.0', { image: 'https://m.test/a.png' }), NOW).usd, plain, 1e-9);
        approx(bundledPrice(catalog, p, request('seedance-2.0', { 'ref-image': ['https://m.test/a.png'] }), NOW).usd, plain, 1e-9);
      });

      test(`${p}: every model, resolution and the 4k/1080p rates at 5 s, from the table`, () => {
        for (const [model, list] of Object.entries(RESOLUTIONS[p])) {
          for (const res of list) {
            const price = bundledPrice(catalog, p, request(model, { res }), NOW);
            approx(price.usd, (tokens(frame(model, res), 5) / 1000) * RATES[model].base[res], 1e-9, `${p} ${model} ${res}`);
          }
        }
      });

      test(`${p}: with a reference video the input counts: a 5 s clip with a 2 s video bills 9 s, a 10 s clip with a 6 s video 17 s`, () => {
        const clip = (duration, seconds) => bundledPrice(catalog, p, request('seedance-2.0',
          { 'ref-video': [URLV], 'input-seconds': String(seconds), duration: String(duration) }), NOW).usd;
        approx(clip(5, 2), (tokens(frame('seedance-2.0', '720p'), 9) / 1000) * 0.0043, 1e-9);
        approx(clip(10, 6), (tokens(frame('seedance-2.0', '720p'), 17) / 1000) * 0.0043, 1e-9);
        // The input is at least 2/3 of the output, rounded up: a 2 s video next to a 10 s clip still bills 7 s.
        approx(clip(10, 2), (tokens(frame('seedance-2.0', '720p'), 17) / 1000) * 0.0043, 1e-9);
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC 10.3: routing outcome

describe('routing: both rank cheapest for seedance-2.5-flash at 720p', () => {
  let mergedDir;
  const merged = () => {
    if (mergedDir) return mergedDir;
    mergedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-merged-')) + path.sep;
    const made = mergedDir;
    process.on('exit', () => { try { fs.rmSync(made, { recursive: true, force: true }); } catch { /* best effort */ } });
    for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(REAL_DATA_DIR, f), path.join(mergedDir, f));
    const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PRICES, 'utf8'));
    const entries = [...snapshot.entries.filter((e) => !NEW.includes(e.provider)), ...catalog.prices.entries.filter((e) => NEW.includes(e.provider))];
    fs.writeFileSync(path.join(mergedDir, 'prices.json'), JSON.stringify({ ...snapshot, entries }));
    return mergedDir;
  };
  const QUOTE = ['quote', 'seedance-2.5-flash', '--res', '720p', '--duration', '5', '--aspect', '16:9', '--json'];

  test('quote lists both at $0.756 ahead of every other provider, which all cost more', async (t) => {
    const e = createEnvironment(t, { dataDir: merged() });
    const r = await e.run(QUOTE);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [first, second, ...rest] = r.json.quotes;
    assert.deepEqual([first.provider, second.provider].sort(), ['krea', 'openrouter']);
    approx(first.usd, 0.756, 1e-9);
    approx(second.usd, 0.756, 1e-9);
    assert.equal(first.source, 'bundled');
    assert.ok(rest.length >= 1, 'other providers are quoted too');
    for (const q of rest) assert.ok(q.usd > 0.756 + 1e-6, `${q.provider} is $${q.usd}`);
    assert.equal(e.calls.length, 0, 'no key, no network');
  });

  test('a tie goes by the id (krea), or to the one the user prefers', async (t) => {
    const both = createEnvironment(t, { dataDir: merged(), env: keysFor('openrouter', 'krea', 'fal'),
      routes: [{ method: '*', url: /./, status: 503, json: {} }] });
    const a = await both.run(QUOTE);
    assert.equal(a.json.chosen, 'krea');
    const preferred = createEnvironment(t, { dataDir: merged(), env: keysFor('openrouter', 'krea', 'fal'), userConfig: { prefer: ['openrouter'] },
      routes: [{ method: '*', url: /./, status: 503, json: {} }] });
    assert.equal((await preferred.run(QUOTE)).json.chosen, 'openrouter');
  });

  test('with only OpenRouter and fal connected, run --dry-run goes to OpenRouter; with only Krea and fal, to Krea', async (t) => {
    for (const p of NEW) {
      const e = createEnvironment(t, { dataDir: merged(), env: keysFor(p, 'fal'), routes: [{ method: '*', url: /./, status: 503, json: {} }] });
      const r = await e.run(['run', 'seedance-2.5-flash', '--prompt', PROMPT, '--res', '720p', '--duration', '5', '--aspect', '16:9', '--dry-run', '--json']);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.provider, p);
      approx(r.json.estimateUsd, 0.756, 1e-9);
    }
  });

  test('on the real data both are quoted for every video model and for no image model', async (t) => {
    const e = createEnvironment(t, { dataDir: REAL_DATA_DIR });
    for (const model of MODELS) {
      const r = await e.run(['quote', model, '--json']);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const by = Object.fromEntries(r.json.quotes.map((q) => [q.provider, q]));
      for (const p of NEW) assert.ok(typeof by[p]?.usd === 'number' && by[p].usd > 0, `${model} on ${p}`);
    }
    for (const model of IMAGE_MODELS) {
      const r = await e.run(['quote', model, '--json']);
      assert.ok(!r.json.quotes.some((q) => NEW.includes(q.provider)), model);
      assert.ok(!(r.json.unavailable ?? []).some((u) => NEW.includes(u.provider)), `${model}: not even listed as unavailable`);
    }
  });
});

describe('prices --check skips the input-video rows of both providers', () => {
  test('every input-video row is unchecked, and the rows are listed', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-only-new-')) + path.sep;
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(REAL_DATA_DIR, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1,
      entries: catalog.prices.entries.filter((x) => NEW.includes(x.provider) && x.model !== 'magi-2') }));
    const e = createEnvironment(t, { dataDir: dir, env: keysFor(...NEW), routes: [{ method: '*', url: /./, status: 503, json: {} }] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.results.length, 74, '54 rows, 12 for seedance-2.6 and 8 for its Flash');
    const video = r.json.results.filter((x) => x.when?.videoInput === true);
    assert.equal(video.length, 37);
    for (const x of video) {
      assert.equal(x.status, 'unchecked', `${x.provider} ${x.model} ${JSON.stringify(x.when)}`);
      assert.match(x.reason, /input-video price/);
    }
  });
});
