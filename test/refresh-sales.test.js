// The daily job and sales (docs/features/sale-end-dates/spec.md, "Daily job"): applyCheck,
// buildReport and the command in scripts/refresh-prices.js.
//
// Frozen rows: $0.11/s until 2027-01-31T16:00:00Z, $0.1375/s after, unless a test says otherwise.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEnvironment } from './helpers/harness.js';
import { kieRoutes, row as listRow } from './helpers/kie-price-list.js';
import { END, NEW_YEAR, VERIFIED, row, onSale, saleDataDir } from './helpers/sales.js';
import { mergePriceUpdates } from '../src/pricing/remote.js';

const SCRIPT = fileURLToPath(new URL('../scripts/refresh-prices.js', import.meta.url));
const script = () => import(pathToFileURL(SCRIPT).href);
const applyCheck = async (...args) => (await script()).applyCheck(...args);
const buildReport = async (...args) => (await script()).buildReport(...args);

const TODAY = '2027-02-01';
const CHECKED = `${TODAY}T06:00:00.000Z`;
const BEFORE_END = '2027-01-31T15:59:59.999Z';
const clone = (x) => structuredClone(x);
const fmt = (x) => `${JSON.stringify(x, null, 2)}\n`;
const deepFreeze = (x) => {
  if (x !== null && typeof x === 'object') { Object.values(x).forEach(deepFreeze); Object.freeze(x); }
  return x;
};

const UNIT = { perSecond: 'second', perImage: 'image', perToken: '1k tokens' };
const unitOf = (p) => (p.type === 'perToken' ? p.usdPer1kTokens : p.usd);
const result = (e, status, liveUsd = null, extra = {}) => ({ provider: e.provider, model: e.model, mode: e.mode, when: e.when,
  bundledUsd: unitOf(e.pricing), liveUsd, unit: UNIT[e.pricing.type], status, reason: null, ...extra });
const checkAt = (checkedOn, ...results) => {
  const summary = { same: 0, changed: 0, missing: 0, unavailable: 0, unchecked: 0 };
  for (const r of results) summary[r.status] += 1;
  return { ...(checkedOn === null ? {} : { checkedOn }), results, summary, stale: [] };
};
const table = (...entries) => ({ schemaVersion: 1, entries });

/** applyCheck on these rows, checked after every sale of the default rows has ended. */
const run = (entries, results, { at = CHECKED, today = TODAY, ...options } = {}) =>
  applyCheck(table(...entries), checkAt(at, ...results), { today, ...options });

/** The row as it is once its sale ended: regular unit price, no sale, dated `today`. */
function endedRow(e, today = TODAY) {
  const { sale, ...rest } = clone(e);
  const field = e.pricing.type === 'perToken' ? 'usdPer1kTokens' : 'usd';
  return { ...rest, pricing: { ...rest.pricing, [field]: sale.regular }, verifiedOn: today };
}

const amounts = (items) => items.map((x) => [x.fromUsd, x.toUsd]);

// ---------------------------------------------------------------------------------------------

