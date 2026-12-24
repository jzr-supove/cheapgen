// Seedance 2.6 (docs/features/kie-seedance-2-6/spec.md): its catalog entry, what each of its six
// providers is sent, its resolutions and durations, and the docs that have to mention it. Runs on the
// REAL data/ files with faked providers; nothing touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOOL_DEFINITIONS } from '../src/mcp/tools.js';
import { PROMPT } from './helpers/harness.js';
import { quote, unavailableIds } from './helpers/image-edit.js';
import { IMG, AUD, refImageFlags, refAudioFlags, dryOk } from './helpers/video-inputs.js';
import { refuse, accept } from './helpers/video-files.js';
import { realCatalog, realEnv, VID, refVideoFlags, providersOf } from './helpers/video-providers.js';

const MODEL = 'seedance-2.6';
const SIX = ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'];
const IDS = {
  kie: 'bytedance/seedance-2-6',
  replicate: 'bytedance/seedance-2.6',
  wavespeed: 'bytedance/seedance-2.6',
  fal: 'bytedance/seedance-2.6',
  openrouter: 'bytedance/seedance-2.6',
  krea: 'bytedance/seedance-2-6',
};
const model26 = () => {
  const m = realCatalog.models[MODEL];
  assert.ok(m, 'data/models.json has seedance-2.6');
  return m;
};

describe('data/models.json: seedance-2.6', () => {
  test('comes after seedance-2.5, with only its own Flash in between', () => {
    const ids = Object.keys(realCatalog.models);
    assert.deepEqual(ids.slice(ids.indexOf('seedance-2.5') + 1, ids.indexOf(MODEL)), ['seedance-2.6-flash']);
  });

  test('a video model with seedance-2.5\'s frame sizes, modes, limits and ratios, at 720p, 1080p and 4k for 4 to 30 s', () => {
    const { providers, ...own } = model26();
    const { providers: _, draft: _drafts, ...base } = realCatalog.models['seedance-2.5'];
    assert.deepEqual(own, { ...base, kind: 'video', frameSeries: 'seedance-2.5', resolutions: ['720p', '1080p', '4k'],
      durations: { min: 4, max: 30 } });
  });

  test('sold by Kie (listed first), Replicate, WaveSpeed, fal, OpenRouter and Krea, not Higgsfield', () => {
    const ids = Object.keys(model26().providers);
    assert.equal(ids[0], 'kie');
    assert.deepEqual([...ids].sort(), SIX);
  });

  test('each entry is its seedance-2.5 entry with the new id, except Replicate\'s resolutions and OpenRouter\'s 4k', () => {
    const { providers } = model26();
    // Only seedance-2.5 makes drafts.
    const from25 = (p) => {
      const { draft, ...entry } = realCatalog.models['seedance-2.5'].providers[p];
      return { ...entry, id: IDS[p] };
    };
    for (const p of ['wavespeed', 'fal', 'krea']) assert.deepEqual(providers[p], from25(p), p);
    assert.deepEqual(providers.replicate, { ...from25('replicate'), resolutions: ['720p', '4k'] });
    const { resolutions, ...openrouter } = from25('openrouter');
    assert.deepEqual(providers.openrouter, openrouter);
  });
});

// ---------------------------------------------------------------------------------------------
// requests

const KIE_URL = 'https://api.kie.ai/api/v1/jobs/createTask';
const FAL = 'https://queue.fal.run/bytedance/seedance-2.6';
const WAVESPEED = 'https://api.wavespeed.ai/api/v3/bytedance/seedance-2.6';
const REPLICATE = 'https://api.replicate.com/v1/models/bytedance/seedance-2.6/predictions';
const all = (url) => ({ 'text-to-video': url, 'image-to-video': url, 'reference-to-video': url });
const ENDPOINTS = {
  kie: { ...all(KIE_URL), 'video-edit': KIE_URL, 'video-extend': KIE_URL },
  replicate: all(REPLICATE),
  wavespeed: Object.fromEntries(['text-to-video', 'image-to-video', 'reference-to-video', 'video-edit', 'video-extend']
    .map((mode) => [mode, `${WAVESPEED}/${mode}`])),
  fal: { 'text-to-video': `${FAL}/text-to-video`, 'image-to-video': `${FAL}/image-to-video`,
    'reference-to-video': `${FAL}/reference-to-video`, 'video-edit': `${FAL}/reference-to-video`,
    'video-extend': `${FAL}/reference-to-video` },
  openrouter: all('https://openrouter.ai/api/v1/videos'),
  krea: all('https://api.krea.ai/generate/video/bytedance/seedance-2-6'),
};
const MODE_FLAGS = {
  'text-to-video': [],
  'image-to-video': ['--image', IMG('first'), '--last-image', IMG('last'), '--aspect', '16:9'],
  'reference-to-video': [...refImageFlags(IMG('ref')), ...refAudioFlags(AUD('voice')), ...refVideoFlags(VID('a')),
    '--input-seconds', '5'],
  'video-edit': ['--edit-video', VID('a'), '--input-seconds', '8'],
  'video-extend': ['--extend-video', VID('a'), '--input-seconds', '8', '--duration', '5'],
};
/** A seedance-2.5 request with the ids of 2.6 written in. */
const as26 = (body) => JSON.parse(JSON.stringify(body).replaceAll('seedance-2.5', 'seedance-2.6').replaceAll('seedance-2-5', 'seedance-2-6'));

