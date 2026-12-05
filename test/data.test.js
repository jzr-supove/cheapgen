// Integrity of the real data/ files (models, prices, frame sizes, per-provider request blocks,
// Kie price-list descriptions) and the CLI running on them.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, DEFAULT_DATA_DIR } from '../src/catalog.js';
import { supports, ADAPTERS } from '../src/providers/index.js';
import { bundledPrice } from '../src/pricing/index.js';
import { createEnvironment, approx } from './helpers/harness.js';

const catalog = loadCatalog(DEFAULT_DATA_DIR);
const NOW = new Date('2026-11-21T12:00:00Z');
const VIDEO = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5'];
const IMAGE = ['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite', 'nano-banana-2.1', 'nano-banana-pro', 'flux-2-pro'];

describe('data/models.json', () => {
  test('has exactly the 11 canonical models with the right kind', () => {
    assert.deepEqual(Object.keys(catalog.models).sort(), [...VIDEO, ...IMAGE].sort());
    for (const id of VIDEO) assert.equal(catalog.models[id].kind, 'video', id);
    for (const id of IMAGE) assert.equal(catalog.models[id].kind, 'image', id);
  });

  test('Replicate offers neither seedance-2.5-flash nor seedream-5.5', () => {
    assert.equal(catalog.models['seedance-2.5-flash'].providers.replicate, undefined);
    assert.equal(catalog.models['seedream-5.5'].providers.replicate, undefined);
  });

  test('every other model is offered by the four original providers, and only seedance-2.0, seedance-2.5 and seedream-5-pro by Higgsfield', () => {
    for (const id of [...VIDEO, ...IMAGE]) {
      if (id === 'seedance-2.5-flash' || id === 'seedream-5.5') continue;
      const offered = Object.keys(catalog.models[id].providers).filter((p) => p !== 'higgsfield').sort();
      assert.deepEqual(offered, ['fal', 'kie', 'replicate', 'wavespeed'], id);
    }
    const onHiggsfield = Object.entries(catalog.models).filter(([, m]) => m.providers.higgsfield).map(([id]) => id);
    assert.deepEqual(onHiggsfield.sort(), ['seedance-2.0', 'seedance-2.5', 'seedream-5-pro']);
  });

  test('Higgsfield offers seedance-2.0 as bytedance/seedance-2.0 with explicit modes, no auto duration and no i2v aspect ratio', () => {
    assert.deepEqual(catalog.models['seedance-2.0'].providers.higgsfield, {
      id: 'bytedance/seedance-2.0',
      modes: { 'text-to-video': 'text-to-video', 'image-to-video': 'image-to-video', 'reference-to-video': 'reference-to-video' },
      autoDuration: false,
      request: { imageToVideoAspect: null },
      // Higgsfield publishes no price for its reference endpoint.
      unpriced: ['reference-to-video'],
    });
  });

  test('Higgsfield offers seedance-2.5 as bytedance/seedance-2.5 up to 1080p only, with no auto duration and no i2v aspect ratio', () => {
    assert.deepEqual(catalog.models['seedance-2.5'].providers.higgsfield, {
      id: 'bytedance/seedance-2.5',
      modes: { 'text-to-video': 'text-to-video', 'image-to-video': 'image-to-video', 'reference-to-video': 'reference-to-video' },
      resolutions: ['480p', '720p', '1080p'],
      autoDuration: false,
      request: { imageToVideoAspect: null },
      references: { audioAlone: true },
      unpriced: ['reference-to-video'],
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
    assert.equal(supports(catalog, 'kie', { ...base, resolution: '4k' }).ok, true);
  });

  test('Higgsfield offers seedream-5-pro at the full endpoint, with the size sent as a lower-case resolution', () => {
    assert.deepEqual(catalog.models['seedream-5-pro'].providers.higgsfield, {
      id: 'bytedance/seedream/v5.0/pro/text-to-image',
      modes: { 'text-to-image': '' },
      request: { size: { field: 'resolution', values: { '1K': '1k', '2K': '2k' } } },
    });
  });

  test('durations run from 4 s; 15 s max for the 2.0 family and 30 s for the 2.5 family', () => {
    for (const id of ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0']) {
      assert.deepEqual(catalog.models[id].durations, { min: 4, max: 15 }, id);
    }
    for (const id of ['seedance-2.5-flash', 'seedance-2.5']) {
      assert.deepEqual(catalog.models[id].durations, { min: 4, max: 30 }, id);
    }
  });

  test('video resolutions are 480p, 720p and 1080p, plus 4k only where ByteDance makes it natively', () => {
    const NATIVE_4K = new Set(['seedance-2.0', 'seedance-2.5']);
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
  test('every entry has an https sourceUrl and a YYYY-MM-DD verifiedOn that is not in the future', () => {
    assert.ok(catalog.prices.entries.length > 0);
    for (const e of catalog.prices.entries) {
      const label = `${e.provider} ${e.model} ${JSON.stringify(e.when)}`;
      assert.match(e.sourceUrl ?? '', /^https:\/\/\S+$/, label);
      assert.match(e.verifiedOn ?? '', /^\d{4}-\d{2}-\d{2}$/, label);
      assert.ok(Date.parse(`${e.verifiedOn}T00:00:00Z`) <= Date.now(), `${label}: verifiedOn is in the future`);
    }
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
  // The one exception is a mode the catalog marks as having no published price.
  test('every provider/model/mode/resolution-or-size/aspect that supports() accepts has a numeric bundled price', () => {
    let checked = 0;
    const missing = [];
    const unpriced = [];
    const oneReference = { refImages: [{ source: 'https://example.com/reference.png', isLocal: false }], refAudio: [] };
    for (const [model, m] of Object.entries(catalog.models)) {
      for (const providerId of Object.keys(ADAPTERS)) {
        const options = m.kind === 'video' ? m.resolutions : m.sizes;
        for (const mode of m.modes) for (const option of options) for (const aspectRatio of m.aspectRatios) {
          const request = m.kind === 'video'
            ? { model, kind: 'video', frameSeries: m.frameSeries ?? model, mode, resolution: option, aspectRatio,
              duration: 5, audio: true, count: 1, ...(mode === 'reference-to-video' ? oneReference : {}) }
            : { model, kind: 'image', frameSeries: m.frameSeries ?? model, mode, size: option, aspectRatio, count: 1 };
          if (!supports(catalog, providerId, request).ok) continue;
          checked += 1;
          const p = bundledPrice(catalog, providerId, request, NOW);
          if (m.providers[providerId].unpriced?.includes(mode)) {
            assert.equal(p.usd, null, `${providerId} ${model} ${mode} has no published price`);
            unpriced.push(`${providerId} ${model} ${mode}`);
            continue;
          }
          if (typeof p.usd !== 'number' || !Number.isFinite(p.usd) || p.usd <= 0) {
            missing.push(`${providerId} ${model} ${mode} ${option} ${aspectRatio}: ${p.reason ?? p.usd}`);
          }
        }
      }
    }
    assert.ok(checked > 500, `expected a large matrix, checked ${checked}`);
    assert.deepEqual(missing, []);
    assert.deepEqual([...new Set(unpriced)].sort(),
      ['higgsfield seedance-2.0 reference-to-video', 'higgsfield seedance-2.5 reference-to-video']);
  });
});

describe('data/prices.json: Higgsfield', () => {
  const entries = catalog.prices.entries.filter((e) => e.provider === 'higgsfield');
  const of = (model) => entries.filter((e) => e.model === model);
  const SOURCE = (path) => `https://dash.higgsfield.ai/models/${path}/llms.txt`;

  test('only seedance-2.0, seedance-2.5 and seedream-5-pro are priced', () => {
    assert.deepEqual([...new Set(entries.map((e) => e.model))].sort(), ['seedance-2.0', 'seedance-2.5', 'seedream-5-pro']);
  });

  for (const [model, perSecond] of [
    ['seedance-2.0', { '480p': 0.0804, '720p': 0.1735, '1080p': 0.4293, '4k': 0.8907 }],
    ['seedance-2.5', { '480p': 0.1177, '720p': 0.2647, '1080p': 0.6518 }],
  ]) {
    test(`${model} has one per-second entry for each resolution, for every mode, from its dashboard page`, () => {
      assert.deepEqual(of(model).map((e) => e.when.resolution).sort(), Object.keys(perSecond).sort());
      for (const e of of(model)) {
        assert.equal(e.mode, '*');
        assert.deepEqual(Object.keys(e.when), ['resolution']);
        assert.deepEqual(e.pricing, { type: 'perSecond', usd: perSecond[e.when.resolution] }, e.when.resolution);
        assert.equal(e.sourceUrl, SOURCE(`bytedance/${model}/text-to-video`));
        assert.match(e.verifiedOn, /^2026-1[12]-\d\d$/);
      }
    });
  }

  test('seedream-5-pro is $0.054 per image at 1K and $0.108 at 2K, whatever the aspect ratio', () => {
    assert.deepEqual(of('seedream-5-pro').map((e) => [e.when.size, e.pricing]).sort(),
      [['1K', { type: 'perImage', usd: 0.054 }], ['2K', { type: 'perImage', usd: 0.108 }]]);
    for (const e of of('seedream-5-pro')) {
      assert.equal(e.mode, '*');
      assert.deepEqual(Object.keys(e.when), ['size']);
      assert.equal(e.sourceUrl, SOURCE('bytedance/seedream/v5.0/pro/text-to-image'));
      assert.match(e.verifiedOn, /^2026-1[12]-\d\d$/);
    }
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
    for (const model of ['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite', 'flux-2-pro']) {
      for (const [size, byAspect] of Object.entries(catalog.frameSizes[model])) {
        for (const [aspect, [w, h]] of Object.entries(byAspect)) {
          assert.equal(w % 16, 0, `${model} ${size} ${aspect} width ${w}`);
          assert.equal(h % 16, 0, `${model} ${size} ${aspect} height ${h}`);
          if (model === 'flux-2-pro') assert.ok(w <= 2048 && h <= 2048, `${model} ${size} ${aspect}`);
        }
      }
    }
  });

  test('every video series/resolution/aspect the models offer has a frame size', () => {
    for (const [model, m] of Object.entries(catalog.models)) {
      if (m.kind !== 'video') continue;
      for (const res of m.resolutions) for (const a of m.aspectRatios) {
        assert.ok(catalog.frameSizes[m.frameSeries]?.[res]?.[a], `${model} ${res} ${a}`);
      }
    }
  });
});

describe('spot checks against the researched prices', () => {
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
  test('quote seedance-2.0-mini --res 480p --duration 5 with no keys: four bundled quotes, Kie cheapest, no network', async (t) => {
    const e = createEnvironment(t, { dataDir: DEFAULT_DATA_DIR });
    const r = await e.run(['quote', 'seedance-2.0-mini', '--res', '480p', '--duration', '5', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.quotes.length, 4);
    assert.deepEqual(r.json.quotes.map((q) => q.source), ['bundled', 'bundled', 'bundled', 'bundled']);
    assert.equal(r.json.quotes[0].provider, 'kie');
    approx(r.json.quotes[0].usd, 0.095);
    for (const q of r.json.quotes) assert.ok(typeof q.usd === 'number' && q.usd > 0, q.provider);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'kie', 'replicate', 'wavespeed']);
    assert.equal(r.calls.length, 0);
  });
});
