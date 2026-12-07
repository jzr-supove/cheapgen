// Provider variants: 1080p and 4k on the three small Seedance models, which only WaveSpeed sells
// (upscaled from 720p), count as the model only when the setting `allowVariants` is on.
// Run against the real data/ files. Providers are faked; nothing here touches the network or
// spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog } from '../src/catalog.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { createEnvironment, keysFor, runArgs, quoteArgs, approx, leafValues, PROMPT } from './helpers/harness.js';
import { routesFor, submitCalls } from './helpers/providers.js';
import { kieRoutes } from './helpers/kie-price-list.js';
import { startMcp } from './helpers/mcp.js';

const catalog = loadCatalog(SNAPSHOT_DATA_DIR);
const SMALL = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.5-flash'];
const FULL = ['seedance-2.0', 'seedance-2.5'];
const VARIANT_RES = ['1080p', '4k'];
const VARIANT_ID = 'wavespeed-upscaled';
const RATE = {
  'seedance-2.0-mini': { '1080p': 0.24, '4k': 0.48 },
  'seedance-2.0-fast': { '1080p': 0.40, '4k': 0.80 },
  'seedance-2.5-flash': { '1080p': 0.54, '4k': 1.08 },
};
const ON = { allowVariants: true };
const IMAGE_URL = 'https://example.test/first.png';

const withSetting = (t, opts = {}) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, userConfig: ON, ...opts });
const plain = (t, opts = {}) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, ...opts });
const output = (r) => r.stderr + r.stdout;
const otherProviders = (model) => Object.keys(catalog.models[model].providers).filter((p) => p !== 'wavespeed').sort();

describe('setting off: a variant resolution is a usage error that says how to allow it', () => {
  for (const model of SMALL) {
    for (const res of VARIANT_RES) {
      for (const [verb, args] of [['quote', quoteArgs(model, '--res', res)], ['run', runArgs(model, '--res', res)]]) {
        test(`${verb} ${model} --res ${res}`, async (t) => {
          const e = plain(t);
          const r = await e.run(args);
          assert.equal(r.code, 2, output(r));
          const text = output(r);
          assert.match(text, new RegExp(`doesn't support ${res}`));
          assert.match(text, /Choose one of: 480p, 720p/);
          assert.match(text, /WaveSpeed/);
          assert.match(text, /upscaled/);
          assert.match(text, /cheapgen config set allowVariants true/);
          assert.equal(e.calls.length, 0, 'no provider was asked anything');
        });
      }
    }
  }

  test('with the setting explicitly false the result is the same', async (t) => {
    const e = plain(t, { userConfig: { allowVariants: false } });
    const r = await e.run(quoteArgs('seedance-2.0-mini', '--res', '1080p'));
    assert.equal(r.code, 2, output(r));
    assert.match(output(r), /cheapgen config set allowVariants true/);
  });

  test('a resolution no provider sells gets no variant hint', async (t) => {
    const e = plain(t);
    const r = await e.run(quoteArgs('seedance-2.0', '--res', '8k'));
    assert.equal(r.code, 2, output(r));
    assert.doesNotMatch(output(r), /allowVariants|WaveSpeed|upscaled/);
  });

  test('a model without variants gets no variant hint for an unsupported resolution', async (t) => {
    const e = plain(t, { userConfig: ON });
    const r = await e.run(quoteArgs('seedance-2.0', '--res', '8k'));
    assert.equal(r.code, 2, output(r));
    assert.doesNotMatch(output(r), /allowVariants|upscaled/);
  });
});