describe('each provider is sent the right endpoint, id and fields in every mode it offers', () => {
  for (const [provider, modes] of Object.entries(ENDPOINTS)) {
    for (const [mode, url] of Object.entries(modes)) {
      test(`${provider} ${mode}`, async (t) => {
        const e = realEnv(t, [provider]);
        const flags = MODE_FLAGS[mode];
        for (const settings of [[], ['--res', provider === 'replicate' ? '4k' : '1080p', '--no-audio']]) {
          const got = await dryOk(e, MODEL, provider, ...flags, ...settings);
          assert.equal(got.url, url);
          // Kie and OpenRouter name the model in the body, the others in the URL checked above.
          if (provider === 'kie' || provider === 'openrouter') assert.equal(got.body.model, IDS[provider]);
          const base = await dryOk(e, 'seedance-2.5', provider, ...flags, ...settings);
          assert.deepEqual(got.body, as26(base.body), 'the fields of the same seedance-2.5 request');
        }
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

// ---------------------------------------------------------------------------------------------
// resolutions and durations

describe('resolutions', () => {
  test('480p is a usage error', async (t) => {
    const e = realEnv(t);
    await refuse(e, ['quote', MODEL, '--json', '--res', '480p'], [MODEL, '480p', '720p, 1080p, 4k']);
  });

  for (const [res, providers] of [['720p', SIX], ['1080p', SIX.filter((p) => p !== 'replicate')], ['4k', SIX]]) {
    test(`${res}: ${providers.join(', ')}; Higgsfield is never listed`, async (t) => {
      const e = realEnv(t, ['higgsfield']);
      const r = await quote(e, MODEL, '--res', res);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(providersOf(r), providers);
      assert.deepEqual(unavailableIds(r), res === '1080p' ? ['replicate'] : []);
    });
  }

  test('pinned to Higgsfield it is exit 3 and nothing is sent', async (t) => {
    const e = realEnv(t, ['higgsfield']);
    const r = await e.run(['run', MODEL, '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'higgsfield']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(e.calls.length, 0);
  });
});

describe('--duration takes 4 to 30', () => {
  test('4 and 30 are taken, 3 and 31 are usage errors', async (t) => {
    const e = realEnv(t);
    for (const s of ['4', '30']) await accept(e, ['quote', MODEL, '--json', '--duration', s]);
    for (const s of ['3', '31']) await refuse(e, ['quote', MODEL, '--json', '--duration', s], ['from 4 to 30']);
  });
});

// ---------------------------------------------------------------------------------------------
// docs

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('the docs cover seedance-2.6 and no longer say Kie doesn\'t sell Seedance', () => {
  const STALE = [/Kie no longer sells/i, /no longer sends (Seedance|video) requests\s+(>\s+)?to Kie/i, /--exclude kie` to Seedance/i];
  for (const file of ['README.md', 'docs/providers.md', 'docs/video-inputs.md', 'skills/cheapgen/SKILL.md']) {
    test(file, () => {
      const text = read(file);
      assert.match(text, /seedance[- ]2\.6/i);
      for (const phrase of STALE) assert.doesNotMatch(text, phrase);
    });
  }

  test('--help', async (t) => {
    const r = await realEnv(t).run(['--help']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /2\.6/);
  });

  test('the MCP tool descriptions', () => {
    assert.match(JSON.stringify(TOOL_DEFINITIONS), /2\.6/);
  });
});
