// Prices of Kie's Seedance entries and of Seedance 2.6 (docs/features/kie-seedance-2-6/spec.md).
//
// - Rows in the REAL data/prices.json are checked for structure. The daily refresh rewrites unit
//   prices (and re-dates a row when it does), so an amount is compared with the spec's only while the
//   row still carries the spec's date.
// - Arithmetic runs on a frozen data dir made from the spec's tables.
// - Live prices and `prices --check` run against Kie's recorded price-list rows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createEnvironment, keysFor, approx } from './helpers/harness.js';
import { quote, quoteBy } from './helpers/image-edit.js';
import { kieRoutes, listCalls } from './helpers/kie-price-list.js';
import { REAL_DATA_DIR, realCatalog, VID, refVideoFlags, writeClip } from './helpers/video-providers.js';
import {
  datedOf, NOW, KIE_MODELS, KIE_EDITS, KIE_RATES, SPEC_DATA_DIR, kieDescription, kieListRows, kieSpecRows, otherSpecRows, whenOf,
} from './helpers/seedance.js';

const rows = realCatalog.prices.entries;
const label = (r) => `${r.provider} ${r.model} ${r.mode} ${JSON.stringify(r.when)}`;
const same = (r, e) => e.provider === r.provider && e.model === r.model && e.mode === r.mode && isDeepStrictEqual(e.when, r.when);
function find(expected) {
  const found = rows.filter((e) => same(expected, e));
  assert.equal(found.length, 1, `data/prices.json rows for ${label(expected)}`);
  return found[0];
}
const unit = (pricing) => (pricing.type === 'perToken' ? pricing.usdPer1kTokens : pricing.usd);
/** A pricing block without its amount: the type and the billing fields. */
const billing = ({ usd, usdPer1kTokens, ...rest }) => rest;

function checkAmount(entry, expected) {
  assert.ok(Number.isFinite(unit(entry.pricing)) && unit(entry.pricing) > 0, label(expected));
  assert.ok(entry.verifiedOn >= datedOf(expected.model), `${label(expected)}: verifiedOn ${entry.verifiedOn}`);
  if (entry.verifiedOn === datedOf(expected.model)) approx(unit(entry.pricing), expected.usd, 1e-9, `${label(expected)}: ${unit(entry.pricing)}`);
}

describe('data/prices.json: Kie Seedance rows', () => {
  test('exactly the rows the spec lists, one of each', () => {
    const kie = rows.filter((e) => e.provider === 'kie' && e.model.startsWith('seedance'));
    for (const r of kieSpecRows()) find(r);
    assert.equal(kie.length, kieSpecRows().length, 'and no other Kie Seedance row');
  });

  for (const model of KIE_MODELS) {
    test(`${model}: per second, input-video rows billed on input plus output, each naming its price-list row`, () => {
      for (const r of kieSpecRows().filter((x) => x.model === model)) {
        const e = find(r);
        assert.deepEqual(billing(e.pricing), r.video ? { type: 'perSecond', billedSeconds: 'inputPlusOutput' } : { type: 'perSecond' }, label(r));
        // `unlisted`: the day Kie left the row out of its public list while still selling the model.
        const { unlisted, ...live } = e.live;
        assert.deepEqual(live, { kieDescription: r.description }, label(r));
        if (unlisted !== undefined) assert.match(unlisted, /^\d{4}-\d{2}-\d{2}$/, label(r));
        checkAmount(e, r);
      }
    });
  }
});

