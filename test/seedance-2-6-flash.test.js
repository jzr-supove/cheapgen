// Seedance 2.6 Flash: its catalog entry, what each of its six providers is sent, its resolutions
// and limits, and the docs that have to mention it. Runs on the REAL data/ files with faked
// providers; nothing touches the network or spends credits. Its prices are covered by
// test/kie-seedance-prices.test.js.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PROMPT } from './helpers/harness.js';
import { quote, unavailableIds } from './helpers/image-edit.js';
import { IMG, AUD, refImageFlags, refAudioFlags, dryOk } from './helpers/video-inputs.js';
import { refuse, accept } from './helpers/video-files.js';
import { realCatalog, realEnv, VID, refVideoFlags, providersOf } from './helpers/video-providers.js';

const MODEL = 'seedance-2.6-flash';
const BASE = 'seedance-2.6';
const SIX = ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'];
// fal nests the tier under the model's path; the others write it into the name.
const IDS = {
  kie: 'bytedance/seedance-2-6-flash',
  replicate: 'bytedance/seedance-2.6-flash',
  wavespeed: 'bytedance/seedance-2.6-flash',
  fal: 'bytedance/seedance-2.6/flash',
  openrouter: 'bytedance/seedance-2.6-flash',
  krea: 'bytedance/seedance-2-6-flash',
};
const flash = () => {
  const m = realCatalog.models[MODEL];
  assert.ok(m, `data/models.json has ${MODEL}`);
  return m;
};

describe('data/models.json: seedance-2.6-flash', () => {
  test('comes right before seedance-2.6, as 2.5 Flash does before 2.5', () => {
    const ids = Object.keys(realCatalog.models);
    assert.equal(ids[ids.indexOf(BASE) - 1], MODEL);
  });

  test('seedance-2.6\'s modes, durations and ratios, the reference limits of 2.5 Flash, and no 4k', () => {
    const { providers, ...own } = flash();
    const { providers: _, ...base } = realCatalog.models[BASE];
    assert.deepEqual(own, { ...base, references: realCatalog.models['seedance-2.5-flash'].references, resolutions: ['720p', '1080p'] });
    assert.equal(own.references.maxImages, 10);
    assert.equal(own.references.maxVideos, 5);
    assert.equal(own.references.maxAudio, 5);
  });

  test('sold by Kie (listed first), Replicate, WaveSpeed, fal, OpenRouter and Krea, not Higgsfield', () => {
    const ids = Object.keys(flash().providers);
    assert.equal(ids[0], 'kie');
    assert.deepEqual([...ids].sort(), SIX);
  });

  test('each entry is its seedance-2.6 entry with the new id; Replicate sells every resolution', () => {
    for (const p of SIX) {
      const { resolutions, ...base } = realCatalog.models[BASE].providers[p];
      assert.deepEqual(flash().providers[p], { ...base, id: IDS[p] }, p);
    }
  });
});

const FAL = 'https://queue.fal.run/bytedance/seedance-2.6/flash';
const WAVESPEED = 'https://api.wavespeed.ai/api/v3/bytedance/seedance-2.6-flash';
const same = (url, modes) => Object.fromEntries(modes.map((m) => [m, url]));
const MAKES = ['text-to-video', 'image-to-video', 'reference-to-video'];
const ALL = [...MAKES, 'video-edit', 'video-extend'];
const ENDPOINTS = {
  kie: same('https://api.kie.ai/api/v1/jobs/createTask', ALL),
  replicate: same('https://api.replicate.com/v1/models/bytedance/seedance-2.6-flash/predictions', MAKES),
  wavespeed: Object.fromEntries(ALL.map((m) => [m, `${WAVESPEED}/${m}`])),
  fal: { 'text-to-video': `${FAL}/text-to-video`, 'image-to-video': `${FAL}/image-to-video`,
    ...same(`${FAL}/reference-to-video`, ['reference-to-video', 'video-edit', 'video-extend']) },
  openrouter: same('https://openrouter.ai/api/v1/videos', MAKES),
  krea: same('https://api.krea.ai/generate/video/bytedance/seedance-2-6-flash', MAKES),
};
const MODE_FLAGS = {
  'text-to-video': [],
  'image-to-video': ['--image', IMG('first'), '--last-image', IMG('last'), '--aspect', '16:9'],
  'reference-to-video': [...refImageFlags(IMG('ref')), ...refAudioFlags(AUD('voice')), ...refVideoFlags(VID('a')),
    '--input-seconds', '5'],
  'video-edit': ['--edit-video', VID('a'), '--input-seconds', '8'],
  'video-extend': ['--extend-video', VID('a'), '--input-seconds', '8', '--duration', '5'],
};

