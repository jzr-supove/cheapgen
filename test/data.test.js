// Integrity of the real data/ files (models, prices, frame sizes, per-provider request blocks,
// Kie price-list descriptions) and the CLI running on them.
//
// data/prices.json is rewritten by the scheduled price refresh, so this file only checks its
// structure on the real data. Assertions on specific prices, price orderings and verifiedOn
// dates run on the frozen snapshot (test/fixtures/prices-snapshot.json) with the real models.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, DEFAULT_DATA_DIR } from '../src/catalog.js';
import { supports, ADAPTERS } from '../src/providers/index.js';
import { bundledPrice } from '../src/pricing/index.js';
import fs from 'node:fs';
import { createEnvironment, approx } from './helpers/harness.js';
import { SNAPSHOT_DATA_DIR, snapshotCatalog } from './helpers/snapshot.js';

const catalog = loadCatalog(DEFAULT_DATA_DIR);
const PRICES_FILE = new URL('../data/prices.json', import.meta.url);
const NOW = new Date('2026-11-21T12:00:00Z');
const VIDEO = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5',
  'seedance-2.6-flash', 'seedance-2.6', 'magi-2'];
const IMAGE = ['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite', 'seedream-5-flash', 'nano-banana-3', 'nano-banana-2.1',
  'nano-banana-pro', 'flux-2-pro'];
const NOT_ON_REPLICATE = ['seedance-2.5-flash', 'magi-2', 'seedream-5.5', 'seedream-5-flash'];
const NOT_ON_OPENROUTER = ['magi-2'];