describe('setting on: quote a variant resolution with no keys', () => {
  for (const model of SMALL) {
    for (const res of VARIANT_RES) {
      for (const mode of ['text-to-video', 'image-to-video']) {
        test(`${model} ${res} ${mode}: one WaveSpeed quote at the variant rate`, async (t) => {
          const e = withSetting(t);
          const extra = mode === 'image-to-video' ? ['--image', IMAGE_URL] : [];
          const r = await e.run(quoteArgs(model, '--res', res, '--duration', '5', ...extra));
          assert.equal(r.code, 0, output(r));
          assert.equal(r.json.mode, mode);
          assert.equal(r.json.quotes.length, 1, JSON.stringify(r.json.quotes));
          const q = r.json.quotes[0];
          assert.equal(q.provider, 'wavespeed');
          approx(q.usd, RATE[model][res] * 5);
          assert.equal(q.source, 'bundled');
          assert.equal(q.verifiedOn, '2026-12-05');
          assert.equal(q.variant, VARIANT_ID);
          assert.equal(e.calls.length, 0);
        });
      }
    }
  }

  test('the headline example: mini 1080p for 5 seconds costs $1.20', async (t) => {
    const r = await withSetting(t).run(quoteArgs('seedance-2.0-mini', '--res', '1080p', '--duration', '5'));
    assert.equal(r.code, 0, output(r));
    approx(r.json.quotes[0].usd, 1.2);
  });

  test('the price scales with the duration', async (t) => {
    const r = await withSetting(t).run(quoteArgs('seedance-2.5-flash', '--res', '4k', '--duration', '8'));
    assert.equal(r.code, 0, output(r));
    approx(r.json.quotes[0].usd, 1.08 * 8);
  });

  for (const model of SMALL) {
    test(`${model} 1080p: a warning names WaveSpeed and the upscaling, and the other providers are unavailable`, async (t) => {
      const r = await withSetting(t).run(quoteArgs(model, '--res', '1080p', '--duration', '5'));
      assert.equal(r.code, 0, output(r));
      const warning = r.json.warnings.filter((w) => /WaveSpeed/.test(w) && /upscaled/.test(w) && /720p/.test(w));
      assert.equal(warning.length, 1, JSON.stringify(r.json.warnings));
      assert.match(r.stderr, /upscaled/, 'the warning is also printed');
      assert.deepEqual(r.json.unavailable.map((u) => u.provider).sort(), otherProviders(model));
      for (const u of r.json.unavailable) assert.equal(u.reason, `doesn't offer ${model} at 1080p`, u.provider);
    });
  }

  test('the unavailable reason names the resolution asked for', async (t) => {
    const r = await withSetting(t).run(quoteArgs('seedance-2.0-fast', '--res', '4k', '--duration', '5'));
    assert.equal(r.code, 0, output(r));
    assert.ok(r.json.unavailable.length > 0);
    for (const u of r.json.unavailable) assert.match(u.reason, /doesn't offer seedance-2\.0-fast at 4k/);
  });

  test('the text output marks the WaveSpeed row as upscaled from 720p', async (t) => {
    const r = await withSetting(t).run(['quote', 'seedance-2.0-mini', '--res', '1080p', '--duration', '5']);
    assert.equal(r.code, 0, output(r));
    const rows = r.stdout.split('\n').filter((l) => /^\s+wavespeed\b/.test(l));
    assert.equal(rows.length, 1, r.stdout);
    assert.match(rows[0], /\(upscaled 720p\)/);
    assert.match(rows[0], /\$1\.2/);
  });

  test('--provider wavespeed still quotes the variant', async (t) => {
    const r = await withSetting(t).run(quoteArgs('seedance-2.0-mini', '--res', '4k', '--duration', '5', '--provider', 'wavespeed'));
    assert.equal(r.code, 0, output(r));
    assert.equal(r.json.quotes[0].variant, VARIANT_ID);
  });
});

describe('setting on: everything else is unchanged', () => {
  const cases = [
    ...SMALL.flatMap((m) => ['480p', '720p'].map((res) => [m, res])),
    ...FULL.flatMap((m) => VARIANT_RES.map((res) => [m, res])),
  ];
  for (const [model, res] of cases) {
    test(`${model} --res ${res} quotes the same with the setting on and off, with no variant marks`, async (t) => {
      const args = quoteArgs(model, '--res', res, '--duration', '5');
      const off = await plain(t).run(args);
      const on = await withSetting(t).run(args);
      assert.equal(off.code, 0, output(off));
      assert.equal(on.code, 0, output(on));
      assert.deepEqual(on.json, off.json);
      assert.ok(on.json.quotes.length > 1, 'more than one provider is quoted');
      for (const q of on.json.quotes) assert.ok(!('variant' in q), q.provider);
      assert.doesNotMatch((on.json.warnings ?? []).join('\n'), /upscal/i);
      assert.doesNotMatch(on.stdout + on.stderr, /\(upscaled 720p\)/);
    });
  }

  test('seedance-2.0 4k still reaches every provider that sells it, WaveSpeed at its own price', async (t) => {
    const r = await withSetting(t).run(quoteArgs('seedance-2.0', '--res', '4k', '--duration', '5'));
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'higgsfield', 'kie', 'replicate', 'wavespeed']);
    approx(r.json.quotes.find((q) => q.provider === 'wavespeed').usd, 5.4);
  });

  test('a mini 720p dry run on WaveSpeed has no variant mark', async (t) => {
    const e = withSetting(t, { env: keysFor('wavespeed'), routes: routesFor('wavespeed') });
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '720p', '--duration', '5', '--provider', 'wavespeed', '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(!('variant' in r.json));
    assert.equal(r.json.request.body.resolution, '720p');
  });
});

