// MAGI-2: its catalog entry, what each of its five providers is sent, its default resolution and
// limits, its prices, and the docs that have to mention it. Runs on the REAL data/ files with faked
// providers; nothing touches the network or spends credits.
//
// The daily refresh rewrites data/prices.json (and re-dates a row when it does), so an amount there is
// compared with the one below only while the row still carries that date. Arithmetic runs on a copy
// of the data where the MAGI-2 rows carry the amounts below.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS } from '../src/providers/index.js';
import { bundledPrice } from '../src/pricing/index.js';
import { buildCanonicalRequest } from '../src/request.js';
import { priceGrid } from '../scripts/readme-images.js';
import { createFakeFetch } from './helpers/fake-fetch.js';
import { createEnvironment, keysFor, approx, quoteArgs, runArgs, KEYS, PROMPT } from './helpers/harness.js';
import { routesFor, fixture, higgsfieldEstimate } from './helpers/providers.js';
import { kieRoutes, listCalls } from './helpers/kie-price-list.js';
import { quote, unavailableIds, quoteBy, usdBy } from './helpers/image-edit.js';
import { writeAudio, wavBytes, mp3Bytes } from './helpers/audio.js';
import { IMG, AUD, refImageFlags, refAudioFlags, dryOk } from './helpers/video-inputs.js';
import { refuse, accept, writeVideo, movBytes } from './helpers/video-files.js';
import { REAL_DATA_DIR, realCatalog, realEnv, VID, refVideoFlags, providersOf, writeClip } from './helpers/video-providers.js';

const MODEL = 'magi-2';
const FIVE = ['fal', 'higgsfield', 'kie', 'krea', 'wavespeed'];
const MODES = ['text-to-video', 'image-to-video', 'reference-to-video'];
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
/** USD per second of output at 1080p, with or without audio, in every mode. */
const RATE = { kie: 0.088, wavespeed: 0.08, fal: 0.1, higgsfield: 0.08, krea: 0.1 };
const DATED = '2026-12-24';
const NOW = '2026-12-24T12:00:00Z';
const KREA_NEEDS_ASPECT = 'can\'t follow the first image\'s shape (give --aspect to use it)';

const magi = () => {
  const m = realCatalog.models[MODEL];
  assert.ok(m, `data/models.json has ${MODEL}`);
  return m;
};
const canonical = (flags = {}) => buildCanonicalRequest(MODEL, { prompt: PROMPT, ...flags }, realCatalog,
  { cwd: os.tmpdir(), requirePrompt: false });
const sorted = (list) => [...list].sort();