describe('applyCheck: an ended sale', () => {
  test('safe and full get the regular price without `sale`, dated today; it is listed in `ended` only', async () => {
    const e = onSale(0.11, 0.1375, { notes: 'a note', live: { kieDescription: 'x' } });
    const out = await run([e], [result(e, 'same', 0.1375)]);
    assert.deepEqual(out.safe.entries, [endedRow(e)]);
    assert.deepEqual(out.full.entries, [endedRow(e)]);
    assert.deepEqual(amounts(out.ended), [[0.11, 0.1375]]);
    const [item] = out.ended;
    assert.deepEqual([item.provider, item.model, item.mode, item.when], [e.provider, e.model, e.mode, e.when]);
    assert.equal(out.applied.length, 0);
    assert.equal(out.held.length, 0);
  });

  for (const status of ['same', 'unchecked', 'missing', 'unavailable']) {
    test(`whatever the check said of the row: ${status}`, async () => {
      const e = onSale(0.11, 0.1375);
      const out = await run([e], [result(e, status, status === 'same' ? 0.1375 : null, { reason: status })]);
      assert.deepEqual(out.safe.entries, [endedRow(e)]);
      assert.deepEqual(out.full.entries, [endedRow(e)]);
      assert.deepEqual(amounts(out.ended), [[0.11, 0.1375]]);
    });
  }

  for (const status of ['missing', 'unavailable']) {
    test(`a ${status} row whose sale ended is still listed as ${status}`, async () => {
      const e = onSale(0.11, 0.1375);
      const out = await run([e], [result(e, status, null, { reason: 'gone' })]);
      assert.equal(out[status].length, 1);
      assert.equal(out.ended.length, 1);
    });
  }

  test('a row the check has no result for ends too', async () => {
    const e = onSale(0.11, 0.1375);
    const out = await run([e], []);
    assert.deepEqual(out.safe.entries, [endedRow(e)]);
    assert.equal(out.ended.length, 1);
  });

  for (const [provider, usd, regular] of [['wavespeed', 0.11, 0.1375], ['higgsfield', 0.04, 0.08], ['kie', 0.02, 0.1]]) {
    test(`is applied to safe for ${provider}, ${usd} -> ${regular}: no review whatever the provider or the size`, async () => {
      const e = onSale(usd, regular, { provider });
      const out = await run([e], [result(e, 'unchecked')]);
      assert.deepEqual(out.safe.entries, [endedRow(e)]);
      assert.equal(out.held.length, 0);
      assert.deepEqual(amounts(out.ended), [[usd, regular]]);
    });
  }

  test('other pricing fields stay: billed seconds, an input fee; a per-token sale replaces the token price', async () => {
    const video = onSale(0.066, 0.0825, { model: 'video', pricing: { billedSeconds: 'inputPlusOutput' } });
    const image = onSale(0.03, 0.05, { model: 'image', pricing: { type: 'perImage', inputFee: { usdPerImage: 0.01 } } });
    const token = row({ model: 'token', pricing: { type: 'perToken', usdPer1kTokens: 0.007, fps: 24 }, sale: { endsAt: END, regular: 0.014 } });
    const out = await run([video, image, token], []);
    assert.deepEqual(out.safe.entries.map((e) => e.pricing), [
      { type: 'perSecond', usd: 0.0825, billedSeconds: 'inputPlusOutput' },
      { type: 'perImage', usd: 0.05, inputFee: { usdPerImage: 0.01 } },
      { type: 'perToken', usdPer1kTokens: 0.014, fps: 24 }]);
    assert.ok(out.safe.entries.every((e) => !('sale' in e)));
    assert.deepEqual(amounts(out.ended), [[0.066, 0.0825], [0.03, 0.05], [0.007, 0.014]]);
  });

  test('neighbours are untouched and the inputs are not changed', async () => {
    const ended = onSale(0.11, 0.1375);
    const other = row({ provider: 'fal' });
    const later = onSale(0.11, 0.1375, { provider: 'replicate', endsAt: '2027-03-01T00:00:00Z' });
    const prices = deepFreeze(table(other, ended, later));
    const out = await applyCheck(prices, deepFreeze(checkAt(CHECKED, result(other, 'same', 0.11))), { today: TODAY });
    assert.deepEqual(out.safe.entries, [other, endedRow(ended), later]);
    assert.deepEqual(prices, table(other, ended, later));
    assert.equal(out.ended.length, 1);
  });
});

describe('applyCheck: when a sale has ended', () => {
  const e = () => onSale(0.11, 0.1375);
  const isEnded = async (options, entry = e()) => {
    const out = await run([entry], [result(entry, 'unchecked')], options);
    const gone = !('sale' in out.safe.entries[0]);
    assert.equal((out.ended ?? []).length, gone ? 1 : 0, 'ended lists exactly the rows that lost their sale');
    if (!gone) assert.deepEqual(out.safe.entries, [entry]);
    return gone;
  };

  test('at check.checkedOn: not a millisecond before endsAt, and from endsAt on', async () => {
    assert.equal(await isEnded({ at: BEFORE_END, today: '2027-01-31' }), false);
    assert.equal(await isEnded({ at: '2027-01-31T16:00:00.000Z', today: '2027-01-31' }), true);
  });

  test('checkedOn decides, not today', async () => {
    assert.equal(await isEnded({ at: BEFORE_END, today: '2027-02-05' }), false);
    assert.equal(await isEnded({ at: CHECKED, today: '2027-01-01' }), true);
  });

  test('without checkedOn, at the start of today', async () => {
    assert.equal(await isEnded({ at: null, today: '2027-01-31' }), false, 'the sale ends at 16:00 that day');
    assert.equal(await isEnded({ at: null, today: '2027-02-01' }), true);
    assert.equal(await isEnded({ at: null, today: '2027-01-01' }, onSale(0.04, 0.08, { endsAt: NEW_YEAR })), true,
      'a sale ending at midnight is over at the start of that day');
  });
});