describe('data/models.json', () => {
  test('has exactly the 16 canonical models with the right kind', () => {
    assert.deepEqual(Object.keys(catalog.models).sort(), [...VIDEO, ...IMAGE].sort());
    for (const id of VIDEO) assert.equal(catalog.models[id].kind, 'video', id);
    for (const id of IMAGE) assert.equal(catalog.models[id].kind, 'image', id);
  });

  test('Replicate offers none of seedance-2.5-flash, magi-2, seedream-5.5 and seedream-5-flash', () => {
    for (const id of NOT_ON_REPLICATE) assert.equal(catalog.models[id].providers.replicate, undefined, id);
  });

  test('every other model is offered by the four original providers, and only seedance-2.0, seedance-2.5, magi-2 and seedream-5-pro by Higgsfield; every video model also by Krea and, except magi-2, by OpenRouter; no image model by either', () => {
    for (const id of [...VIDEO, ...IMAGE]) {
      const offered = Object.keys(catalog.models[id].providers).filter((p) => p !== 'higgsfield').sort();
      const expected = VIDEO.includes(id) ? ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'] : ['fal', 'kie', 'replicate', 'wavespeed'];
      const missing = [...(NOT_ON_REPLICATE.includes(id) ? ['replicate'] : []), ...(NOT_ON_OPENROUTER.includes(id) ? ['openrouter'] : [])];
      assert.deepEqual(offered, expected.filter((p) => !missing.includes(p)), id);
    }
    const onHiggsfield = Object.entries(catalog.models).filter(([, m]) => m.providers.higgsfield).map(([id]) => id);
    assert.deepEqual(onHiggsfield.sort(), ['magi-2', 'seedance-2.0', 'seedance-2.5', 'seedream-5-pro']);
  });

  test('Higgsfield offers seedance-2.0 as bytedance/seedance-2.0 with explicit modes, no auto duration and no i2v aspect ratio', () => {
    assert.deepEqual(catalog.models['seedance-2.0'].providers.higgsfield, {
      id: 'bytedance/seedance-2.0',
      modes: { 'text-to-video': 'text-to-video', 'image-to-video': 'image-to-video', 'reference-to-video': 'reference-to-video' },
      autoDuration: false,
      request: { imageToVideoAspect: null },
    });
  });

  test('Higgsfield offers seedance-2.5 as bytedance/seedance-2.5 up to 1080p only, with no auto duration and no i2v aspect ratio', () => {
    assert.deepEqual(catalog.models['seedance-2.5'].providers.higgsfield, {
      id: 'bytedance/seedance-2.5',
      modes: { 'text-to-video': 'text-to-video', 'image-to-video': 'image-to-video', 'reference-to-video': 'reference-to-video',
        'video-edit': 'video-edit', 'video-extend': 'video-extend' },
      resolutions: ['480p', '720p', '1080p'],
      autoDuration: false,
      request: { imageToVideoAspect: null },
      references: { audioAlone: true },
      draft: { days: 7, finishId: 'bytedance/seedance-2.5/finalize-draft', idField: 'draft_id' },
    });
  });

  test('Higgsfield refuses seedance-2.5 at 4k, while another provider still takes it', () => {
    const base = { model: 'seedance-2.5', kind: 'video', mode: 'text-to-video', aspectRatio: '16:9', duration: 5, autoDuration: false };
    const refused = supports(catalog, 'higgsfield', { ...base, resolution: '4k' });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /4k/i);
    for (const resolution of ['480p', '720p', '1080p']) {
      assert.equal(supports(catalog, 'higgsfield', { ...base, resolution }).ok, true, resolution);
    }
    assert.equal(supports(catalog, 'wavespeed', { ...base, resolution: '4k' }).ok, true);
  });

  test('Higgsfield offers seedream-5-pro at the full endpoint, with the size sent as a lower-case resolution', () => {
    assert.deepEqual(catalog.models['seedream-5-pro'].providers.higgsfield, {
      id: 'bytedance/seedream/v5.0/pro/text-to-image',
      modes: { 'text-to-image': '' },
      request: { size: { field: 'resolution', values: { '1K': '1k', '2K': '2k' } } },
    });
  });

  test('durations run from 4 s; 15 s max for the 2.0 family and 30 s for 2.5, 2.6 and magi-2', () => {
    for (const id of ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0']) {
      assert.deepEqual(catalog.models[id].durations, { min: 4, max: 15 }, id);
    }
    for (const id of ['seedance-2.5-flash', 'seedance-2.5', 'seedance-2.6-flash', 'seedance-2.6', 'magi-2']) {
      assert.deepEqual(catalog.models[id].durations, { min: 4, max: 30 }, id);
    }
  });

  test('video resolutions are 480p, 720p and 1080p, plus 4k only where ByteDance makes it natively', () => {
    const NATIVE_4K = new Set(['seedance-2.0', 'seedance-2.5', 'seedance-2.6']);
    const allowedFor = (id) => new Set(['480p', '720p', '1080p', ...(NATIVE_4K.has(id) ? ['4k'] : [])]);
    for (const id of NATIVE_4K) assert.ok(catalog.models[id].resolutions.includes('4k'), `${id} lists 4k`);
    for (const id of VIDEO) {
      const allowed = allowedFor(id);
      const m = catalog.models[id];
      for (const res of m.resolutions) assert.ok(allowed.has(res), `${id}: ${res}`);
      for (const [p, e] of Object.entries(m.providers)) {
        for (const res of e.resolutions ?? []) assert.ok(allowed.has(res), `${id}/${p}: ${res}`);
      }
    }
    for (const e of catalog.prices.entries) {
      if (!VIDEO.includes(e.model)) continue;
      const allowed = allowedFor(e.model);
      // A provider may also price a resolution that one of its own variants of the model lists.
      const variantRes = Object.values(catalog.models[e.model].variants ?? {})
        .filter((v) => v.provider === e.provider).flatMap((v) => v.resolutions);
      for (const res of [e.when?.resolution ?? []].flat()) {
        assert.ok(allowed.has(res) || variantRes.includes(res), `${e.provider} ${e.model}: ${res}`);
      }
    }
    for (const [series, table] of Object.entries(catalog.frameSizes)) {
      if (!series.startsWith('seedance')) continue;
      const allowed = allowedFor(series);
      for (const res of Object.keys(table)) assert.ok(allowed.has(res), `${series}: ${res}`);
    }
  });

  test('provider-level options only narrow the model options', () => {
    for (const [id, m] of Object.entries(catalog.models)) {
      for (const [p, e] of Object.entries(m.providers)) {
        for (const r of e.resolutions ?? []) assert.ok(m.resolutions.includes(r), `${id}/${p} resolution ${r}`);
        for (const s of e.sizes ?? []) assert.ok(m.sizes.includes(s), `${id}/${p} size ${s}`);
        for (const a of e.aspectRatios ?? []) assert.ok(m.aspectRatios.includes(a), `${id}/${p} aspect ${a}`);
      }
    }
  });
});

