// Nano Banana 3 and Seedream 5 Flash (docs/features/nano-banana-3-seedream-5-flash/spec.md): the
// catalog entries, what each provider is sent, input limits, prices, the live price hints and the
// docs that have to list both. Runs on the REAL data/ files with faked providers.
//
// The daily refresh rewrites data/prices.json (and re-dates a row when it does), so an amount there is
// compared with the spec's only while the row still carries the spec's date.
// Arithmetic runs on a copy of the data where the rows of these two models carry the spec's amounts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEnvironment, keysFor, approx, PROMPT } from './helpers/harness.js';
import { dry, quote, inputOf, imageFlags, placeholder, IN, usdBy, quoteBy, unavailableIds } from './helpers/image-edit.js';
import { kieRoutes, row, listCalls } from './helpers/kie-price-list.js';
import { writeImage, pngBytes } from './helpers/images.js';
import { refuse } from './helpers/video-files.js';
import { REAL_DATA_DIR, realCatalog, realEnv, providersOf } from './helpers/video-providers.js';

const NANO = 'nano-banana-3';
const FLASH = 'seedream-5-flash';
const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const MODELS = {
  [NANO]: { sizes: ['1K', '2K', '4K', '8K'], providers: ['fal', 'kie', 'replicate', 'wavespeed'], maxImages: 14 },
  [FLASH]: { sizes: ['1K', '1.5K', '2K'], providers: ['fal', 'kie', 'wavespeed'], maxImages: 10 },
};
const urls = (n) => Array.from({ length: n }, (_, i) => IN(`u${i}`));
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('the catalog', () => {
  test('`models` lists 15 models, the two new image ones with their modes, sizes, ratios and providers', async (t) => {
    const r = await realEnv(t).run(['models', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.models.length, 15);
    for (const [id, want] of Object.entries(MODELS)) {
      const m = r.json.models.find((x) => x.id === id);
      assert.ok(m, `models lists ${id}`);
      assert.equal(m.kind, 'image', id);
      assert.deepEqual(m.modes, ['text-to-image', 'image-edit'], id);
      assert.deepEqual(m.sizes, want.sizes, id);
      assert.deepEqual([...m.aspectRatios].sort(), [...RATIOS].sort(), id);
      assert.deepEqual(m.providers.map((p) => p.id).sort(), want.providers, id);
    }
  });

  test('nano-banana-3 comes before nano-banana-2.1, seedream-5-flash after seedream-5-lite', () => {
    const ids = Object.keys(realCatalog.models);
    assert.equal(ids[ids.indexOf('nano-banana-2.1') - 1], NANO);
    assert.equal(ids[ids.indexOf('seedream-5-lite') + 1], FLASH);
  });

  test('seedream-5-flash has the frame sizes of seedream-5.5, all within fal\'s pixel limits', () => {
    const table = realCatalog.frameSizes[FLASH];
    assert.deepEqual(table, realCatalog.frameSizes['seedream-5.5']);
    for (const [size, byAspect] of Object.entries(table)) {
      for (const [aspect, [w, h]] of Object.entries(byAspect)) {
        assert.ok(w * h >= 921_600 && w * h <= 4_624_220, `${size} ${aspect}: ${w}x${h}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// requests

const KIE_URL = 'https://api.kie.ai/api/v1/jobs/createTask';
const REP = 'https://api.replicate.com/v1/models/google/nano-banana-3/predictions';
const WS = (p) => `https://api.wavespeed.ai/api/v3/${p}`;
const FAL = (p) => `https://queue.fal.run/${p}`;
const same = (sizes) => Object.fromEntries(sizes.map((s) => [s, s]));
const lower = (sizes) => Object.fromEntries(sizes.map((s) => [s, s.toLowerCase()]));
const nanoSizes = MODELS[NANO].sizes;
const flashSizes = MODELS[FLASH].sizes;
/** fal takes pixels for Seedream; the spec gives it the table of seedream-5.5. */
const pixels = (aspect) => Object.fromEntries(flashSizes.map((s) => {
  const [width, height] = realCatalog.frameSizes['seedream-5.5'][s][aspect];
  return [s, { width, height }];
}));

// `follow`: what an edit without --aspect carries, the first input being 900x1600 (so a ratio worked
// out from it is 9:16, not the 16:9 default). fal Seedream replaces the size with an "auto_" preset.
const ROWS = [
  { model: NANO, provider: 'kie', url: KIE_URL, editUrl: KIE_URL, id: NANO, editId: NANO,
    field: 'resolution', values: same(nanoSizes), images: 'image_input', follow: { aspect_ratio: 'auto' } },
  { model: NANO, provider: 'replicate', url: REP, editUrl: REP,
    field: 'resolution', values: same(nanoSizes), images: 'image_input', follow: { aspect_ratio: 'match_input_image' } },
  { model: NANO, provider: 'wavespeed', url: WS('google/nano-banana-3/text-to-image'), editUrl: WS('google/nano-banana-3/edit'),
    field: 'resolution', values: lower(nanoSizes), images: 'images', follow: {} },
  { model: NANO, provider: 'fal', url: FAL('google/nano-banana-3'), editUrl: FAL('google/nano-banana-3/edit'),
    field: 'resolution', values: same(nanoSizes), images: 'image_urls', follow: { aspect_ratio: 'auto' } },
  { model: FLASH, provider: 'kie', url: KIE_URL, editUrl: KIE_URL, id: 'seedream/5-flash-text-to-image',
    editId: 'seedream/5-flash-image-to-image', field: 'size', values: same(flashSizes), images: 'image_urls',
    follow: { aspect_ratio: '9:16' } },
  { model: FLASH, provider: 'wavespeed', url: WS('bytedance/seedream-v5.0-flash'), editUrl: WS('bytedance/seedream-v5.0-flash/edit'),
    field: 'resolution', values: lower(flashSizes), images: 'images', follow: {} },
  { model: FLASH, provider: 'fal', url: FAL('bytedance/seedream/v5/flash/text-to-image'),
    editUrl: FAL('bytedance/seedream/v5/flash/edit'), field: 'image_size', images: 'image_urls', pixels: true,
    editValues: { '1K': 'auto_1K', '1.5K': 'auto_1.5K', '2K': 'auto_2K' }, follow: {} },
];

describe('each provider is sent the documented request, at every size', () => {
  for (const c of ROWS) {
    const check = async (e, size, flags, url, id, expected) => {
      const r = await dry(e, c.model, c.provider, '--size', size, ...flags);
      assert.equal(r.code, 0, `${size}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.request.url, url);
      if (id) assert.equal(r.json.request.body.model, id);
      assert.deepEqual(inputOf(r), expected, size);
    };

    test(`${c.model} on ${c.provider}: text-to-image`, async (t) => {
      const e = realEnv(t, [c.provider]);
      for (const size of MODELS[c.model].sizes) {
        await check(e, size, [], c.url, c.id, { prompt: PROMPT, [c.field]: c.pixels ? pixels('16:9')[size] : c.values[size],
          ...(c.pixels ? {} : { aspect_ratio: '16:9' }) });
      }
    });

    test(`${c.model} on ${c.provider}: an edit sends the inputs in order and follows the first one`, async (t) => {
      const e = realEnv(t, [c.provider]);
      writeImage(e.cwd, 'tall.png', pngBytes(900, 1600));
      for (const size of MODELS[c.model].sizes) {
        await check(e, size, imageFlags('tall.png', IN('second')), c.editUrl, c.editId,
          { prompt: PROMPT, [c.images]: [placeholder('tall.png'), IN('second')], [c.field]: (c.editValues ?? c.values)[size],
            ...c.follow });
      }
    });
  }
});

describe('a URL as the first input and no --aspect', () => {
  test('seedream-5-flash: Kie is left out with a reason, fal and WaveSpeed take it, --aspect brings Kie back', async (t) => {
    const e = realEnv(t, ['kie']);
    const r = await quote(e, FLASH, ...imageFlags(IN('first')));
    assert.deepEqual(unavailableIds(r), ['kie']);
    assert.match(r.json.unavailable[0].reason, /--aspect/);
    assert.deepEqual(providersOf(r), ['fal', 'wavespeed']);
    const pinned = await dry(e, FLASH, 'kie', ...imageFlags(IN('first')));
    assert.equal(pinned.code, 3, pinned.stdout + pinned.stderr);
    const back = await dry(e, FLASH, 'kie', '--aspect', '4:3', ...imageFlags(IN('first')));
    assert.equal(back.code, 0, back.stdout + back.stderr);
    assert.equal(inputOf(back).aspect_ratio, '4:3');
    assert.deepEqual(inputOf(back).image_urls, [IN('first')]);
  });

  test('nano-banana-3: all four providers take it', async (t) => {
    const r = await quote(realEnv(t), NANO, ...imageFlags(IN('first')));
    assert.deepEqual(unavailableIds(r), []);
    assert.deepEqual(providersOf(r), MODELS[NANO].providers);
  });
});

describe('input image limits', () => {
  for (const [model, { maxImages }] of Object.entries(MODELS)) {
    test(`${model}: ${maxImages} are taken, ${maxImages + 1} are a usage error`, async (t) => {
      const e = realEnv(t);
      const argv = (n) => ['quote', model, '--json', '--aspect', '1:1', ...imageFlags(...urls(n))];
      await refuse(e, argv(maxImages + 1), [`at most ${maxImages} input images`]);
      const r = await e.run(argv(maxImages));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.params.inputImages, maxImages);
    });
  }

  test('nano-banana-3: fal takes 10; with 11 to 14 it is unavailable and the others are quoted', async (t) => {
    const e = realEnv(t);
    assert.deepEqual(providersOf(await quote(e, NANO, ...imageFlags(...urls(10)))), MODELS[NANO].providers);
    for (const n of [11, 14]) {
      const r = await quote(e, NANO, ...imageFlags(...urls(n)));
      assert.deepEqual(unavailableIds(r), ['fal'], `${n} inputs`);
      assert.deepEqual(providersOf(r), ['kie', 'replicate', 'wavespeed'], `${n} inputs`);
    }
  });

  test('seedream-5-flash: every provider takes all 10', async (t) => {
    const r = await quote(realEnv(t), FLASH, '--aspect', '1:1', ...imageFlags(...urls(10)));
    assert.deepEqual(unavailableIds(r), []);
    assert.deepEqual(providersOf(r), MODELS[FLASH].providers);
  });
});

describe('--seed', () => {
  test('nano-banana-3: only fal is quoted and sent the seed, generating and editing', async (t) => {
    const e = realEnv(t, ['fal']);
    for (const flags of [[], imageFlags(IN('a'))]) {
      const q = await quote(e, NANO, '--seed', '42', ...flags);
      assert.deepEqual(unavailableIds(q), ['kie', 'replicate', 'wavespeed']);
      assert.deepEqual(providersOf(q), ['fal']);
      for (const u of q.json.unavailable) assert.match(u.reason, /--seed/, u.provider);
      const r = await dry(e, NANO, 'fal', '--seed', '42', ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(inputOf(r).seed, 42);
    }
  });

  test('seedream-5-flash: no provider takes it', async (t) => {
    const e = realEnv(t, ['kie', 'wavespeed', 'fal']);
    const q = await quote(e, FLASH, '--seed', '7');
    assert.deepEqual(unavailableIds(q), MODELS[FLASH].providers);
    assert.deepEqual(providersOf(q), []);
    for (const u of q.json.unavailable) assert.match(u.reason, /--seed/, u.provider);
    const r = await e.run(['run', FLASH, '--prompt', PROMPT, '--seed', '7', '--dry-run', '--json']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /--seed/);
  });
});

describe('--size 8K is for nano-banana-3 alone', () => {
  const refused = (models) => async (t) => {
    const e = realEnv(t);
    for (const model of models) await refuse(e, ['quote', model, '--json', '--size', '8K'], [model, 'size 8K']);
  };
  test('refused by the other image models', refused(['seedream-5.5', 'seedream-5-pro', 'seedream-5-lite',
    'nano-banana-2.1', 'nano-banana-pro', 'flux-2-pro']));
  test('refused by seedream-5-flash', refused([FLASH]));
});

// ---------------------------------------------------------------------------------------------
// prices

/** The date of the spec's prices. */
const DATED = '2026-12-22';
/** USD per output image from the spec, in the order of the model's sizes. */
const PRICES = {
  [NANO]: { kie: [0.02, 0.03, 0.045, 0.09], replicate: [0.0336, 0.0504, 0.1134, 0.3402],
    wavespeed: [0.036, 0.054, 0.108, 0.315], fal: [0.04, 0.059, 0.134, 0.401] },
  [FLASH]: { kie: [0.0162, 0.0162, 0.0162], wavespeed: [0.0243, 0.0243, 0.0243], fal: [0.027, 0.027, 0.027] },
};
const inputFee = (model, provider) => (model === NANO && provider === 'wavespeed' ? 0.0018 : 0);
const rowsOf = (model, provider) => realCatalog.prices.entries.filter((e) => e.model === model && e.provider === provider);
/** seedream-5-flash is one row for every size on WaveSpeed and fal, and one per size on Kie. */
const whensOf = (model, provider) => (model === FLASH && provider !== 'kie' ? [{}]
  : MODELS[model].sizes.map((size) => ({ size })));
const byJson = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
const HOSTS = { kie: 'kie.ai', replicate: 'replicate.com', wavespeed: 'wavespeed.ai', fal: 'fal.ai' };

function liveHints(model, provider, size) {
  if (provider === 'kie') {
    return model === NANO ? { kieDescription: `${NANO}, ${size}`, kieEditDescription: `${NANO}, ${size}` }
      : { kieDescription: `seedream 5 Flash, Text to image, ${size}`,
        kieEditDescription: `seedream 5 Flash, Image to image, ${size}` };
  }
  if (provider === 'replicate') return { replicate: { tier: { 'target resolution': size }, metric: 'image_output_count' } };
  if (provider === 'fal' && model === NANO && size !== '1K') return { falUnitPrice: false };
  return undefined;
}

describe('data/prices.json', () => {
  test('rows only for the providers that sell each model', () => {
    for (const [model, { providers }] of Object.entries(MODELS)) {
      const priced = realCatalog.prices.entries.filter((e) => e.model === model).map((e) => e.provider);
      assert.deepEqual([...new Set(priced)].sort(), providers, model);
    }
  });

  for (const [model, { providers }] of Object.entries(MODELS)) {
    for (const provider of providers) {
      test(`${model} on ${provider}: the rows, their billing, live hints and source`, () => {
        const rows = rowsOf(model, provider);
        assert.deepEqual(rows.map((e) => e.when).sort(byJson), whensOf(model, provider).sort(byJson));
        for (const e of rows) {
          const label = JSON.stringify(e.when);
          assert.equal(e.mode, '*', label);
          assert.equal(e.pricing.type, 'perImage', label);
          assert.ok(e.pricing.usd > 0, label);
          assert.ok(e.verifiedOn >= DATED, `${label}: verifiedOn ${e.verifiedOn}`);
          if (e.verifiedOn === DATED) {
            approx(e.pricing.usd, PRICES[model][provider][Math.max(0, MODELS[model].sizes.indexOf(e.when.size))], 1e-9, label);
            approx(e.pricing.inputFee?.usdPerImage ?? 0, inputFee(model, provider), 1e-9, label);
          }
          const host = new URL(e.sourceUrl).hostname;
          assert.ok(host === HOSTS[provider] || host.endsWith(`.${HOSTS[provider]}`), `${label}: ${e.sourceUrl}`);
          assert.deepEqual(e.live, liveHints(model, provider, e.when.size), label);
          if (inputFee(model, provider)) {
            assert.ok(e.pricing.inputFee?.usdPerImage > 0, label);
            assert.ok(!e.pricing.inputFee.free, `${label}: no free input image`);
          } else assert.equal(e.pricing.inputFee, undefined, label);
          if (provider === 'wavespeed') assert.match(e.notes ?? '', /list price/i, label);
          if (provider === 'fal' && model === NANO) {
            assert.match(e.notes ?? '', /token/i, label);
            assert.match(e.notes ?? '', /estimat/i, label);
          }
        }
      });
    }
  }
});

/** The real data with the spec's amounts in the rows of the two models, so a refresh can't change the result. */
function specDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-new-images-')) + path.sep;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(REAL_DATA_DIR, f), path.join(dir, f));
  const prices = JSON.parse(fs.readFileSync(path.join(REAL_DATA_DIR, 'prices.json'), 'utf8'));
  for (const e of prices.entries.filter((x) => PRICES[x.model])) {
    const i = e.when.size === undefined ? 0 : MODELS[e.model].sizes.indexOf(e.when.size);
    e.pricing.usd = PRICES[e.model][e.provider]?.[i];
    const fee = inputFee(e.model, e.provider);
    if (fee && e.pricing.inputFee) e.pricing.inputFee.usdPerImage = fee;
  }
  fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(prices));
  return dir;
}

describe('quotes on the spec\'s prices: WaveSpeed\'s input fee included, Kie cheapest at every size', () => {
  for (const [model, { sizes, providers }] of Object.entries(MODELS)) {
    test(model, async (t) => {
      const e = createEnvironment(t, { dataDir: specDataDir(t) });
      for (const [i, size] of sizes.entries()) {
        for (const inputs of [0, 1, 3]) {
          const r = await quote(e, model, '--size', size, '--aspect', '1:1', ...imageFlags(...urls(inputs)));
          assert.equal(r.code, 0, r.stdout + r.stderr);
          const got = usdBy(r);
          assert.deepEqual(Object.keys(got).sort(), providers);
          for (const p of providers) {
            const want = PRICES[model][p][i] + inputs * inputFee(model, p);
            approx(got[p], want, 1e-9, `${size}, ${inputs} inputs, ${p}: ${got[p]}, not ${want}`);
            if (p !== 'kie') assert.ok(got.kie < got[p], `${size}, ${inputs} inputs: Kie is cheaper than ${p}`);
          }
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// live prices

const kieRow = (description, usd) => row(description, { usd, unit: 'per image' });

describe('Kie\'s live price comes from the row for the size and the mode', () => {
  test('both models, text-to-image and editing', async (t) => {
    // Made-up rates, all different from each other and from the table, so the row used is visible.
    const rates = [];
    for (const [i, size] of nanoSizes.entries()) rates.push({ model: NANO, size, t2i: 0.5 + i / 100, edit: 0.5 + i / 100 });
    for (const [i, size] of flashSizes.entries()) rates.push({ model: FLASH, size, t2i: 0.6 + i / 100, edit: 0.7 + i / 100 });
    const list = rates.flatMap(({ model, size, t2i, edit }) => (model === NANO ? [kieRow(`${NANO}, ${size}`, t2i)]
      : [kieRow(`seedream 5 Flash, Text to image, ${size}`, t2i), kieRow(`seedream 5 Flash, Image to image, ${size}`, edit)]));
    const e = realEnv(t, [], { env: keysFor('kie'), routes: kieRoutes(list) });
    for (const { model, size, t2i, edit } of rates) {
      for (const [flags, want] of [[[], t2i], [['--aspect', '1:1', ...imageFlags(IN('a'))], edit]]) {
        const r = await quote(e, model, '--size', size, ...flags);
        assert.equal(r.code, 0, r.stdout + r.stderr);
        const { kie } = quoteBy(r);
        assert.equal(kie?.source, 'live', `${model} ${size} ${flags.length ? 'edit' : 'text-to-image'}`);
        approx(kie.usd, want);
      }
    }
  });
});

const REPLICATE_PAGE = `https://replicate.com/google/${NANO}`;
/** A Replicate model page with one tier per size. */
const replicatePage = (rates) => ({ method: 'GET', url: REPLICATE_PAGE, status: 200, headers: { 'content-type': 'text/html' },
  body: `<html><script type="application/json">${JSON.stringify({ billingConfig: { current_tiers: Object.entries(rates)
    .map(([size, usd]) => ({ criteria: [{ title: 'target resolution', value: size }],
      prices: [{ metric: 'image_output_count', price: `$${usd}` }] })) } })}</script></html>` });
const specRates = (model, provider) => Object.fromEntries(MODELS[model].sizes.map((s, i) => [s, PRICES[model][provider][i]]));
const kieRows = (prefix, rates) => Object.entries(rates).map(([size, usd]) => kieRow(`${prefix}, ${size}`, usd));

describe('prices --check compares the Kie and Replicate rows with the live prices', () => {
  const check = async (t, model, routes) => {
    const e = createEnvironment(t, { dataDir: specDataDir(t), routes });
    const r = await e.run(['prices', model, '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const result = (provider, size) => r.json.results.find((x) => x.provider === provider && x.when.size === size);
    return { e, results: r.json.results, result };
  };
  const nanoRoutes = (kie, replicate) => [...kieRoutes(kieRows(NANO, kie)), replicatePage(replicate)];

  test('nano-banana-3: "same" when the live prices match, the others unchecked without a key', async (t) => {
    const { e, results, result } = await check(t, NANO, nanoRoutes(specRates(NANO, 'kie'), specRates(NANO, 'replicate')));
    assert.equal(results.length, 16);
    for (const provider of ['kie', 'replicate']) {
      for (const size of nanoSizes) {
        assert.equal(result(provider, size)?.status, 'same', `${provider} ${size}: ${result(provider, size)?.reason}`);
      }
    }
    for (const x of results.filter((y) => ['wavespeed', 'fal'].includes(y.provider))) assert.equal(x.status, 'unchecked');
    assert.equal(listCalls(e.calls).length, 1);
    assert.deepEqual(e.calls.filter((c) => !listCalls(e.calls).includes(c)).map((c) => c.url), [REPLICATE_PAGE]);
  });

  test('nano-banana-3: a moved price is "changed" and a removed one "missing", on both', async (t) => {
    const { '8K': _kie, ...kie } = { ...specRates(NANO, 'kie'), '2K': 0.031 };
    const { '8K': _replicate, ...replicate } = { ...specRates(NANO, 'replicate'), '4K': 0.12 };
    const { result } = await check(t, NANO, nanoRoutes(kie, replicate));
    for (const [provider, size, live] of [['kie', '2K', 0.031], ['replicate', '4K', 0.12]]) {
      assert.equal(result(provider, size).status, 'changed', provider);
      approx(result(provider, size).liveUsd, live);
      assert.equal(result(provider, '8K').status, 'missing', provider);
      assert.equal(result(provider, '1K').status, 'same', provider);
    }
  });

  test('seedream-5-flash: Kie\'s text-to-image rows are compared', async (t) => {
    const list = kieRows('seedream 5 Flash, Text to image', { '1K': 0.0162, '1.5K': 0.018 });
    const { e, results, result } = await check(t, FLASH, kieRoutes(list));
    assert.equal(results.length, 5);
    assert.equal(result('kie', '1K').status, 'same');
    assert.equal(result('kie', '1.5K').status, 'changed');
    approx(result('kie', '1.5K').liveUsd, 0.018);
    assert.equal(result('kie', '2K').status, 'missing');
    assert.equal(listCalls(e.calls).length, e.calls.length, 'only the Kie list is read');
  });
});

// ---------------------------------------------------------------------------------------------
// docs

describe('both models are listed', () => {
  test('in the README\'s image model table, with their sizes and providers', () => {
    const lines = read('README.md').split('\n');
    // Columns: Kie, Replicate, WaveSpeed, fal, Higgsfield.
    assert.ok(lines.includes('| `nano-banana-3` | 1K, 2K, 4K, 8K | ✓ | ✓ | ✓ | ✓ | |'), NANO);
    assert.ok(lines.includes('| `seedream-5-flash` | 1K, 1.5K, 2K | ✓ | | ✓ | ✓ | |'), FLASH);
  });

  test('in the skill\'s model list', () => {
    const section = read('skills/cheapgen/SKILL.md').split(/^## /m).find((s) => s.startsWith('Models'));
    assert.ok(section, 'the skill has a "Models" section');
    for (const model of Object.keys(MODELS)) assert.ok(section.includes(`\`${model}\``), model);
  });

  // test/readme-images.test.js checks that the committed image matches the data.
  test('in the image price table', () => {
    const svg = read('docs/images/cheapest-images.svg');
    for (const model of Object.keys(MODELS)) assert.ok(svg.includes(`>${model}</text>`), model);
  });
});