describe('applyCheck: an unusable sale is left alone', () => {
  for (const [what, sale] of [['a date-only endsAt', { endsAt: '2027-01-31', regular: 0.1375 }],
    ['February 30', { endsAt: '2027-02-30T00:00:00Z', regular: 0.1375 }], ['a regular price of 0', { endsAt: END, regular: 0 }],
    ['a regular price as text', { endsAt: END, regular: '0.1375' }]]) {
    test(what, async () => {
      for (const status of ['same', 'unchecked', 'missing']) {
        const e = row({ sale });
        const out = await run([e], [result(e, status, status === 'same' ? 0.11 : null)], { at: '2027-04-01T00:00:00Z' });
        assert.deepEqual(out.safe.entries, [e], status);
        assert.deepEqual(out.full.entries, [e], status);
        assert.deepEqual(out.ended ?? [], [], status);
      }
    });
  }
});

describe('applyCheck: a changed price on a row whose sale has just ended', () => {
  test('a small change from the regular price is applied; `ended` still lists the row', async () => {
    const e = onSale(0.04, 0.08);
    const out = await run([e], [result(e, 'changed', 0.09)]);
    const want = { ...endedRow(e), pricing: { type: 'perSecond', usd: 0.09 } };
    assert.deepEqual(out.safe.entries, [want]);
    assert.deepEqual(out.full.entries, [want]);
    assert.deepEqual(amounts(out.applied), [[0.08, 0.09]], 'measured from the regular price, not the sale price');
    assert.deepEqual(amounts(out.ended), [[0.04, 0.08]]);
    assert.equal(out.held.length, 0);
  });

  test('a change over 50% is held: safe has the regular price, full the live one', async () => {
    const e = onSale(0.04, 0.08);
    const out = await run([e], [result(e, 'changed', 0.2)]);
    assert.deepEqual(out.safe.entries, [endedRow(e)]);
    assert.deepEqual(out.full.entries, [{ ...endedRow(e), pricing: { type: 'perSecond', usd: 0.2 } }]);
    assert.deepEqual(amounts(out.held), [[0.08, 0.2]]);
    assert.equal(out.applied.length, 0);
    assert.equal(out.ended.length, 1);
  });

  for (const provider of ['wavespeed', 'higgsfield']) {
    test(`a change at ${provider} is held: safe has the regular price`, async () => {
      const e = onSale(0.04, 0.08, { provider });
      const out = await run([e], [result(e, 'changed', 0.075)]);
      assert.deepEqual(out.safe.entries, [endedRow(e)]);
      assert.deepEqual(out.full.entries, [{ ...endedRow(e), pricing: { type: 'perSecond', usd: 0.075 } }]);
      assert.deepEqual(amounts(out.held), [[0.08, 0.075]]);
      assert.equal(out.ended.length, 1);
    });
  }
});