describe('data/models.json: magi-2', () => {
  test('is listed after seedance-2.6, as the last video model before the image models', () => {
    const ids = Object.keys(realCatalog.models);
    assert.equal(ids[ids.indexOf('seedance-2.6') + 1], MODEL);
    assert.equal(realCatalog.models[ids[ids.indexOf(MODEL) + 1]].kind, 'image');
  });

  test('a video model of three modes at 1080p only, 4 to 30 s, with no drafts or variants', () => {
    const m = magi();
    assert.equal(m.kind, 'video');
    assert.deepEqual(m.modes, MODES);
    assert.deepEqual(m.resolutions, ['1080p']);
    assert.deepEqual(m.durations, { min: 4, max: 30 });
    assert.deepEqual(sorted(m.aspectRatios), sorted(RATIOS));
    assert.ok(!('draft' in m) && !('variants' in m));
  });

  test('references: 10 images, 5 videos and 5 audio files, 30 s in total per kind, audio alone allowed', () => {
    const { maxImages, maxVideos, maxAudio, maxVideoSeconds, maxAudioSeconds, minVideoSeconds = 2, audioAlone } = magi().references;
    assert.deepEqual({ maxImages, maxVideos, maxAudio, maxVideoSeconds, maxAudioSeconds, minVideoSeconds, audioAlone },
      { maxImages: 10, maxVideos: 5, maxAudio: 5, maxVideoSeconds: 30, maxAudioSeconds: 30, minVideoSeconds: 2, audioAlone: true });
  });

  test('`models` lists it with exactly Kie, WaveSpeed, fal, Higgsfield and Krea', async (t) => {
    const r = await realEnv(t).run(['models', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const m = r.json.models.find((x) => x.id === MODEL);
    assert.ok(m, `models lists ${MODEL}`);
    assert.deepEqual(m.resolutions, ['1080p']);
    assert.deepEqual(sorted(m.providers.map((p) => p.id)), FIVE);
  });

  test('Replicate and OpenRouter don\'t sell it: not quoted, not listed as unavailable, and a pinned run is refused', async (t) => {
    const e = realEnv(t, ['replicate', 'openrouter']);
    const r = await quote(e, MODEL);
    assert.deepEqual(unavailableIds(r), []);
    assert.deepEqual(providersOf(r), FIVE);
    for (const provider of ['replicate', 'openrouter']) {
      const run = await e.run(runArgs(MODEL, '--provider', provider, '--dry-run'));
      assert.equal(run.code, 3, run.stdout + run.stderr);
      assert.match(run.error.message, /doesn't offer magi-2/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// requests

const WAVESPEED = 'https://api.wavespeed.ai/api/v3/sand-ai/magi-2';
/**
 * Per provider: the address, whether `resolution` is sent, the first and last frame fields, the
 * reference image, video and audio fields, and whether image-to-video leaves the ratio out.
 */
const SENDS = {
  kie: { url: () => 'https://api.kie.ai/api/v1/jobs/createTask', resolution: true, follows: true,
    frames: ['first_frame_url', 'last_frame_url'], refs: ['reference_image_urls', 'reference_video_urls', 'reference_audio_urls'] },
  wavespeed: { url: (mode) => `${WAVESPEED}/${mode}`, follows: true,
    frames: ['image', 'last_image'], refs: ['images', 'videos', 'audios'] },
  fal: { url: (mode) => `https://queue.fal.run/sand-ai/magi-2/${mode}`,
    frames: ['image_url', 'end_image_url'], refs: ['reference_image_urls', 'reference_video_urls', 'reference_audio_urls'] },
  higgsfield: { url: (mode) => `https://api.higgsfield.ai/sand/magi-2/${mode}`, resolution: true,
    frames: ['image_url', 'end_image_url'], refs: ['image_urls', 'video_urls', 'audio_urls'] },
  krea: { url: () => 'https://api.krea.ai/generate/video/sand-ai/magi-2',
    frames: ['start_image', 'end_image'], refs: ['reference_images', 'reference_videos', 'reference_audios'] },
};

const REFS = [refImageFlags(IMG('ref')), [...refVideoFlags(VID('move')), '--input-seconds', '6'], refAudioFlags(AUD('voice'))];
const REF_URLS = [IMG('ref'), VID('move'), AUD('voice')];
const MODE_FLAGS = {
  'text-to-video': [],
  'image-to-video': ['--image', IMG('first'), '--last-image', IMG('last')],
  'reference-to-video': REFS.flat(),
};

/** The whole body a provider is sent: nothing more, nothing less. */
function bodyOf(provider, mode, { duration = 8, aspect = '9:16', audio = true, seed, last = true, refs = REF_URLS } = {}) {
  const s = SENDS[provider];
  const media = {
    'text-to-video': {},
    'image-to-video': { [s.frames[0]]: IMG('first'), ...(last ? { [s.frames[1]]: IMG('last') } : {}) },
    'reference-to-video': Object.fromEntries(refs.flatMap((url, i) => (url ? [[s.refs[i], [url]]] : []))),
  }[mode];
  const fields = { prompt: PROMPT, ...(s.resolution ? { resolution: '1080p' } : {}), duration, generate_audio: audio,
    ...(mode === 'image-to-video' && s.follows ? {} : { aspect_ratio: aspect }), ...media,
    ...(seed === undefined ? {} : { seed }) };
  return provider === 'kie' ? { model: `magi-2/${mode}`, input: fields } : fields;
}

async function sends(e, provider, mode, flags, want) {
  const got = await dryOk(e, MODEL, provider, ...flags);
  assert.equal(got.method, 'POST');
  assert.equal(got.url, SENDS[provider].url(mode));
  assert.deepEqual(got.body, want);
}

describe('each provider is sent exactly these requests', () => {
  for (const provider of FIVE) {
    for (const mode of MODES) {
      test(`${provider} ${mode}, plain and with --seed and --no-audio`, async (t) => {
        const e = realEnv(t, [provider]);
        const flags = [...MODE_FLAGS[mode], '--aspect', '9:16', '--duration', '8'];
        await sends(e, provider, mode, flags, bodyOf(provider, mode));
        await sends(e, provider, mode, [...flags, '--seed', '7', '--no-audio'], bodyOf(provider, mode, { seed: 7, audio: false }));
      });
    }

    test(`${provider}: 5 s of 16:9 without flags, and a first frame alone sends no last frame`, async (t) => {
      const e = realEnv(t, [provider]);
      await sends(e, provider, 'text-to-video', [], bodyOf(provider, 'text-to-video', { duration: 5, aspect: '16:9' }));
      await sends(e, provider, 'image-to-video', ['--image', IMG('first'), '--aspect', '9:16', '--duration', '8'],
        bodyOf(provider, 'image-to-video', { last: false }));
    });
  }

  for (const provider of ['kie', 'wavespeed']) {
    test(`${provider}: image-to-video without --aspect is sent, with no ratio`, async (t) => {
      await sends(realEnv(t, [provider]), provider, 'image-to-video', [...MODE_FLAGS['image-to-video'], '--duration', '8'],
        bodyOf(provider, 'image-to-video'));
    });
  }

  for (const provider of ['fal', 'higgsfield', 'kie']) {
    test(`${provider}: reference audio alone is sent`, async (t) => {
      await sends(realEnv(t, [provider]), provider, 'reference-to-video', [...REFS[2], '--aspect', '9:16', '--duration', '8'],
        bodyOf(provider, 'reference-to-video', { refs: [null, null, AUD('voice')] }));
    });
  }
});

describe('image-to-video and the image\'s shape', () => {
  for (const [name, frames] of [['a first frame', ['--image', IMG('first')]], ['first and last frames', MODE_FLAGS['image-to-video']]]) {
    test(`${name} without --aspect: Kie and WaveSpeed are quoted; fal, Higgsfield and Krea say why not`, async (t) => {
      const r = await quote(realEnv(t), MODEL, ...frames);
      assert.deepEqual(unavailableIds(r), ['fal', 'higgsfield', 'krea']);
      assert.deepEqual(providersOf(r), ['kie', 'wavespeed']);
      for (const u of r.json.unavailable) assert.equal(u.reason, KREA_NEEDS_ASPECT, u.provider);
    });

    test(`${name} with --aspect, the default 16:9 included: all five are quoted`, async (t) => {
      for (const aspect of ['16:9', '9:16']) {
        const r = await quote(realEnv(t), MODEL, ...frames, '--aspect', aspect);
        assert.deepEqual(unavailableIds(r), []);
        assert.deepEqual(providersOf(r), FIVE);
      }
    });
  }

  for (const provider of ['fal', 'higgsfield', 'krea']) {
    test(`a run pinned to ${provider} without --aspect is refused before anything is sent`, async (t) => {
      const e = realEnv(t, [provider]);
      const r = await e.run(runArgs(MODEL, '--image', IMG('first'), '--provider', provider, '--yes'));
      assert.equal(r.code, 3, r.stdout + r.stderr);
      assert.match(r.error.message, /can't follow the first image's shape \(give --aspect to use it\)/);
      assert.equal(e.calls.length, 0);
    });
  }

  test('seedance-2.5 without --aspect still follows the image on fal and Higgsfield', async (t) => {
    const e = realEnv(t, ['fal', 'higgsfield']);
    const r = await quote(e, 'seedance-2.5', '--image', IMG('first'));
    assert.deepEqual(unavailableIds(r), ['krea']);
    for (const p of ['fal', 'higgsfield']) assert.ok(providersOf(r).includes(p), p);
    assert.equal((await dryOk(e, 'seedance-2.5', 'fal', '--image', IMG('first'))).body.aspect_ratio, 'auto');
    assert.ok(!('aspect_ratio' in (await dryOk(e, 'seedance-2.5', 'higgsfield', '--image', IMG('first'))).body));
  });
});

// ---------------------------------------------------------------------------------------------
// options and limits

describe('--res', () => {
  test('without it magi-2 is 1080p, which --res 1080p also asks for', async (t) => {
    const e = realEnv(t);
    for (const flags of [[], ['--res', '1080p']]) {
      const r = await quote(e, MODEL, ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.params.resolution, '1080p');
      assert.deepEqual(providersOf(r), FIVE);
    }
  });

  for (const res of ['480p', '720p', '4k']) {
    test(`--res ${res} is a usage error naming 1080p`, async (t) => {
      const e = realEnv(t);
      for (const argv of [quoteArgs(MODEL, '--res', res), runArgs(MODEL, '--res', res, '--dry-run')]) {
        await refuse(e, argv, [MODEL, res, '1080p']);
      }
    });
  }

  test('every other video model still defaults to 720p', async (t) => {
    const e = realEnv(t);
    const others = Object.entries(realCatalog.models).filter(([id, m]) => m.kind === 'video' && id !== MODEL);
    assert.ok(others.length >= 7);
    for (const [id] of others) assert.equal((await quote(e, id)).json.params?.resolution, '720p', id);
  });
});

describe('limits', () => {
  test('--duration takes 4 to 30', async (t) => {
    const e = realEnv(t);
    for (const s of ['4', '30']) await accept(e, quoteArgs(MODEL, '--duration', s));
    for (const s of ['3', '31']) await refuse(e, quoteArgs(MODEL, '--duration', s), ['from 4 to 30']);
  });

  const many = (flag, url, n) => Array.from({ length: n }, (_, i) => [flag, url(`r${i}`)]).flat();
  for (const [flag, url, max] of [['--ref-image', IMG, 10], ['--ref-video', VID, 5], ['--ref-audio', AUD, 5]]) {
    test(`${max} of ${flag} are taken, ${max + 1} are a usage error`, async (t) => {
      const e = realEnv(t);
      await accept(e, quoteArgs(MODEL, ...many(flag, url, max)));
      await refuse(e, quoteArgs(MODEL, ...many(flag, url, max + 1)), [MODEL, `at most ${max}`]);
    });
  }

  for (const [flag, write] of [
    ['--ref-video', (dir, name, s) => writeClip(dir, `${name}.mp4`, s)],
    ['--ref-audio', (dir, name, s) => { writeAudio(dir, `${name}.wav`, wavBytes(s)); return `${name}.wav`; }],
  ]) {
    test(`local ${flag} files are 2 to 30 s each and at most 30 s together`, async (t) => {
      const e = realEnv(t);
      const given = (...seconds) => quoteArgs(MODEL, ...seconds.flatMap((s, i) => [flag, write(e.cwd, `s${s}-${i}`, s)]));
      for (const ok of [[2], [30], [15, 15]]) await accept(e, given(...ok));
      for (const s of [1, 31]) await refuse(e, given(s), [MODEL, '2 to 30']);
      await refuse(e, given(16, 16), [MODEL, 'at most 30']);
    });
  }

  for (const [flag, mode] of [['--edit-video', 'video-edit'], ['--extend-video', 'video-extend']]) {
    test(`${flag} is a usage error: there is no ${mode}`, async (t) => {
      await refuse(realEnv(t), quoteArgs(MODEL, flag, VID('a'), '--input-seconds', '8'), [MODEL, `doesn't support ${mode}`]);
    });
  }

  test('--draft is a usage error', async (t) => {
    await refuse(realEnv(t), quoteArgs(MODEL, '--draft'), ['magi-2 has no drafts', 'seedance-2.5']);
  });

  test('reference audio alone: Kie, fal and Higgsfield take it, WaveSpeed and Krea say why not', async (t) => {
    const r = await quote(realEnv(t), MODEL, ...REFS[2]);
    assert.deepEqual(unavailableIds(r), ['krea', 'wavespeed']);
    assert.deepEqual(providersOf(r), ['fal', 'higgsfield', 'kie']);
    for (const u of r.json.unavailable) assert.match(u.reason, /reference audio alone/, u.provider);
  });

  test('no provider takes --duration auto', async (t) => {
    const e = realEnv(t, FIVE);
    const auto = ['--duration', 'auto', '--allow-auto-duration'];
    const r = await quote(e, MODEL, ...auto);
    assert.deepEqual(unavailableIds(r), FIVE);
    assert.deepEqual(r.json.quotes, []);
    for (const u of r.json.unavailable) assert.match(u.reason, /--duration auto/, u.provider);
    const run = await e.run(runArgs(MODEL, ...auto, '--dry-run'));
    assert.equal(run.code, 3, run.stdout + run.stderr);
  });

  test('Higgsfield takes local WAV and MP4 files, not MP3 or MOV', async (t) => {
    const e = realEnv(t);
    writeAudio(e.cwd, 'voice.wav', wavBytes(3));
    writeAudio(e.cwd, 'voice.mp3', mp3Bytes(3));
    writeClip(e.cwd, 'move.mp4', 5);
    writeVideo(e.cwd, 'move.mov', movBytes({ seconds: 5 }));
    for (const [flags, refused] of [[['--ref-audio', 'voice.wav'], []], [['--ref-video', 'move.mp4'], []],
      [['--ref-audio', 'voice.mp3'], ['higgsfield']], [['--ref-video', 'move.mov'], ['higgsfield']]]) {
      const r = await quote(e, MODEL, ...refImageFlags(IMG('ref')), ...flags);
      assert.deepEqual(unavailableIds(r), refused, flags.join(' '));
    }
  });
});

describe('--seed on Kie and Higgsfield is for magi-2 only', () => {
  for (const provider of ['kie', 'higgsfield']) {
    test(`${provider} takes it for magi-2 and still refuses it for every other model`, async (t) => {
      const e = realEnv(t);
      const mine = await quote(e, MODEL, '--seed', '7');
      assert.equal(mine.code, 0, mine.stdout + mine.stderr);
      assert.ok(providersOf(mine).includes(provider));
      for (const [id, m] of Object.entries(realCatalog.models)) {
        if (id === MODEL || !m.providers[provider]) continue;
        const r = await quote(e, id, '--seed', '7');
        assert.ok(!providersOf(r).includes(provider), id);
        assert.match(r.json.unavailable.find((u) => u.provider === provider)?.reason ?? '', /--seed/, id);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// prices

const kieDescription = (mode) => `MAGI-2, ${mode.replaceAll('-', ' ')}, 1080p`;
const kieRows = (usd = {}) => fixture('kie', 'price-list-magi-2').records
  .map((r) => {
    const mode = MODES.find((m) => r.modelDescription === kieDescription(m));
    return usd[mode] === undefined ? r : { ...r, usdPrice: String(usd[mode]), creditPrice: String(usd[mode] / 0.005) };
  });
const priceRows = () => realCatalog.prices.entries.filter((e) => e.model === MODEL);

/** Real models.json, frame-sizes.json and prices.json, the MAGI-2 rows set to RATE. Made once. */
let pinned;
function pinnedDir() {
  if (pinned) return pinned;
  const prices = structuredClone(realCatalog.prices);
  const mine = prices.entries.filter((e) => e.model === MODEL);
  assert.ok(mine.length, `data/prices.json has ${MODEL} rows`);
  for (const e of mine) e.pricing.usd = RATE[e.provider];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-magi-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(REAL_DATA_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(prices));
  pinned = dir + path.sep;
  return pinned;
}

describe('data/prices.json: magi-2', () => {
  test('rows from exactly the five providers, per second, each with a source URL and a date', () => {
    const rows = priceRows();
    assert.deepEqual(sorted(new Set(rows.map((e) => e.provider))), FIVE);
    for (const e of rows) {
      const label = `${e.provider} ${e.mode} ${JSON.stringify(e.when)}`;
      assert.equal(e.pricing.type, 'perSecond', label);
      assert.match(e.sourceUrl ?? '', /^https:\/\/\S+$/, label);
      assert.ok(e.verifiedOn >= DATED, `${label}: verifiedOn ${e.verifiedOn}`);
    }
  });

  const CASES = [...MODES.map((mode) => [mode, mode, {}]),
    ['reference-to-video with a reference video', 'reference-to-video', { 'ref-video': [VID('a')] }]];
  const FLAGS = { 'text-to-video': {}, 'image-to-video': { image: IMG('first'), aspect: '16:9' },
    'reference-to-video': { 'ref-image': [IMG('ref')] } };
  for (const [name, mode, extra] of CASES) {
    test(`${name}: each provider has a row at its rate; Kie's names the row for the mode`, () => {
      const request = canonical({ ...FLAGS[mode], ...extra });
      assert.equal(request.mode, mode);
      for (const provider of FIVE) {
        const { usd, entry } = bundledPrice(realCatalog, provider, request, new Date(NOW));
        assert.ok(usd > 0, `${provider} has a price`);
        if (entry.verifiedOn === DATED) approx(entry.pricing.usd, RATE[provider], 1e-9, `${provider}: ${entry.pricing.usd}`);
        if (provider !== 'kie') continue;
        assert.equal(entry.mode, mode);
        assert.equal(entry.live?.kieDescription, kieDescription(mode));
      }
    });
  }

  test('Higgsfield\'s rows hold the regular price, and say what the discount is', () => {
    const rows = priceRows().filter((e) => e.provider === 'higgsfield');
    assert.ok(rows.length);
    for (const e of rows.filter((x) => x.verifiedOn === DATED)) assert.match(e.notes ?? '', /\$0\.04|50% off/);
  });
});

describe('quotes on those prices', () => {
  const FIVE_SECONDS = { kie: 0.44, wavespeed: 0.4, fal: 0.5, higgsfield: 0.4, krea: 0.5 };
  const env = (t) => createEnvironment(t, { dataDir: pinnedDir(), now: NOW });
  const costs = async (e, want, flags) => {
    const r = await quote(e, MODEL, ...flags);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(providersOf(r), sorted(Object.keys(want)), flags.join(' '));
    for (const [p, usd] of Object.entries(want)) approx(usdBy(r)[p], usd, 1e-9, `${flags.join(' ')} ${p}: ${usdBy(r)[p]}, not ${usd}`);
  };

  for (const [name, flags] of [
    ['text-to-video', []],
    ['without audio', ['--no-audio']],
    ['image-to-video', [...MODE_FLAGS['image-to-video'], '--aspect', '9:16']],
    ['reference images', refImageFlags(IMG('a'), IMG('b'), IMG('c'))],
    ['a reference video of known length', [...refVideoFlags(VID('a')), '--input-seconds', '6']],
    ['a reference video of unknown length', refVideoFlags(VID('a'))],
  ]) {
    test(`5 s, ${name}: the same five prices`, async (t) => {
      await costs(env(t), FIVE_SECONDS, flags);
    });
  }

  test('a local reference video adds nothing either', async (t) => {
    const e = env(t);
    writeClip(e.cwd, 'six.mp4', 6);
    await costs(e, FIVE_SECONDS, ['--ref-video', 'six.mp4']);
  });

  test('30 s costs six times 5 s', async (t) => {
    await costs(env(t), Object.fromEntries(Object.entries(FIVE_SECONDS).map(([p, usd]) => [p, usd * 6])), ['--duration', '30']);
  });
});

describe('Kie\'s live price and `prices --check` read the row of the mode', () => {
  const OWN = { 'text-to-video': 0.11, 'image-to-video': 0.22, 'reference-to-video': 0.33 };

  for (const [name, mode, flags] of [
    ['text-to-video', 'text-to-video', []],
    ['image-to-video', 'image-to-video', ['--image', IMG('first')]],
    ['reference-to-video', 'reference-to-video', refImageFlags(IMG('ref'))],
    ['a reference video', 'reference-to-video', refVideoFlags(VID('a'))],
  ]) {
    test(`quote, ${name}: 5 s at the rate of the ${mode} row`, async (t) => {
      const e = createEnvironment(t, { dataDir: REAL_DATA_DIR, now: NOW, env: keysFor('kie'), routes: kieRoutes(kieRows(OWN)) });
      const r = await quote(e, MODEL, ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const { kie } = quoteBy(r);
      assert.equal(kie?.source, 'live');
      approx(kie.usd, OWN[mode] * 5);
      assert.equal(listCalls(e.calls).length, 1);
    });
  }

  const check = async (t, list) => {
    const e = createEnvironment(t, { dataDir: pinnedDir(), now: NOW, routes: kieRoutes(list) });
    const r = await e.run(['prices', MODEL, '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.length, listCalls(e.calls).length, 'only the Kie list is read');
    for (const x of r.json.results.filter((y) => y.provider !== 'kie')) assert.equal(x.status, 'unchecked', x.provider);
    const kie = r.json.results.filter((x) => x.provider === 'kie');
    assert.deepEqual(sorted(new Set(kie.map((x) => x.mode))), sorted(MODES));
    return kie;
  };

  test('the recorded list gives "same" for every Kie row', async (t) => {
    for (const x of await check(t, kieRows())) assert.equal(x.status, 'same', `${x.mode}: ${x.reason}`);
  });

  for (const moved of MODES) {
    test(`a moved ${moved} row changes only the ${moved} price`, async (t) => {
      for (const x of await check(t, kieRows({ [moved]: 0.5 }))) {
        assert.equal(x.status, x.mode === moved ? 'changed' : 'same', `${x.mode} ${JSON.stringify(x.when)}: ${x.reason}`);
        if (x.mode === moved) approx(x.liveUsd, 0.5);
      }
    });
  }
});

describe('Higgsfield\'s live estimate', () => {
  const API = 'https://api.higgsfield.ai/estimate/sand/magi-2';
  const PLAIN = { prompt: PROMPT, resolution: '1080p', duration: 8, aspect_ratio: '9:16', generate_audio: true };

  async function estimate(flags, mode) {
    const fake = createFakeFetch([{ method: 'POST', url: `${API}/${mode}`, ...higgsfieldEstimate(0.64) }]);
    const ctx = { key: KEYS.HIGGSFIELD_API_KEY, fetch: fake.fetch, memo: new Map(), now: () => new Date(NOW), sleep: async () => {} };
    const request = canonical({ duration: '8', aspect: '9:16', ...flags });
    const live = await ADAPTERS.higgsfield.livePrice(request, ctx, { entry: magi().providers.higgsfield });
    fake.assertClean();
    assert.deepEqual(live, { usd: 0.64, unit: 'request' });
    assert.deepEqual(fake.calls.map((c) => [c.method, c.url]), [['POST', `${API}/${mode}`]]);
    return fake.calls[0].body;
  }

  test('text-to-video is asked on its own estimate address', async () => {
    assert.deepEqual(await estimate({}, 'text-to-video'), PLAIN);
  });

  test('image-to-video is asked as text-to-video, without the images', async () => {
    assert.deepEqual(await estimate({ image: IMG('first'), 'last-image': IMG('last') }, 'text-to-video'), PLAIN);
  });

  test('reference-to-video is asked on the reference address, with stand-ins for the files', async () => {
    const body = await estimate({ 'ref-image': [IMG('ref')], 'ref-video': [VID('move')], 'ref-audio': [AUD('voice')] },
      'reference-to-video');
    const { image_urls: images, video_urls: videos, audio_urls: audio, ...rest } = body;
    assert.deepEqual(rest, PLAIN);
    for (const list of [images, videos, audio]) {
      assert.equal(list?.length, 1);
      assert.equal(new URL(list[0]).hostname, 'example.com');
    }
  });

  test('quote shows the estimate, and asks none for an image-to-video request Higgsfield can\'t take', async (t) => {
    const e = createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor('higgsfield'),
      routes: routesFor({ higgsfield: { live: higgsfieldEstimate(0.21) } }) });
    const estimates = () => e.calls.filter((c) => c.url.includes('/estimate/')).map((c) => c.url);
    const without = await quote(e, MODEL, '--image', IMG('first'));
    assert.ok(unavailableIds(without).includes('higgsfield'));
    assert.deepEqual(estimates(), []);
    const r = await quote(e, MODEL);
    assert.equal(quoteBy(r).higgsfield?.source, 'live', r.stdout + r.stderr);
    approx(quoteBy(r).higgsfield.usd, 0.21);
    assert.deepEqual(estimates(), [`${API}/text-to-video`]);
  });
});

// ---------------------------------------------------------------------------------------------
// docs

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('the docs cover magi-2', () => {
  for (const file of ['README.md', 'docs/providers.md', 'docs/video-inputs.md', 'skills/cheapgen/SKILL.md']) {
    test(file, () => {
      assert.match(read(file), /magi[- ]2/i);
    });
  }

  for (const file of ['README.md', 'docs/providers.md']) {
    test(`${file} says it hasn't been run`, () => {
      // One sentence, so that what is said about another model or provider can't stand in.
      const sentences = read(file).replace(/\s+/g, ' ').split(/(?<=\.) /);
      assert.ok(sentences.some((s) => /MAGI-2.*(haven't|hasn't|not)( yet)? been run/.test(s)));
    });
  }

  test('the video price image has its 1080p row, priced on all five', async () => {
    const { rows } = await priceGrid();
    const mine = rows.filter((r) => r.model === MODEL);
    assert.deepEqual(mine.map((r) => r.option), ['1080p']);
    assert.deepEqual(sorted(Object.keys(mine[0].prices)), FIVE);
    assert.match(read('docs/images/cheapest-video.svg'), />magi-2</);
  });
});