describe('data/prices.json', () => {
  test('every Replicate row except flux-2-pro names its price tier on the model page', () => {
    const rows = catalog.prices.entries.filter((e) => e.provider === 'replicate');
    for (const e of rows) {
      const label = `${e.model} ${JSON.stringify(e.when)}`;
      if (e.model === 'flux-2-pro') { assert.equal(e.live?.replicate, undefined, label); continue; }
      const hint = e.live?.replicate;
      assert.ok(hint && typeof hint.metric === 'string' && hint.metric.length > 0, label);
      assert.ok(hint.tier && typeof hint.tier === 'object' && !Array.isArray(hint.tier), label);
      for (const v of Object.values(hint.tier)) assert.ok(v === null || typeof v === 'string', label);
      assert.equal(typeof catalog.models[e.model].providers.replicate?.id, 'string', label);
    }
    const tiers = rows.filter((e) => e.live?.replicate).map((e) => e.live.replicate.tier['model variant']);
    assert.equal(tiers.filter((t) => t !== 'video_in').length, 28);
    // With a reference video: the video_in tier, one row per model and resolution Replicate lists.
    assert.equal(tiers.filter((t) => t === 'video_in').length, 15);
    for (const e of rows.filter((r) => r.live?.replicate?.tier['model variant'] === 'video_in')) {
      assert.equal(e.when.videoInput, true, `${e.model} ${e.when.resolution}`);
    }
  });

  test('every entry has an https sourceUrl and a YYYY-MM-DD verifiedOn that is not in the future', () => {
    assert.ok(catalog.prices.entries.length > 0);
    for (const e of catalog.prices.entries) {
      const label = `${e.provider} ${e.model} ${JSON.stringify(e.when)}`;
      assert.match(e.sourceUrl ?? '', /^https:\/\/\S+$/, label);
      assert.match(e.verifiedOn ?? '', /^\d{4}-\d{2}-\d{2}$/, label);
      assert.ok(Date.parse(`${e.verifiedOn}T00:00:00Z`) <= Date.now(), `${label}: verifiedOn is in the future`);
    }
  });

  test('entry identities (provider, model, mode, when) are unique, whatever the key order of when', () => {
    const sortKeys = (x) => (x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sortKeys(x[k])])) : x);
    const seen = new Map();
    for (const e of catalog.prices.entries) {
      const id = JSON.stringify([e.provider, e.model, e.mode, sortKeys(e.when ?? {})]);
      assert.ok(!seen.has(id), `duplicate entry ${id}`);
      seen.set(id, e);
    }
    assert.ok(seen.size > 0);
  });

  test('the file is JSON.stringify(parsed, null, 2) plus a newline, so automatic rewrites stay diff-friendly', () => {
    const text = fs.readFileSync(PRICES_FILE, 'utf8');
    assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  });

  test('every Kie entry names its Kie list row in live.kieDescription', () => {
    const kie = catalog.prices.entries.filter((e) => e.provider === 'kie');
    assert.ok(kie.length > 0);
    for (const e of kie) {
      assert.equal(typeof e.live?.kieDescription, 'string', `${e.model} ${JSON.stringify(e.when)}`);
      assert.ok(e.live.kieDescription.trim().length > 0, `${e.model} ${JSON.stringify(e.when)}`);
    }
  });

  test('Kie entries that share one list row (e.g. "1/2K") carry the same bundled price', () => {
    const byRow = new Map();
    for (const e of catalog.prices.entries.filter((x) => x.provider === 'kie')) {
      const key = e.live.kieDescription;
      if (byRow.has(key)) assert.deepEqual(e.pricing, byRow.get(key).pricing, key);
      else byRow.set(key, e);
    }
  });

  test('every entry belongs to a provider that offers the model', () => {
    for (const e of catalog.prices.entries) {
      assert.ok(catalog.models[e.model]?.providers?.[e.provider], `${e.provider} ${e.model}`);
    }
  });

  // Everything a provider claims to offer must be priceable, or `quote` would show "unknown".
  test('every provider/model/mode/resolution-or-size/aspect that supports() accepts has a numeric bundled price', () => {
    let checked = 0;
    const missing = [];
    const oneReference = { refImages: [{ source: 'https://example.com/reference.png', isLocal: false }], refAudio: [] };
    const url = (name) => ({ source: `https://example.com/${name}.mp4`, isLocal: false, type: 'mp4' });
    // A reference video, and the video to edit or extend, each 8 s long (given with --input-seconds).
    const withVideo = { refImages: [], refAudio: [], refVideos: [url('reference')], videoInput: true, inputSeconds: 8 };
    const source = { sourceVideo: url('source'), videoInput: true, inputSeconds: 8 };
    const extraFor = (mode) => (mode === 'reference-to-video' ? [oneReference, withVideo]
      : mode === 'video-edit' ? [{ ...source, duration: 8 }] : mode === 'video-extend' ? [source] : [{}]);
    for (const [model, m] of Object.entries(catalog.models)) {
      for (const providerId of Object.keys(ADAPTERS)) {
        const options = m.kind === 'video' ? m.resolutions : m.sizes;
        for (const mode of m.modes) for (const option of options) for (const aspectRatio of m.aspectRatios) {
          for (const extra of m.kind === 'video' ? extraFor(mode) : [{}]) {
            const request = m.kind === 'video'
              ? { model, kind: 'video', frameSeries: m.frameSeries ?? model, mode, resolution: option, aspectRatio,
                duration: 5, audio: true, count: 1, ...extra }
              : { model, kind: 'image', frameSeries: m.frameSeries ?? model, mode, size: option, aspectRatio, count: 1 };
            if (!supports(catalog, providerId, request).ok) continue;
            checked += 1;
            const p = bundledPrice(catalog, providerId, request, NOW);
            if (typeof p.usd !== 'number' || !Number.isFinite(p.usd) || p.usd <= 0) {
              missing.push(`${providerId} ${model} ${mode}${extra.videoInput ? ' with video' : ''} ${option} ${aspectRatio}: ${p.reason ?? p.usd}`);
            }
          }
        }
      }
    }
    assert.ok(checked > 500, `expected a large matrix, checked ${checked}`);
    assert.deepEqual(missing, []);
  });

  test('no provider entry in the catalog is marked unpriced', () => {
    for (const [model, m] of Object.entries(catalog.models)) {
      for (const [providerId, entry] of Object.entries(m.providers)) {
        assert.ok(!('unpriced' in entry), `${providerId} ${model} has an unpriced field`);
      }
    }
  });
});