describe('data/prices.json: the 2.6 models on the other providers', () => {
  test('no row beyond the spec\'s, and none from Higgsfield', () => {
    const got = rows.filter((e) => e.model.startsWith('seedance-2.6') && e.provider !== 'kie');
    for (const r of otherSpecRows()) find(r);
    assert.equal(got.length, otherSpecRows().length);
  });

  /**
   * The same provider's row with the same mode: of seedance-2.5 for 2.6, and of 2.6 for its Flash.
   * OpenRouter sells no 4k of 2.5: its 1080p row stands in. So does Replicate's 720p row of 2.6,
   * which it doesn't sell at 1080p.
   */
  function counterpart(r) {
    const model = r.model === 'seedance-2.6' ? 'seedance-2.5' : 'seedance-2.6';
    const at = (resolution) => rows.find((e) => same({ ...r, model, when: { ...r.when, resolution } }, e));
    const found = at(r.when.resolution) ?? at('1080p') ?? at('720p');
    assert.ok(found, `no ${model} row like ${label(r)}`);
    return found;
  }

  for (const provider of ['replicate', 'wavespeed', 'fal', 'openrouter', 'krea']) {
    test(`${provider}: the billing fields and live hints of the model before it`, () => {
      for (const r of otherSpecRows().filter((x) => x.provider === provider)) {
        const e = find(r);
        const model = counterpart(r);
        assert.equal(e.pricing.type, r.type, label(r));
        assert.deepEqual(billing(e.pricing), billing(model.pricing), label(r));
        const live = structuredClone(model.live);
        if (live?.replicate) live.replicate.tier['target resolution'] = r.when.resolution;
        assert.deepEqual(e.live, live, label(r));
        assert.match(e.sourceUrl ?? '', /^https:\/\/\S+$/, label(r));
        checkAmount(e, r);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// arithmetic, on the spec's prices

const specEnv = (t, extra = {}) => createEnvironment(t, { dataDir: SPEC_DATA_DIR, now: NOW, ...extra });
async function quoteOk(e, model, ...flags) {
  const r = await quote(e, model, ...flags);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return r;
}

describe('quotes on the spec\'s prices', () => {
  const usd = async (t, model, ...flags) => Object.fromEntries((await quoteOk(specEnv(t), model, ...flags)).json.quotes
    .map((q) => [q.provider, q.usd]));

  test('seedance-2.6, 5 s of 16:9 at 720p, on each of the six providers', async (t) => {
    const got = await usd(t, 'seedance-2.6', '--res', '720p', '--duration', '5', '--aspect', '16:9');
    const want = { kie: 1.6625, openrouter: 1.2636, krea: 1.2204, replicate: 1.2635, wavespeed: 1.71, fal: 2.5272 };
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
    for (const [p, v] of Object.entries(want)) approx(got[p], v, 1e-6, `${p}: ${got[p]}, not ${v}`);
  });

  test('seedance-2.6-flash, 5 s of 16:9 at 720p and 1080p, on each of the six providers', async (t) => {
    const WANT = {
      '720p': { krea: 0.486, openrouter: 0.5076, replicate: 0.5075, kie: 0.55, wavespeed: 0.72, fal: 1.0152 },
      '1080p': { krea: 0.972, openrouter: 1.0206, replicate: 1.0205, kie: 1.13, wavespeed: 1.44, fal: 2.0412 },
    };
    for (const [res, want] of Object.entries(WANT)) {
      const got = await usd(t, 'seedance-2.6-flash', '--res', res, '--duration', '5', '--aspect', '16:9');
      assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
      for (const [p, v] of Object.entries(want)) approx(got[p], v, 1e-6, `${res} ${p}: ${got[p]}, not ${v}`);
    }
  });

  test('seedance-2.6 at 1080p is priced on 1920x1080 frames, as seedance-2.5 is', async (t) => {
    const got = await usd(t, 'seedance-2.6', '--res', '1080p', '--duration', '5');
    approx(got.openrouter, 243 * 0.0128);
    approx(got.fal, 243 * 0.0256);
  });

  test('seedance-2.0-mini at 480p, 5 s with a 6 s reference video: 11 x $0.012 = $0.132 on Kie', async (t) => {
    const e = specEnv(t);
    writeClip(e.cwd, 'six.mp4', 6);
    for (const flags of [['--ref-video', 'six.mp4'], [...refVideoFlags(VID('a')), '--input-seconds', '6']]) {
      const r = await quoteOk(e, 'seedance-2.0-mini', '--res', '480p', '--duration', '5', ...flags);
      approx(quoteBy(r).kie?.usd, 0.132);
    }
  });

  test('an 8 s video at 720p with seedance-2.5: edit 16 x $0.19 = $3.04, extend by 5 s 13 x $0.19 = $2.47 on Kie', async (t) => {
    const e = specEnv(t);
    writeClip(e.cwd, 'eight.mp4', 8);
    approx(quoteBy(await quoteOk(e, 'seedance-2.5', '--res', '720p', '--edit-video', 'eight.mp4')).kie?.usd, 3.04);
    approx(quoteBy(await quoteOk(e, 'seedance-2.5', '--res', '720p', '--extend-video', 'eight.mp4', '--duration', '5')).kie?.usd, 2.47);
  });

  test('Kie bills the input as it is: no minimum clip, no rounding, no share of the output', async (t) => {
    const short = await usd(t, 'seedance-2.5', '--res', '720p', '--duration', '30', ...refVideoFlags(VID('a')), '--input-seconds', '2');
    approx(short.kie, 32 * 0.19);
    const half = await usd(t, 'seedance-2.0-mini', '--res', '480p', '--duration', '5', ...refVideoFlags(VID('a')), '--input-seconds', '2.5');
    approx(half.kie, 7.5 * 0.012);
  });

  test('a URL video of unknown length gives Kie an unknown price that names --input-seconds', async (t) => {
    const r = await quoteOk(specEnv(t), 'seedance-2.0', ...refVideoFlags(VID('a')));
    const { kie } = quoteBy(r);
    assert.ok(kie, 'Kie is quoted');
    assert.equal(kie.usd, null);
    assert.match(kie.reason, /--input-seconds/);
  });
});

// ---------------------------------------------------------------------------------------------
// live price

const liveRate = (model, res, withVideo) => {
  const name = kieDescription(model, res, withVideo);
  const row = kieListRows().find((r) => r.modelDescription === name);
  assert.ok(row, `the recorded price list has no "${name}"`);
  return Number(row.usdPrice);
};

describe('Kie\'s live price comes from the row that fits the request', () => {
  for (const model of KIE_MODELS) {
    test(`${model}: "no video" rows without an input video, "with video" rows with one`, async (t) => {
      const e = createEnvironment(t, { dataDir: REAL_DATA_DIR, now: NOW, env: keysFor('kie'), routes: kieRoutes(kieListRows()) });
      for (const res of Object.keys(KIE_RATES[model])) {
        const plain = liveRate(model, res, false);
        const withVideo = liveRate(model, res, true);
        assert.notEqual(plain, withVideo, 'the two rows can be told apart');
        const cases = [
          ['plain', ['--duration', '6'], plain * 6],
          ['reference video', ['--duration', '6', ...refVideoFlags(VID('a')), '--input-seconds', '3'], withVideo * 9],
          ...(KIE_EDITS.includes(model) ? [
            ['edit', ['--edit-video', VID('a'), '--input-seconds', '8'], withVideo * 16],
            ['extend', ['--duration', '6', '--extend-video', VID('a'), '--input-seconds', '8'], withVideo * 14],
          ] : []),
        ];
        for (const [name, flags, want] of cases) {
          const { kie } = quoteBy(await quoteOk(e, model, '--res', res, ...flags));
          assert.ok(kie, `${model} ${res} ${name}: Kie is quoted`);
          assert.equal(kie.source, 'live', `${model} ${res} ${name}`);
          approx(kie.usd, want, 1e-6, `${model} ${res} ${name}: ${kie.usd}, not ${want}`);
        }
      }
      assert.equal(listCalls(e.calls).length, 1);
    });
  }

  test('without the "with video" row the bundled with-video price is used, never the "no video" row', async (t) => {
    const list = kieListRows().filter((r) => !/with video/.test(r.modelDescription));
    const e = specEnv(t, { env: keysFor('kie'), routes: kieRoutes(list) });
    const r = await quoteOk(e, 'seedance-2.5', '--res', '720p', '--duration', '5', ...refVideoFlags(VID('a')), '--input-seconds', '3');
    const { kie } = quoteBy(r);
    assert.ok(kie, 'Kie is quoted');
    assert.equal(kie.source, 'bundled');
    approx(kie.usd, 8 * 0.19);
  });
});

// ---------------------------------------------------------------------------------------------
// prices --check

describe('prices --check compares Kie\'s input-video rows with the price list', () => {
  const run = async (t, list) => {
    const e = specEnv(t, { routes: kieRoutes(list) });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.length, listCalls(e.calls).length, 'only the Kie list is read');
    return r.json.results;
  };
  const resultFor = (results, r) => results.find((x) => x.provider === r.provider && x.model === r.model && x.mode === r.mode
    && isDeepStrictEqual(x.when, r.when));
  const inputRows = () => kieSpecRows().filter((r) => r.video);

  test('the recorded list gives "same" for every Kie row', async (t) => {
    const results = await run(t, kieListRows());
    assert.ok(inputRows().length > 0);
    for (const r of kieSpecRows()) assert.equal(resultFor(results, r)?.status, 'same', `${label(r)}: ${resultFor(results, r)?.reason}`);
  });

  test('a moved "with video" row is "changed" and a removed one "missing", on reference, edit and extend rows', async (t) => {
    const moved = kieDescription('seedance-2.5', '720p', true);
    const gone = kieDescription('seedance-2.6', '4k', true);
    const list = kieListRows().filter((r) => r.modelDescription !== gone)
      .map((r) => (r.modelDescription === moved ? { ...r, usdPrice: '0.3' } : r));
    const results = await run(t, list);
    for (const mode of ['*', 'video-edit', 'video-extend']) {
      const changed = resultFor(results, { provider: 'kie', model: 'seedance-2.5', mode, when: whenOf('720p', mode === '*') });
      assert.equal(changed.status, 'changed', mode);
      approx(changed.bundledUsd, 0.19);
      approx(changed.liveUsd, 0.3);
      const missing = resultFor(results, { provider: 'kie', model: 'seedance-2.6', mode, when: whenOf('4k', mode === '*') });
      assert.equal(missing.status, 'missing', mode);
    }
    const plain = resultFor(results, { provider: 'kie', model: 'seedance-2.5', mode: '*', when: { resolution: '720p' } });
    assert.equal(plain.status, 'same', 'the "no video" row did not move');
  });

  test('the other providers\' input-video rows stay unchecked', async (t) => {
    const results = await run(t, kieListRows());
    for (const r of otherSpecRows().filter((x) => x.video && x.provider !== 'replicate')) {
      assert.equal(resultFor(results, r)?.status, 'unchecked', label(r));
      assert.match(resultFor(results, r).reason, /checked by hand/);
    }
  });
});

// Kie took Seedance off its public price list on 2026-12-25 and still sells it through its API
// (issue #12). Such rows carry `live.unlisted`.
describe('prices --check on a row Kie sells but doesn\'t list', () => {
  const MARKED = { model: 'seedance-2.0-mini', mode: '*', when: { resolution: '480p' } };
  const isMarked = (e) => e.provider === 'kie' && e.model === MARKED.model && e.mode === MARKED.mode && isDeepStrictEqual(e.when, MARKED.when);

  /** Checks the spec's prices with one row marked `unlisted`, against `list`. */
  async function check(t, list) {
    const dir = fs.mkdtempSync(path.join(SPEC_DATA_DIR, 'unlisted-'));
    for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(SPEC_DATA_DIR, f), path.join(dir, f));
    const prices = JSON.parse(fs.readFileSync(path.join(SPEC_DATA_DIR, 'prices.json'), 'utf8'));
    prices.entries.find(isMarked).live.unlisted = '2026-12-25';
    fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(prices));
    const e = specEnv(t, { dataDir: dir + path.sep, routes: kieRoutes(list) });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return { results: r.json.results, marked: r.json.results.find(isMarked) };
  }
  const name = kieDescription('seedance-2.0-mini', '480p', false);

  test('absent from the list: "unchecked" with the reason, while an unmarked row is still "missing"', async (t) => {
    const alsoGone = kieDescription('seedance-2.0-mini', '720p', false);
    const { results, marked } = await check(t, kieListRows().filter((r) => ![name, alsoGone].includes(r.modelDescription)));
    assert.equal(marked.status, 'unchecked');
    assert.match(marked.reason, /doesn't list/);
    const missing = results.filter((r) => r.status === 'missing');
    assert.deepEqual(missing.map((r) => [r.model, r.when]), [['seedance-2.0-mini', { resolution: '720p' }]]);
  });

  test('back on the list: compared again, without taking the mark off', async (t) => {
    assert.equal((await check(t, kieListRows())).marked.status, 'same');
    const { marked } = await check(t, kieListRows().map((r) => (r.modelDescription === name ? { ...r, usdPrice: '0.025' } : r)));
    assert.equal(marked.status, 'changed');
    approx(marked.liveUsd, 0.025);
  });

  test('the list not answering is still "unavailable"', async (t) => {
    assert.equal((await check(t, { responses: [{ status: 503, json: { code: 503, msg: 'unavailable' } }] })).marked.status, 'unavailable');
  });
});