describe('applyCheck: a changed price while the sale is on', () => {
  const during = { at: '2027-01-10T06:00:00.000Z', today: '2027-01-10' };
  const e = (o) => onSale(0.08, 0.1, o);
  const moved = async (live, options = {}, entry = e()) => {
    const out = await run([entry], [result(entry, 'changed', live)], { ...during, ...options });
    assert.deepEqual(out.ended ?? [], [], 'the sale did not end by date');
    return { entry, out };
  };
  const after = (entry, live, { keepSale }) => {
    const { sale, ...rest } = clone(entry);
    return { ...rest, pricing: { ...rest.pricing, usd: live }, verifiedOn: during.today, ...(keepSale ? { sale } : {}) };
  };

  for (const live of [0.09, 0.07, 0.0994]) {
    test(`${live}, below the regular 0.1: applied, the sale stays`, async () => {
      const { entry, out } = await moved(live);
      assert.deepEqual(out.safe.entries, [after(entry, live, { keepSale: true })]);
      assert.deepEqual(out.full.entries, [after(entry, live, { keepSale: true })]);
      assert.deepEqual(amounts(out.applied), [[0.08, live]]);
    });
  }

  for (const live of [0.1, 0.0996, 0.11]) {
    test(`${live}, at or above the regular 0.1 (within 0.5%): applied, the sale is over`, async () => {
      const { entry, out } = await moved(live);
      assert.deepEqual(out.safe.entries, [after(entry, live, { keepSale: false })]);
      assert.deepEqual(out.full.entries, [after(entry, live, { keepSale: false })]);
      assert.equal(out.applied.length, 1);
    });
  }

  test('a per-token price at the regular one ends its sale as well', async () => {
    const entry = row({ pricing: { type: 'perToken', usdPer1kTokens: 0.012, fps: 24 }, sale: { endsAt: END, regular: 0.014 } });
    const { out } = await moved(0.014, {}, entry);
    assert.deepEqual(out.safe.entries[0].pricing, { type: 'perToken', usdPer1kTokens: 0.014, fps: 24 });
    assert.ok(!('sale' in out.safe.entries[0]));
  });

  test('held (WaveSpeed): safe keeps price and sale; full drops the sale when the new price is the regular one', async () => {
    const { entry, out } = await moved(0.1, {}, e({ provider: 'wavespeed' }));
    assert.deepEqual(out.safe.entries, [entry]);
    assert.deepEqual(out.full.entries, [after(entry, 0.1, { keepSale: false })]);
    assert.equal(out.held.length, 1);
  });

  test('held below the regular price: full keeps the sale', async () => {
    const { entry, out } = await moved(0.09, {}, e({ provider: 'wavespeed' }));
    assert.deepEqual(out.safe.entries, [entry]);
    assert.deepEqual(out.full.entries, [after(entry, 0.09, { keepSale: true })]);
  });

  test('held by its size: only the table that takes it loses the sale', async () => {
    const entry = onSale(0.04, 0.08);
    const { out } = await moved(0.09, {}, entry);
    assert.deepEqual(out.safe.entries, [entry]);
    assert.deepEqual(out.full.entries, [after(entry, 0.09, { keepSale: false })]);
  });
});

// ---------------------------------------------------------------------------------------------
// The report

const section = (body, heading) => {
  const lines = body.split('\n');
  const start = lines.indexOf(heading);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end);
};

const report = async (entries, results, options) => {
  const out = await run(entries, results, options);
  return buildReport(out, checkAt(options?.at ?? CHECKED, ...results), { today: options?.today ?? TODAY });
};

describe('buildReport: ended sales', () => {
  const first = () => onSale(0.11, 0.1375);
  const second = () => onSale(0.038, 0.054, { provider: 'higgsfield', model: 'seedream-5-pro', when: { size: '2K' },
    pricing: { type: 'perImage' } });

  test('one: the section names the row and both prices, with a count line, and the title says "1 sale ended"', async () => {
    const e = first();
    const { title, body } = await report([e], [result(e, 'unchecked')]);
    assert.equal(title, `Price refresh ${TODAY}: 0 applied, 0 held, 0 missing, 1 sale ended`);
    assert.ok(body.split('\n').includes('- sales ended: 1'), body);
    assert.ok(body.split('\n').includes('- applied: 0'), body);
    const lines = section(body, '### Sales ended');
    assert.ok(lines, body);
    assert.equal(lines.filter((l) => ['kie', 'seedance-2.6-flash', '720p', '0.11', '0.1375'].every((x) => l.includes(x))).length, 1, body);
    assert.equal(section(body, '### Applied'), null);
  });

  test('two: "2 sales ended", one line each', async () => {
    const rows = [first(), second()];
    const { title, body } = await report(rows, rows.map((e) => result(e, 'unchecked')));
    assert.match(title, /, 2 sales ended$/);
    assert.ok(body.split('\n').includes('- sales ended: 2'), body);
    const lines = section(body, '### Sales ended') ?? [];
    assert.equal(lines.filter((l) => ['higgsfield', 'seedream-5-pro', '2K', '0.038', '0.054'].every((x) => l.includes(x))).length, 1, body);
    assert.equal(lines.filter((l) => l.includes('seedance-2.6-flash')).length, 1, body);
  });

  test('beside an applied change, each is counted on its own', async () => {
    const e = first();
    const other = row({ provider: 'fal' });
    const { title } = await report([e, other], [result(e, 'unchecked'), result(other, 'changed', 0.12)]);
    assert.match(title, /: 1 applied, 0 held, 0 missing, 1 sale ended$/);
  });

  test('none: the title is as before and there is no section', async () => {
    const e = first();
    const at = '2027-01-10T06:00:00.000Z';
    const { title, body } = await report([e], [result(e, 'same', 0.11)], { at, today: '2027-01-10' });
    assert.equal(title, 'Price refresh 2027-01-10: 0 applied, 0 held, 0 missing');
    assert.equal(section(body, '### Sales ended'), null);
  });
});