describe('data/prices.json: Higgsfield', () => {
  const entriesIn = (cat) => cat.prices.entries.filter((e) => e.provider === 'higgsfield');
  const entries = entriesIn(catalog);
  const of = (model, list = entries) => list.filter((e) => e.model === model);
  const SOURCE = (path) => `https://dash.higgsfield.ai/models/${path}/llms.txt`;
  // seedance-2.5's 4k rows price only the finishing of a draft; the entry's resolutions stop at 1080p.
  const VIDEO_RESOLUTIONS = {
    'seedance-2.0': ['480p', '720p', '1080p', '4k'],
    'seedance-2.5': ['480p', '720p', '1080p', '4k'],
  };
  const finishingOnly = (model, e) => model === 'seedance-2.5' && e.when.resolution === '4k';

  test('only seedance-2.0, seedance-2.5, magi-2 and seedream-5-pro are priced', () => {
    assert.deepEqual([...new Set(entries.map((e) => e.model))].sort(), ['magi-2', 'seedance-2.0', 'seedance-2.5', 'seedream-5-pro']);
  });

  const noVideo = (list) => list.filter((e) => e.mode === '*' && !e.when.videoInput);
  for (const [model, resolutions] of Object.entries(VIDEO_RESOLUTIONS)) {
    test(`${model} has one per-second entry for each resolution, for every mode, from its dashboard page`, () => {
      assert.deepEqual(noVideo(of(model)).map((e) => e.when.resolution).sort(), [...resolutions].sort());
      for (const e of noVideo(of(model))) {
        assert.equal(e.mode, '*');
        assert.deepEqual(Object.keys(e.when), ['resolution']);
        assert.equal(e.pricing.type, 'perSecond', e.when.resolution);
        if (!finishingOnly(model, e)) assert.equal(e.sourceUrl, SOURCE(`bytedance/${model}/text-to-video`));
      }
    });
  }

  test('with an input video: a reference rate per resolution on both models, edit and extend rates on seedance-2.5', () => {
    for (const [model, resolutions] of Object.entries(VIDEO_RESOLUTIONS)) {
      const ref = of(model).filter((e) => e.when.videoInput);
      assert.deepEqual(ref.map((e) => e.when.resolution).sort(), [...resolutions].sort(), model);
      for (const e of ref.filter((x) => !finishingOnly(model, x))) {
        assert.equal(e.sourceUrl, SOURCE(`bytedance/${model}/reference-to-video`));
      }
    }
    for (const mode of ['video-edit', 'video-extend']) {
      const rows = of('seedance-2.5').filter((e) => e.mode === mode);
      assert.deepEqual(rows.map((e) => e.when.resolution).sort(), ['1080p', '480p', '4k', '720p'], mode);
      for (const e of rows.filter((x) => !finishingOnly('seedance-2.5', x))) {
        assert.equal(e.sourceUrl, SOURCE(`bytedance/seedance-2.5/${mode}`));
      }
    }
    assert.equal(of('seedance-2.0').filter((e) => e.mode !== '*').length, 0);
  });

  test('seedream-5-pro has one per-image entry at 1K and one at 2K, whatever the aspect ratio', () => {
    assert.deepEqual(of('seedream-5-pro').map((e) => e.when.size).sort(), ['1K', '2K']);
    for (const e of of('seedream-5-pro')) {
      assert.equal(e.mode, '*');
      assert.deepEqual(Object.keys(e.when), ['size']);
      assert.equal(e.pricing.type, 'perImage', e.when.size);
      assert.equal(e.sourceUrl, SOURCE('bytedance/seedream/v5.0/pro/text-to-image'));
    }
  });

  // Pinned values: the frozen snapshot, not the real table (a scheduled job rewrites that).
  describe('snapshot prices', () => {
    const snap = entriesIn(snapshotCatalog);

    for (const [model, perSecond] of [
      ['seedance-2.0', { '480p': 0.0804, '720p': 0.1735, '1080p': 0.4293, '4k': 0.8907 }],
      ['seedance-2.5', { '480p': 0.1177, '720p': 0.2647, '1080p': 0.6518 }],
    ]) {
      test(`${model} is priced per second at ${Object.entries(perSecond).map(([r, v]) => `${r} $${v}`).join(', ')}`, () => {
        assert.equal(of(model, snap).length, Object.keys(perSecond).length);
        for (const e of of(model, snap)) {
          assert.deepEqual(e.pricing, { type: 'perSecond', usd: perSecond[e.when.resolution] }, e.when.resolution);
          assert.match(e.verifiedOn, /^2026-1[12]-\d\d$/);
        }
      });
    }

    test('seedream-5-pro is $0.054 per image at 1K and $0.108 at 2K', () => {
      assert.deepEqual(of('seedream-5-pro', snap).map((e) => [e.when.size, e.pricing]).sort(),
        [['1K', { type: 'perImage', usd: 0.054 }], ['2K', { type: 'perImage', usd: 0.108 }]]);
      for (const e of of('seedream-5-pro', snap)) assert.match(e.verifiedOn, /^2026-1[12]-\d\d$/);
    });
  });
});