describe('setting on: run a variant resolution', () => {
  const connectWavespeed = (t, extra = []) => withSetting(t, { env: keysFor('wavespeed', ...extra), routes: routesFor({ wavespeed: {}, ...Object.fromEntries(extra.map((p) => [p, {}])) }) });

  for (const model of SMALL) {
    for (const res of VARIANT_RES) {
      test(`${model} --res ${res} dry run: the usual WaveSpeed text-to-video request with "${res}"`, async (t) => {
        const e = connectWavespeed(t);
        const baseline = await e.run(runArgs(model, '--res', '720p', '--duration', '5', '--dry-run'));
        assert.equal(baseline.code, 0, `${baseline.stdout}\n${baseline.stderr}`);
        const r = await e.run(runArgs(model, '--res', res, '--duration', '5', '--dry-run'));
        assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
        assert.equal(r.json.provider, 'wavespeed');
        assert.equal(r.json.variant, VARIANT_ID);
        assert.equal(r.json.request.url, baseline.json.request.url);
        assert.match(r.json.request.url, /^https:\/\/api\.wavespeed\.ai\//);
        assert.equal(r.json.request.body.resolution, res);
        approx(r.json.estimateUsd, RATE[model][res] * 5);
        assert.equal(submitCalls(e.calls).length, 0, 'nothing is submitted');
      });
    }
  }

  test('with --image the request goes to the image-to-video endpoint', async (t) => {
    const e = connectWavespeed(t);
    const model = 'seedance-2.0-mini';
    const baseline = await e.run(runArgs(model, '--res', '720p', '--duration', '5', '--image', IMAGE_URL, '--dry-run'));
    const textBaseline = await e.run(runArgs(model, '--res', '720p', '--duration', '5', '--dry-run'));
    assert.equal(baseline.code, 0, `${baseline.stdout}\n${baseline.stderr}`);
    const r = await e.run(runArgs(model, '--res', '1080p', '--duration', '5', '--image', IMAGE_URL, '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(r.json.variant, VARIANT_ID);
    assert.equal(r.json.request.url, baseline.json.request.url);
    assert.notEqual(r.json.request.url, textBaseline.json.request.url);
    assert.equal(r.json.request.body.resolution, '1080p');
    assert.ok(leafValues(r.json.request.body).includes(IMAGE_URL));
    assert.equal(submitCalls(e.calls).length, 0);
  });

  test('--res 4k sends "4k"', async (t) => {
    const e = connectWavespeed(t);
    const r = await e.run(runArgs('seedance-2.5-flash', '--res', '4k', '--duration', '5', '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(r.json.request.body.resolution, '4k');
    assert.equal(r.json.variant, VARIANT_ID);
  });

  test('a real run at 1080p for 4 seconds is submitted to WaveSpeed once and nowhere else', async (t) => {
    const others = ['kie', 'replicate', 'fal'];
    const e = connectWavespeed(t, others);
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '1080p', '--duration', '4'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(submitCalls(e.calls).length, 1);
    const sent = submitCalls(e.calls, 'wavespeed');
    assert.equal(sent.length, 1);
    assert.ok(leafValues(sent[0].body).includes('1080p'), JSON.stringify(sent[0].body));
    assert.equal(r.json.provider, 'wavespeed');
    assert.equal(r.json.variant, VARIANT_ID);
  });

  test('4k for 5 seconds stops at the default $1 limit (exit 4) and submits nothing', async (t) => {
    const e = connectWavespeed(t);
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '4k', '--duration', '5'));
    assert.equal(r.code, 4, `${r.stdout}\n${r.stderr}`);
    assert.equal(submitCalls(e.calls).length, 0);
    assert.equal(e.spendLines().length, 0);
  });

  test('the same 4k run goes ahead with --yes', async (t) => {
    const e = connectWavespeed(t);
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '4k', '--duration', '5', '--yes'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(submitCalls(e.calls, 'wavespeed').length, 1);
    assert.equal(r.json.variant, VARIANT_ID);
  });

  test('with only Kie connected the run fails (exit 3) and submits nothing', async (t) => {
    const e = withSetting(t, { env: keysFor('kie'), routes: routesFor('kie') });
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '1080p'));
    assert.equal(r.code, 3, `${r.stdout}\n${r.stderr}`);
    assert.equal(submitCalls(e.calls).length, 0);
  });

  test('--provider kie with WaveSpeed connected fails (exit 3) and submits nothing', async (t) => {
    const e = withSetting(t, { env: keysFor('kie', 'wavespeed'), routes: routesFor({ kie: {}, wavespeed: {} }) });
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '1080p', '--provider', 'kie'));
    assert.equal(r.code, 3, `${r.stdout}\n${r.stderr}`);
    assert.equal(submitCalls(e.calls).length, 0);
  });

  test('the same two runs at 720p are not affected (Kie takes the request)', async (t) => {
    const e = withSetting(t, { env: keysFor('kie'), routes: routesFor('kie') });
    const r = await e.run(runArgs('seedance-2.0-mini', '--res', '720p', '--duration', '4', '--provider', 'kie', '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(!('variant' in r.json));
  });
});

describe('the H.265/HEVC note', () => {
  const hevcLines = (r) => (r.stdout + '\n' + r.stderr).split('\n').filter((l) => /HEVC/.test(l) && /H\.265/i.test(l));
  const human = (model, provider, res, ...extra) =>
    ['run', model, '--prompt', PROMPT, '--res', res, '--duration', '4', '--provider', provider, ...extra];

  test('a variant 4k dry run does not print it', async (t) => {
    const e = withSetting(t, { env: keysFor('wavespeed'), routes: routesFor('wavespeed') });
    const r = await e.run(human('seedance-2.0-mini', 'wavespeed', '4k', '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(hevcLines(r).length, 0, hevcLines(r).join('\n'));
  });

  test('a finished variant 4k run does not print it', async (t) => {
    const e = withSetting(t, { env: keysFor('wavespeed'), routes: routesFor('wavespeed') });
    const r = await e.run(human('seedance-2.0-mini', 'wavespeed', '4k', '--wait', '--yes'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(hevcLines(r).length, 0, hevcLines(r).join('\n'));
  });

  test('seedance-2.0 at 4k still prints it, with the setting on', async (t) => {
    const e = withSetting(t, { env: keysFor('wavespeed'), routes: routesFor('wavespeed') });
    const r = await e.run(human('seedance-2.0', 'wavespeed', '4k', '--dry-run'));
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(hevcLines(r).length, 1, hevcLines(r).join('\n'));
  });
});

describe('models listing', () => {
  const byId = (r) => Object.fromEntries(r.json.models.map((m) => [m.id, m]));
  const line = (r, id) => r.stdout.split('\n').find((l) => l.startsWith(`${id} `));

  for (const [label, make] of [['off', plain], ['on', withSetting]]) {
    test(`models --json with the setting ${label}: the small models list their variant, the others none`, async (t) => {
      const r = await make(t).run(['models', '--json']);
      assert.equal(r.code, 0, r.stderr);
      const models = byId(r);
      for (const id of SMALL) {
        assert.equal(models[id].variants.length, 1, id);
        const [v] = models[id].variants;
        assert.equal(v.id, VARIANT_ID);
        assert.equal(v.provider, 'wavespeed');
        assert.deepEqual(v.resolutions, ['1080p', '4k']);
        assert.equal(typeof v.note, 'string');
        assert.ok(v.note.length > 0);
        assert.deepEqual(models[id].resolutions, ['480p', '720p'], `${id} keeps its own resolutions`);
      }
      for (const [id, m] of Object.entries(models)) {
        if (!SMALL.includes(id)) assert.ok(!('variants' in m), `${id} has no variants`);
      }
    });
  }

  test('the text table is unchanged with the setting off', async (t) => {
    const r = await plain(t).run(['models']);
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /upscaled/);
    for (const id of SMALL) assert.match(line(r, id), /\b480p\/720p\b/, id);
  });

  test('with the setting on, only the small models show the upscaled resolutions', async (t) => {
    const r = await withSetting(t).run(['models']);
    assert.equal(r.code, 0, r.stderr);
    for (const id of SMALL) assert.match(line(r, id), /480p\/720p \(\+1080p\/4k upscaled\)/, id);
    const marked = r.stdout.split('\n').filter((l) => /upscaled/.test(l));
    assert.equal(marked.length, SMALL.length, marked.join('\n'));
  });

  test('a models search still lists the variant', async (t) => {
    const r = await plain(t).run(['models', '--search', 'seedance-2.0-mini', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(byId(r)['seedance-2.0-mini'].variants[0].id, VARIANT_ID);
  });
});

describe('data', () => {
  const entriesFor = (model) => catalog.prices.entries.filter((e) => e.provider === 'wavespeed' && e.model === model
    && [e.when?.resolution ?? []].flat().some((res) => VARIANT_RES.includes(res)));

  for (const model of SMALL) {
    test(`${model}: a 1080p and a 4k WaveSpeed price at the researched rate, sourced and verified`, () => {
      const entries = entriesFor(model);
      assert.deepEqual(entries.map((e) => [e.when.resolution].flat().join()).sort(), ['1080p', '4k']);
      for (const e of entries) {
        const res = [e.when.resolution].flat()[0];
        assert.equal(e.pricing.type, 'perSecond');
        approx(e.pricing.usd, RATE[model][res], 1e-9, `${model} ${res}`);
        assert.match(e.sourceUrl ?? '', /^https:\/\/(www\.)?wavespeed\.ai\//);
        assert.equal(e.verifiedOn, '2026-12-05');
      }
    });

    test(`${model}: the model lists the WaveSpeed variant and keeps 480p and 720p as its own resolutions`, () => {
      const m = catalog.models[model];
      assert.deepEqual(m.resolutions, ['480p', '720p']);
      const v = m.variants?.[VARIANT_ID];
      assert.equal(v?.provider, 'wavespeed');
      assert.deepEqual(v.resolutions, ['1080p', '4k']);
      assert.ok(v.label && v.note, 'a short label and a note');
      assert.match(v.label, /upscaled 720p/);
    });
  }

  test('the models that sell their own 1080p and 4k have no variants', () => {
    for (const id of FULL) assert.equal(catalog.models[id].variants, undefined, id);
  });

  test('every priced video resolution is listed by its model or by a variant of the same provider', () => {
    for (const e of catalog.prices.entries) {
      const m = catalog.models[e.model];
      if (m?.kind !== 'video') continue;
      const allowed = new Set([...m.resolutions,
        ...Object.values(m.variants ?? {}).filter((v) => v.provider === e.provider).flatMap((v) => v.resolutions)]);
      for (const res of [e.when?.resolution ?? []].flat()) {
        assert.ok(allowed.has(res), `${e.provider} ${e.model}: ${res}`);
      }
    }
  });

  test('a variant resolution is not priced for any other provider of the same model', () => {
    for (const model of SMALL) {
      const bad = catalog.prices.entries.filter((e) => e.model === model && e.provider !== 'wavespeed'
        && [e.when?.resolution ?? []].flat().some((res) => VARIANT_RES.includes(res)));
      assert.deepEqual(bad, [], model);
    }
  });
});

describe('prices', () => {
  test('the new entries are listed like any other', async (t) => {
    const r = await plain(t).run(['prices', 'seedance-2.0-mini', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const text = JSON.stringify(r.json);
    assert.match(text, /1080p/);
    assert.match(text, /"4k"|4k/);
  });

  test('prices --check builds a request for each of the six, with the setting off', async (t) => {
    // WaveSpeed's price API answers with the bundled rate for the resolution it was asked about, so an
    // entry only comes out "same" when the request that was built asked for that resolution.
    const priceApi = { method: 'POST', url: 'https://api.wavespeed.ai/api/v3/model/price', responses: [(req) => {
      const model = Object.keys(RATE).find((m) => String(req.body.model_id).includes(`/${m}/`));
      const rate = RATE[model]?.[req.body.input.resolution];
      return rate === undefined
        ? { status: 400, json: { code: 400, message: 'unexpected resolution' } }
        : { status: 200, json: { code: 200, message: 'success', data: { price: rate * 2 * req.body.input.duration,
          discounted_price: rate * req.body.input.duration } } };
    }] };
    for (const model of SMALL) {
      const e = plain(t, { env: keysFor('wavespeed'), routes: [...kieRoutes([]), priceApi] });
      const r = await e.run(['prices', model, '--check', '--json']);
      assert.equal(r.code, 0, r.stderr);
      const mine = r.json.results.filter((x) => x.provider === 'wavespeed'
        && [x.when?.resolution ?? []].flat().some((res) => VARIANT_RES.includes(res)));
      assert.equal(mine.length, 2, `${model}: ${JSON.stringify(r.json.results.map((x) => [x.provider, x.when, x.status]))}`);
      for (const x of mine) {
        assert.equal(x.status, 'same', `${model} ${JSON.stringify(x.when)}: ${x.reason}`);
        approx(x.liveUsd, RATE[model][[x.when.resolution].flat()[0]], 1e-9);
      }
    }
  });
});

describe('the config command turns the setting on and off', () => {
  test('config set allowVariants true allows variants in later commands; false turns it off again', async (t) => {
    const e = plain(t);
    const quote = () => e.run(quoteArgs('seedance-2.0-mini', '--res', '1080p', '--duration', '5'));
    assert.equal((await quote()).code, 2);

    const on = await e.run(['config', 'set', 'allowVariants', 'true']);
    assert.equal(on.code, 0, output(on));
    const allowed = await quote();
    assert.equal(allowed.code, 0, output(allowed));
    assert.equal(allowed.json.quotes[0].variant, VARIANT_ID);

    const off = await e.run(['config', 'set', 'allowVariants', 'false']);
    assert.equal(off.code, 0, output(off));
    assert.equal((await quote()).code, 2);
  });
});

describe('MCP quote tool', () => {
  const ASK = { model: 'seedance-2.0-mini', prompt: PROMPT, resolution: '1080p', duration: 5 };

  test('with the setting off a variant resolution is a usage failure that names the setting', async (t) => {
    const h = await startMcp(t, { dataDir: SNAPSHOT_DATA_DIR });
    await h.useLegacy();
    const r = await h.call('quote', ASK);
    assert.equal(r.isError, true, JSON.stringify(r));
    assert.equal(r.structuredContent.error.code, 'usage');
    assert.match(r.structuredContent.error.message, /allowVariants/);
    assert.equal(r.structuredContent.quoteId, undefined);
  });

  test('with the setting on it returns the WaveSpeed quote marked as a variant', async (t) => {
    const h = await startMcp(t, { dataDir: SNAPSHOT_DATA_DIR, userConfig: ON });
    await h.useLegacy();
    const r = await h.call('quote', ASK);
    assert.notEqual(r.isError, true, JSON.stringify(r));
    assert.equal(r.structuredContent.quotes.length, 1);
    const q = r.structuredContent.quotes[0];
    assert.equal(q.provider, 'wavespeed');
    assert.equal(q.variant, VARIANT_ID);
    approx(q.usd, 1.2);
    assert.equal(typeof r.structuredContent.quoteId, 'string');
    assert.equal(h.e.calls.length, 0);
  });
});