describe('each provider is sent the right endpoint, id and fields in every mode it offers', () => {
  for (const [provider, modes] of Object.entries(ENDPOINTS)) {
    for (const [mode, url] of Object.entries(modes)) {
      test(`${provider} ${mode}`, async (t) => {
        const e = realEnv(t, [provider]);
        const flags = MODE_FLAGS[mode];
        const got = await dryOk(e, MODEL, provider, ...flags);
        assert.equal(got.url, url);
        const { model, ...body } = got.body;
        // Kie and OpenRouter name the model in the body, the others in the URL checked above.
        if (provider === 'kie' || provider === 'openrouter') assert.equal(model, IDS[provider]);
        const { model: _, ...base } = (await dryOk(e, BASE, provider, ...flags)).body;
        assert.deepEqual(body, base, 'the fields of the same seedance-2.6 request');
        const hd = await dryOk(e, MODEL, provider, ...flags, '--res', '1080p');
        assert.match(JSON.stringify(hd.body), /1080p|1920/, '1080p is asked for');
      });
    }
  }

  for (const provider of ['replicate', 'openrouter', 'krea']) {
    test(`${provider} neither edits nor extends`, async (t) => {
      const e = realEnv(t, [provider]);
      for (const mode of ['video-edit', 'video-extend']) {
        const r = await e.run(['run', MODEL, '--prompt', PROMPT, '--json', '--dry-run', '--provider', provider, ...MODE_FLAGS[mode]]);
        assert.equal(r.code, 3, r.stdout + r.stderr);
        assert.ok(r.error.message.includes(mode), r.error.message);
      }
    });
  }
});

describe('resolutions and limits', () => {
  for (const res of ['720p', '1080p']) {
    test(`${res}: all six providers`, async (t) => {
      const r = await quote(realEnv(t, ['higgsfield']), MODEL, '--res', res);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(providersOf(r), SIX);
      assert.deepEqual(unavailableIds(r), []);
    });
  }

  test('480p and 4k are usage errors', async (t) => {
    const e = realEnv(t);
    for (const res of ['480p', '4k']) await refuse(e, ['quote', MODEL, '--json', '--res', res], [MODEL, res, '720p, 1080p']);
  });

  test('--duration takes 4 to 30', async (t) => {
    const e = realEnv(t);
    for (const s of ['4', '30']) await accept(e, ['quote', MODEL, '--json', '--duration', s]);
    for (const s of ['3', '31']) await refuse(e, ['quote', MODEL, '--json', '--duration', s], ['from 4 to 30']);
  });

  test('10 reference images are taken, 11 are a usage error', async (t) => {
    const e = realEnv(t);
    const images = (n) => refImageFlags(...Array.from({ length: n }, (_, i) => IMG(`r${i}`)));
    await accept(e, ['quote', MODEL, '--json', ...images(10)]);
    await refuse(e, ['quote', MODEL, '--json', ...images(11)], [MODEL, '10']);
  });
});

describe('the docs cover seedance-2.6-flash', () => {
  for (const file of ['README.md', 'docs/providers.md', 'docs/video-inputs.md', 'skills/cheapgen/SKILL.md']) {
    test(file, () => {
      assert.match(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /seedance[- ]2\.6[- ]flash/i);
    });
  }
});