describe('data/frame-sizes.json', () => {
  test('providers that send explicit pixels have a size for every size x aspect of the model', () => {
    let withPixels = 0;
    for (const [model, m] of Object.entries(catalog.models)) {
      for (const [p, e] of Object.entries(m.providers)) {
        if (!e.request?.size?.pixels) continue;
        withPixels += 1;
        assert.ok(['object', 'W*H'].includes(e.request.size.pixels), `${model}/${p}`);
        for (const size of e.sizes ?? m.sizes) for (const aspect of e.aspectRatios ?? m.aspectRatios) {
          const px = catalog.frameSizes[m.frameSeries ?? model]?.[size]?.[aspect];
          assert.ok(Array.isArray(px) && px.length === 2 && px.every((n) => Number.isInteger(n) && n > 0),
            `${model}/${p}: no pixel size for ${size} ${aspect}`);
        }
      }
    }
    assert.ok(withPixels >= 5, 'seedream 5.5/5-pro/5-lite and flux-2-pro send pixels to fal or WaveSpeed');
  });

  test('image pixel sizes: sides are multiples of 16 and FLUX stays within 2048 per side', () => {
    for (const model of ['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite', 'seedream-5-flash', 'flux-2-pro']) {
      for (const [size, byAspect] of Object.entries(catalog.frameSizes[model])) {
        for (const [aspect, [w, h]] of Object.entries(byAspect)) {
          assert.equal(w % 16, 0, `${model} ${size} ${aspect} width ${w}`);
          assert.equal(h % 16, 0, `${model} ${size} ${aspect} height ${h}`);
          if (model === 'flux-2-pro') assert.ok(w <= 2048 && h <= 2048, `${model} ${size} ${aspect}`);
        }
      }
    }
  });

  test('every series/resolution/aspect of a video model billed by tokens has a frame size', () => {
    const byToken = new Set(catalog.prices.entries.filter((e) => e.pricing.type === 'perToken').map((e) => e.model));
    assert.ok(byToken.size >= 7, 'every Seedance model');
    for (const [model, m] of Object.entries(catalog.models)) {
      if (m.kind !== 'video' || !byToken.has(model)) continue;
      for (const res of m.resolutions) for (const a of m.aspectRatios) {
        assert.ok(catalog.frameSizes[m.frameSeries]?.[res]?.[a], `${model} ${res} ${a}`);
      }
    }
  });
});