// ---------------------------------------------------------------------------------------------
// The command

const dir = mkdtempSync(join(tmpdir(), 'refresh-sales-'));
let seq = 0;
test.after(() => rmSync(dir, { recursive: true, force: true }));

function cli(prices, check) {
  seq += 1;
  const d = join(dir, `run${seq}`);
  mkdirSync(d);
  const file = (name) => join(d, name);
  const input = JSON.stringify(prices); // compact on purpose: a rewrite would reformat it
  writeFileSync(file('prices.json'), input);
  writeFileSync(file('check.json'), JSON.stringify(check));
  const proc = spawnSync(process.execPath, [SCRIPT, file('check.json'), file('prices.json'), file('full.json'), file('report.md')], {
    encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '' },
  });
  assert.equal(proc.status, 0, proc.stderr);
  const read = (name) => readFileSync(file(name), 'utf8');
  return { stdout: proc.stdout, input, prices: read('prices.json'), full: read('full.json'), report: read('report.md') };
}

/** The command's `today` is the real date: the date it used, from a run that didn't straddle midnight UTC. */
function cliToday(prices, check) {
  for (let i = 0; i < 3; i += 1) {
    const today = new Date().toISOString().slice(0, 10);
    const out = cli(prices, check);
    if (new Date().toISOString().slice(0, 10) === today) return { today, ...out };
  }
  throw new Error('the date kept changing');
}

describe('command: sales', () => {
  const past = () => onSale(0.11, 0.1375, { endsAt: '2020-01-01T00:00:00Z' });

  test('an ended sale: prices.json is rewritten with the regular price, committed=true, and title and report say so', () => {
    const e = past();
    const out = cliToday(table(e), checkAt(new Date().toISOString(), result(e, 'unchecked')));
    assert.equal(out.prices, fmt(table(endedRow(e, out.today))));
    assert.equal(out.full, out.prices);
    assert.match(out.stdout, /^committed=true$/m);
    assert.match(out.stdout, /^held=0$/m);
    assert.match(out.stdout, /^title=Price refresh .*, 1 sale ended$/m);
    assert.ok(section(out.report, '### Sales ended'), out.report);
  });

  test('a sale still on: prices.json is not written, committed=false', () => {
    const e = onSale(0.11, 0.1375, { endsAt: '2099-01-01T00:00:00Z' });
    const out = cli(table(e), checkAt(new Date().toISOString(), result(e, 'same', 0.11)));
    assert.equal(out.prices, out.input);
    assert.match(out.stdout, /^committed=false$/m);
    assert.doesNotMatch(out.stdout, /sale/);
  });

  test('the check\'s own time decides: a sale not over when it was checked stays', () => {
    const e = past();
    const out = cli(table(e), checkAt('2019-12-31T23:59:59.000Z', result(e, 'same', 0.11)));
    assert.equal(out.prices, out.input);
    assert.match(out.stdout, /^committed=false$/m);
  });
});

// ---------------------------------------------------------------------------------------------
// From the check to the installed copies

describe('an unlisted Kie row whose sale ended, from check to install', () => {
  const DESC = 'bytedance/seedance-2-6-flash, 720p no video';
  const installed = () => onSale(0.11, 0.1375, { live: { kieDescription: DESC, unlisted: VERIFIED } });

  test('`prices --check` can\'t read it, yet the daily job writes the regular price, which updates installed copies', async (t) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, [installed()]), now: CHECKED,
      routes: kieRoutes([listRow('another/model, 720P no video', { usd: 0.5 })]) });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.results[0].status, 'unchecked');
    const out = await applyCheck(table(installed()), r.json, { today: TODAY });
    assert.deepEqual(out.safe.entries, [endedRow(installed())]);
    const merged = mergePriceUpdates(table(installed()), out.safe, new Date(CHECKED)).entries[0];
    assert.equal(merged.pricing.usd, 0.1375);
    assert.ok(!('sale' in merged));
  });
});