// The researched prices as frozen in the snapshot (v0.2.0); the real table moves with the daily refresh.
describe('spot checks against the researched prices (snapshot)', () => {
  const catalog = snapshotCatalog;
  const price = (provider, model, fields) => {
    const m = catalog.models[model];
    const request = { model, kind: m.kind, frameSeries: m.frameSeries ?? model, mode: m.modes[0], aspectRatio: '1:1',
      count: 1, ...(m.kind === 'video' ? { duration: 1, audio: true } : {}), ...fields };
    return bundledPrice(catalog, provider, request, NOW).usd;
  };

  test('Kie seedance-2.0-mini 480p is $0.019 per second', () => {
    approx(price('kie', 'seedance-2.0-mini', { resolution: '480p', aspectRatio: '16:9' }), 0.019);
    approx(price('kie', 'seedance-2.0-mini', { resolution: '480p', aspectRatio: '16:9', duration: 5 }), 0.095);
  });

  test('fal seedream-5-pro 1K 1:1 is $0.0675 (tiered on the pixels sent)', () => {
    approx(price('fal', 'seedream-5-pro', { size: '1K' }), 0.0675);
  });

  test('fal flux-2-pro is $0.03 at 1K 1:1 and $0.075 at 2K 1:1', () => {
    approx(price('fal', 'flux-2-pro', { size: '1K' }), 0.03);
    approx(price('fal', 'flux-2-pro', { size: '2K' }), 0.075);
  });

  test('Higgsfield seedance-2.0 is $0.0804, $0.1735, $0.4293 and $0.8907 per second at 480p, 720p, 1080p and 4k', () => {
    for (const mode of ['text-to-video', 'image-to-video']) {
      for (const [resolution, perSecond] of [['480p', 0.0804], ['720p', 0.1735], ['1080p', 0.4293], ['4k', 0.8907]]) {
        approx(price('higgsfield', 'seedance-2.0', { mode, resolution, aspectRatio: '16:9' }), perSecond);
        approx(price('higgsfield', 'seedance-2.0', { mode, resolution, aspectRatio: '9:16', duration: 10 }), perSecond * 10);
      }
    }
  });

  test('Higgsfield seedance-2.5 is $0.1177, $0.2647 and $0.6518 per second at 480p, 720p and 1080p', () => {
    for (const mode of ['text-to-video', 'image-to-video']) {
      for (const [resolution, perSecond] of [['480p', 0.1177], ['720p', 0.2647], ['1080p', 0.6518]]) {
        approx(price('higgsfield', 'seedance-2.5', { mode, resolution, aspectRatio: '16:9' }), perSecond);
        approx(price('higgsfield', 'seedance-2.5', { mode, resolution, aspectRatio: '9:16', duration: 10 }), perSecond * 10);
      }
    }
  });

  test('Higgsfield seedream-5-pro is $0.054 at 1K and $0.108 at 2K, the same for every aspect ratio', () => {
    for (const aspectRatio of ['1:1', '16:9', '21:9']) {
      approx(price('higgsfield', 'seedream-5-pro', { size: '1K', aspectRatio }), 0.054);
      approx(price('higgsfield', 'seedream-5-pro', { size: '2K', aspectRatio }), 0.108);
    }
  });

  test('Replicate flux-2-pro 2K is $0.075', () => {
    approx(price('replicate', 'flux-2-pro', { size: '2K' }), 0.075);
  });

  test('WaveSpeed seedance-2.0-mini is $0.048 and $0.096 per second, seedance-2.0-fast $0.08 and $0.16', () => {
    for (const mode of ['text-to-video', 'image-to-video']) {
      for (const [model, lo, hi] of [['seedance-2.0-mini', 0.048, 0.096], ['seedance-2.0-fast', 0.08, 0.16]]) {
        approx(price('wavespeed', model, { mode, resolution: '480p', aspectRatio: '16:9' }), lo);
        approx(price('wavespeed', model, { mode, resolution: '720p', aspectRatio: '16:9' }), hi);
        approx(price('wavespeed', model, { mode, resolution: '720p', aspectRatio: '9:16', duration: 5 }), hi * 5);
      }
    }
  });

  test('fal seedream-5.5 is $0.03 at 1K and 1.5K and $0.0525 at 2K, for every aspect ratio', () => {
    for (const aspectRatio of catalog.models['seedream-5.5'].aspectRatios) {
      approx(price('fal', 'seedream-5.5', { size: '1K', aspectRatio }), 0.03);
      approx(price('fal', 'seedream-5.5', { size: '1.5K', aspectRatio }), 0.03);
      approx(price('fal', 'seedream-5.5', { size: '2K', aspectRatio }), 0.0525);
    }
  });
});

describe('the real CLI on the real data', () => {
  const quote = async (t, dataDir) => {
    const e = createEnvironment(t, { dataDir });
    const r = await e.run(['quote', 'seedance-2.0-mini', '--res', '480p', '--duration', '5', '--json']);
    assert.equal(r.code, 0, r.stderr);
    return r;
  };

  test('quote seedance-2.0-mini --res 480p --duration 5 with no keys: six bundled quotes with a price, no network', async (t) => {
    const r = await quote(t, DEFAULT_DATA_DIR);
    assert.equal(r.json.quotes.length, 6);
    assert.deepEqual(r.json.quotes.map((q) => q.source), ['bundled', 'bundled', 'bundled', 'bundled', 'bundled', 'bundled']);
    for (const q of r.json.quotes) assert.ok(typeof q.usd === 'number' && q.usd > 0, q.provider);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed']);
    assert.equal(r.calls.length, 0);
  });

  test('on the snapshot prices the same quote lists Kie first, at $0.095', async (t) => {
    const r = await quote(t, SNAPSHOT_DATA_DIR);
    assert.equal(r.json.quotes[0].provider, 'kie');
    approx(r.json.quotes[0].usd, 0.095);
  });
});
