// Remote price updates: the commands that price (quote, run, prices, and MCP's quote and run) read
// https://raw.githubusercontent.com/jzr-supove/cheapgen/main/data/prices.json, merged over the
// bundled table by mergePriceUpdates(bundled, remote, now) in src/pricing/remote.js.
//
// The harness defaults CHEAPGEN_PRICE_UPDATES to '0'; every test here that wants updates sets '1'.
// The fake fetch fails any request without a route, so an unwanted request fails the test.
//
// Fixture data (test/fixtures/data, today is 2026-11-21): replicate seedance-2.0-mini 480p is
// $0.04/s verified 2026-11-10, so a 5 second quote costs $0.20; kie's is $0.019/s (2026-11-18).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEnvironment, keysFor, KEYS, DATA_DIR, quoteArgs, runArgs, approx } from './helpers/harness.js';
import { routesFor, submitCalls } from './helpers/providers.js';
import { startMcp } from './helpers/mcp.js';

const REMOTE_URL = 'https://raw.githubusercontent.com/jzr-supove/cheapgen/main/data/prices.json';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ON = { CHEAPGEN_PRICE_UPDATES: '1' };
const MINI = ['seedance-2.0-mini', '--res', '480p', '--duration', '5'];
const BUNDLED = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'prices.json'), 'utf8'));
const clone = (x) => structuredClone(x);
const byProvider = (r) => Object.fromEntries(r.json.quotes.map((q) => [q.provider, q]));

const same = (a, b) => JSON.stringify(a?.when ?? {}) === JSON.stringify(b?.when ?? {});
const findIn = (table, provider, model, when, mode = '*') =>
  table.entries.find((e) => e.provider === provider && e.model === model && e.mode === mode && same(e, { when }));

/** The fixture table with some rows changed: [[provider, model, when, { usd, verifiedOn, ... }], ...]. */
function remoteTable(...changes) {
  const t = clone(BUNDLED);
  for (const [provider, model, when, over] of changes) {
    const e = findIn(t, provider, model, when);
    assert.ok(e, `no fixture row ${provider} ${model} ${JSON.stringify(when)}`);
    const { verifiedOn, ...pricing } = over;
    e.pricing = { ...e.pricing, ...pricing };
    if (verifiedOn !== undefined) e.verifiedOn = verifiedOn;
  }
  return t;
}
const REPLICATE_480 = ['replicate', 'seedance-2.0-mini', { resolution: '480p' }];
const NEWER = remoteTable([...REPLICATE_480, { usd: 0.05, verifiedOn: '2026-11-20' }]);   // $0.25 for 5 seconds

const remoteRoute = (response = { status: 200, json: NEWER }) => ({ method: 'GET', url: REMOTE_URL, ...response });
const remoteCalls = (e) => e.calls.filter((c) => c.url === REMOTE_URL);
const cachePath = (e) => path.join(e.home, '.cheapgen', 'cache', 'prices.json');

/** An environment with updates on and the remote file routed. `remote` is a route response or a list of them. */
function make(t, { remote = { status: 200, json: NEWER }, routes = [], env = {}, ...opts } = {}) {
  const route = Array.isArray(remote) ? { method: 'GET', url: REMOTE_URL, responses: remote } : remoteRoute(remote);
  return createEnvironment(t, { env: { ...ON, ...env }, routes: [route, ...routes], ...opts });
}
const quote = (e, ...args) => e.run(quoteArgs(...(args.length ? args : MINI)));
const replicate = (r) => byProvider(r).replicate;

// ---------------------------------------------------------------------------------------------
// mergePriceUpdates: the pure part

const NOW = new Date('2026-11-21T12:00:00Z');
const mod = () => import('../src/pricing/remote.js');
const merge = async (bundled, remote, now = NOW) => (await mod()).mergePriceUpdates(bundled, remote, now);

const pricedEntry = (o) => ({ provider: 'replicate', model: 'm', mode: '*', when: { resolution: '480p' },
  pricing: { type: 'perSecond', usd: 0.04 }, sourceUrl: 'https://example.test/m', verifiedOn: '2026-11-10', ...o });
const B = {
  sec480: pricedEntry({ live: { replicate: { tier: { a: 'b' }, metric: 'x' } }, notes: 'bundled note' }),
  sec720: pricedEntry({ when: { resolution: '720p' }, pricing: { type: 'perSecond', usd: 0.09 } }),
  flux: pricedEntry({ model: 'flux', mode: 'text-to-image', when: { size: '1K' },
    pricing: { type: 'perImage', usd: 0.03, inputFee: { usdPerMp: 0.015, mpDefinition: 1000000, sourceUrl: 'https://example.test/f', verifiedOn: '2026-11-01' } } }),
  token: pricedEntry({ provider: 'fal', model: 'tok', when: { resolution: ['480p', '720p'] },
    pricing: { type: 'perToken', usdPer1kTokens: 0.014, fps: 24 } }),
  kieOnly: pricedEntry({ provider: 'kie', model: 'k', when: { resolution: '480p' }, pricing: { type: 'perSecond', usd: 0.019 } }),
};
const bundled = () => ({ schemaVersion: 1, entries: Object.values(B).map(clone) });
const remoteOf = (...rows) => ({ schemaVersion: 1, entries: rows });
/** A remote copy of a bundled entry with changes. `over` may replace pricing and verifiedOn. */
const rem = (e, over = {}) => ({ ...clone(e), verifiedOn: '2026-11-20', ...over });

describe('mergePriceUpdates: a newer row replaces the price', () => {
  test('pricing and verifiedOn come from the remote row; live, sourceUrl, notes and when stay; key order is kept', async () => {
    const remote = rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 }, verifiedOn: '2026-11-20',
      live: { replicate: { tier: { other: 'x' }, metric: 'y' } }, sourceUrl: 'https://example.test/other', notes: 'remote note' });
    const out = await merge(bundled(), remoteOf(remote));
    const want = { ...B.sec480, pricing: { type: 'perSecond', usd: 0.05 }, verifiedOn: '2026-11-20' };
    assert.deepEqual(out.entries[0], want);
    assert.equal(JSON.stringify(out.entries[0]), JSON.stringify(want));
    assert.equal(out.schemaVersion, 1);
  });

  test('rows are matched one by one: newer ones apply, older, equal and missing ones do not', async () => {
    const out = await merge(bundled(), remoteOf(
      rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 } }),                          // newer: applies
      rem(B.sec720, { pricing: { type: 'perSecond', usd: 0.10 }, verifiedOn: '2026-11-09' }), // older: ignored
      rem(B.flux, { pricing: { ...B.flux.pricing, usd: 0.04 }, verifiedOn: '2026-11-10' }),   // same day: ignored
    ));
    assert.equal(out.entries[0].pricing.usd, 0.05);
    assert.deepEqual(out.entries[1], B.sec720);
    assert.deepEqual(out.entries[2], B.flux);
    assert.deepEqual(out.entries[3], B.token, 'a bundled row the remote lacks is kept');
    assert.deepEqual(out.entries[4], B.kieOnly);
    assert.equal(out.entries.length, 5);
  });

  test('a change nested in pricing (inputFee) is accepted when the shape matches', async () => {
    const pricing = clone(B.flux.pricing);
    pricing.inputFee.usdPerMp = 0.02;
    pricing.usd = 0.035;
    const out = await merge(bundled(), remoteOf(rem(B.flux, { pricing })));
    assert.deepEqual(out.entries[2].pricing, pricing);
    assert.equal(out.entries[2].verifiedOn, '2026-11-20');
  });

  test('perToken rows keep their fps and take the new unit price', async () => {
    const out = await merge(bundled(), remoteOf(rem(B.token, { pricing: { type: 'perToken', usdPer1kTokens: 0.012, fps: 24 } })));
    assert.deepEqual(out.entries[3].pricing, { type: 'perToken', usdPer1kTokens: 0.012, fps: 24 });
  });

  test('a price of 0 is allowed (>= 0)', async () => {
    const out = await merge(bundled(), remoteOf(rem(B.sec480, { pricing: { type: 'perSecond', usd: 0 } })));
    assert.equal(out.entries[0].pricing.usd, 0);
  });

  test('identity is provider, model, mode and when; the order of the keys in `when` does not matter', async () => {
    const two = pricedEntry({ model: 'two', when: { resolution: '480p', size: '1K' } });
    const out = await merge({ schemaVersion: 1, entries: [two] },
      remoteOf(rem({ ...two, when: { size: '1K', resolution: '480p' } }, { pricing: { type: 'perSecond', usd: 0.05 } })));
    assert.equal(out.entries[0].pricing.usd, 0.05);
    assert.deepEqual(out.entries[0].when, { resolution: '480p', size: '1K' });
  });

  for (const [what, over] of [
    ['another provider', { provider: 'fal' }],
    ['another model', { model: 'other' }],
    ['another mode', { mode: 'text-to-video' }],
    ['another `when` value', { when: { resolution: '1080p' } }],
    ['an extra `when` key', { when: { resolution: '480p', size: '1K' } }],
  ]) {
    test(`a remote row for ${what} is not this row and is not added`, async () => {
      const out = await merge(bundled(), remoteOf(rem(B.sec480, { ...over, pricing: { type: 'perSecond', usd: 0.5 } })));
      assert.deepEqual(out, bundled());
    });
  }
});

describe('mergePriceUpdates: the date of the remote row', () => {
  const sec = (verifiedOn) => remoteOf(rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 }, verifiedOn }));

  test('today (the date of `now`) is accepted, tomorrow is not', async () => {
    assert.equal((await merge(bundled(), sec('2026-11-21'))).entries[0].pricing.usd, 0.05);
    assert.deepEqual(await merge(bundled(), sec('2026-11-22')), bundled());
    assert.deepEqual(await merge(bundled(), sec('2027-01-01')), bundled());
  });

  test('the day after the bundled date is accepted; the same day and earlier days are not', async () => {
    assert.equal((await merge(bundled(), sec('2026-11-11'))).entries[0].pricing.usd, 0.05);
    assert.deepEqual(await merge(bundled(), sec('2026-11-10')), bundled());
    assert.deepEqual(await merge(bundled(), sec('2026-11-09')), bundled());
    assert.deepEqual(await merge(bundled(), sec('2025-12-31')), bundled());
  });

  test('`now` decides what is in the future', async () => {
    assert.deepEqual(await merge(bundled(), sec('2026-11-20'), new Date('2026-11-19T12:00:00Z')), bundled());
    assert.equal((await merge(bundled(), sec('2026-11-20'), new Date('2026-11-20T00:30:00Z'))).entries[0].pricing.usd, 0.05);
  });

  for (const bad of ['abc', '', '2026-11-2', '20261121', '2026-02-30', '2026-13-01', '2026-11-20T00:00:00Z', ' 2026-11-20', null, 20261120, true, {}]) {
    test(`an invalid verifiedOn (${JSON.stringify(bad)}) is ignored`, async () => {
      assert.deepEqual(await merge(bundled(), sec(bad)), bundled());
    });
  }

  test('a remote row without verifiedOn is ignored', async () => {
    const row = rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 } });
    delete row.verifiedOn;
    assert.deepEqual(await merge(bundled(), remoteOf(row)), bundled());
  });
});

describe('mergePriceUpdates: the pricing of the remote row', () => {
  const withPricing = (e, pricing) => remoteOf(rem(e, { pricing }));
  const ignored = [
    ['a different type', B.sec480, { type: 'perImage', usd: 0.05 }],
    ['a different type with the same fields', B.sec480, { type: 'perToken', usd: 0.05 }],
    ['an extra key', B.sec480, { type: 'perSecond', usd: 0.05, fps: 24 }],
    ['a missing key', B.token, { type: 'perToken', usdPer1kTokens: 0.012 }],
    ['another name for the price', B.sec480, { type: 'perSecond', usdPer1kTokens: 0.05 }],
    ['an extra key in a nested object', B.flux, { ...B.flux.pricing, inputFee: { ...B.flux.pricing.inputFee, extra: 1 } }],
    ['a missing key in a nested object', B.flux, { ...B.flux.pricing, inputFee: { usdPerMp: 0.015 } }],
    ['a nested object where a number was', B.sec480, { type: 'perSecond', usd: { amount: 0.05 } }],
    ['a number where a nested object was', B.flux, { ...B.flux.pricing, inputFee: 0.015 }],
    ['a price as a string', B.sec480, { type: 'perSecond', usd: '0.05' }],
    ['a negative price', B.sec480, { type: 'perSecond', usd: -0.01 }],
    ['a negative number in a nested object', B.flux, { ...B.flux.pricing, inputFee: { ...B.flux.pricing.inputFee, usdPerMp: -0.015 } }],
    ['NaN', B.sec480, { type: 'perSecond', usd: Number.NaN }],
    ['Infinity', B.sec480, { type: 'perSecond', usd: Number.POSITIVE_INFINITY }],
    ['a null price (what JSON makes of NaN)', B.sec480, { type: 'perSecond', usd: null }],
    ['no pricing object', B.sec480, undefined],
    ['pricing null', B.sec480, null],
    ['pricing a list', B.sec480, [0.05]],
    ['a negative fps', B.token, { type: 'perToken', usdPer1kTokens: 0.012, fps: -24 }],
  ];
  for (const [what, e, pricing] of ignored) {
    test(`${what}: the row is ignored and the bundled one stays`, async () => {
      assert.deepEqual(await merge(bundled(), withPricing(e, pricing)), bundled());
    });
  }

  test('one bad row does not stop the good rows around it', async () => {
    const out = await merge(bundled(), remoteOf(
      rem(B.sec480, { pricing: { type: 'perSecond', usd: -1 } }),
      rem(B.sec720, { pricing: { type: 'perSecond', usd: 0.1 } }),
      rem(B.flux, { pricing: { type: 'perSecond', usd: 0.1 } }),
      rem(B.token, { pricing: { type: 'perToken', usdPer1kTokens: 0.012, fps: 24 } })));
    assert.deepEqual(out.entries[0], B.sec480);
    assert.equal(out.entries[1].pricing.usd, 0.1);
    assert.deepEqual(out.entries[2], B.flux);
    assert.equal(out.entries[3].pricing.usdPer1kTokens, 0.012);
  });
});

describe('mergePriceUpdates: what makes the whole remote table unusable', () => {
  const row = () => rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 } });

  test('sanity: the same row is applied in a good table', async () => {
    assert.equal((await merge(bundled(), { schemaVersion: 1, entries: [row()] })).entries[0].pricing.usd, 0.05);
  });

  for (const [what, remote] of [
    ['schemaVersion 2', { schemaVersion: 2, entries: [row()] }],
    ['schemaVersion "1" as a string', { schemaVersion: '1', entries: [row()] }],
    ['no schemaVersion', { entries: [row()] }],
    ['schemaVersion 0', { schemaVersion: 0, entries: [row()] }],
    ['entries as an object', { schemaVersion: 1, entries: { 0: row() } }],
    ['entries null', { schemaVersion: 1, entries: null }],
    ['no entries', { schemaVersion: 1 }],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'prices'],
    ['a number', 1],
    ['a list', [row()]],
  ]) {
    test(`${what}: everything is ignored`, async () => {
      assert.deepEqual(await merge(bundled(), remote), bundled());
    });
  }

  test('a list holding junk entries does not throw, and the valid rows still apply', async () => {
    const out = await merge(bundled(), { schemaVersion: 1, entries: [null, 7, 'x', [], {}, { provider: 'replicate' }, row()] });
    assert.equal(out.entries[0].pricing.usd, 0.05);
    assert.equal(out.entries.length, 5);
  });
});

describe('mergePriceUpdates: unknown rows, purity', () => {
  test('remote rows the bundled table does not have are ignored (an older install does not know those models)', async () => {
    const unknown = rem(pricedEntry({ model: 'brand-new-model' }), { pricing: { type: 'perSecond', usd: 0.01 } });
    const out = await merge(bundled(), remoteOf(unknown, rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 } })));
    assert.equal(out.entries.length, 5);
    assert.ok(!out.entries.some((e) => e.model === 'brand-new-model'));
    assert.equal(out.entries[0].pricing.usd, 0.05);
  });

  test('bundled rows the remote table lacks are kept, in their order', async () => {
    const out = await merge(bundled(), remoteOf());
    assert.deepEqual(out, bundled());
    assert.deepEqual(out.entries.map((e) => e.model), ['m', 'm', 'flux', 'tok', 'k']);
  });

  test('neither table is changed (deeply frozen inputs)', async () => {
    const deepFreeze = (x) => { if (x && typeof x === 'object') { Object.values(x).forEach(deepFreeze); Object.freeze(x); } return x; };
    const b = deepFreeze(bundled());
    const r = deepFreeze(remoteOf(rem(B.sec480, { pricing: { type: 'perSecond', usd: 0.05 } })));
    const beforeB = clone(b);
    const beforeR = clone(r);
    const out = await merge(b, r);
    assert.deepEqual(b, beforeB);
    assert.deepEqual(r, beforeR);
    assert.equal(out.entries[0].pricing.usd, 0.05);
  });
});

// ---------------------------------------------------------------------------------------------
// In the CLI

describe('quote: uses the newer remote price', () => {
  test('the replicate row is the remote price and date, still labelled "bundled"; other rows are unchanged', async (t) => {
    const e = make(t);
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    const q = byProvider(r);
    approx(q.replicate.usd, 0.25);
    assert.equal(q.replicate.source, 'bundled');
    assert.equal(q.replicate.verifiedOn, '2026-11-20');
    approx(q.kie.usd, 0.095);
    assert.equal(q.kie.source, 'bundled');
    assert.equal(q.kie.verifiedOn, '2026-11-18');
    assert.equal(q.wavespeed.verifiedOn, '2026-11-10');
    assert.equal(remoteCalls(e).length, 1);
  });

  test('the human output shows the remote verification date', async (t) => {
    const r = await make(t).run(['quote', ...MINI]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /replicate\s+\$0\.250?\s+bundled 2026-11-20/);
    assert.doesNotMatch(r.stdout, /replicate.*2026-11-10/);
  });

  test('without the remote file the same quote is the bundled one (the test proves something)', async (t) => {
    const e = createEnvironment(t);      // harness default: updates off, no route
    const q = replicate(await quote(e));
    approx(q.usd, 0.2);
    assert.equal(q.verifiedOn, '2026-11-10');
  });

  test('rows that are older, in the future, of another type or shape, or negative are ignored; good rows still apply', async (t) => {
    const remote = remoteTable(
      REPLICATE_480.concat([{ usd: 0.05, verifiedOn: '2026-11-20' }]),
      ['replicate', 'seedance-2.0-mini', { resolution: '720p' }, { usd: 0.5, verifiedOn: '2026-11-22' }],   // future
      ['wavespeed', 'seedance-2.0-mini', { resolution: '480p' }, { usd: 0.5, verifiedOn: '2026-11-09' }],   // older
      ['fal', 'seedance-2.0-mini', { resolution: '480p' }, { usd: -1, verifiedOn: '2026-11-20' }],          // negative
      ['kie', 'seedance-2.0-mini', { resolution: '480p' }, { type: 'perImage', verifiedOn: '2026-11-20' }]); // type changed
    const reshaped = findIn(remote, 'kie', 'seedance-2.0', { resolution: '480p' });                                      // shape changed
    reshaped.pricing = { type: 'perSecond', usd: 0.5, extra: 1 };
    reshaped.verifiedOn = '2026-11-20';
    remote.entries.push({ ...clone(remote.entries[0]), model: 'not-in-this-install', verifiedOn: '2026-11-20' });
    const e = make(t, { remote: { status: 200, json: remote } });
    const mini = byProvider(await quote(e));
    approx(mini.replicate.usd, 0.25);
    approx(mini.kie.usd, 0.095);
    approx(mini.wavespeed.usd, 0.27);
    approx(mini.fal.usd, 0.3605);
    assert.equal(mini.kie.verifiedOn, '2026-11-18');
    const r720 = byProvider(await quote(e, 'seedance-2.0-mini', '--res', '720p', '--duration', '5'));
    approx(r720.replicate.usd, 0.45, 1e-6);
    assert.equal(r720.replicate.verifiedOn, '2026-11-10');
    const full = byProvider(await quote(e, 'seedance-2.0', '--res', '480p', '--duration', '5'));
    approx(full.kie.usd, 0.475);
    assert.equal(full.kie.verifiedOn, '2026-11-18');
    assert.equal(remoteCalls(e).length, 1, 'the cache served the later quotes');
  });

  test('a remote row for a model this install does not know adds no quote', async (t) => {
    const remote = clone(NEWER);
    remote.entries.push({ ...clone(remote.entries[0]), model: 'not-in-this-install', verifiedOn: '2026-11-20' });
    const e = make(t, { remote: { status: 200, json: remote } });
    const withRemote = await quote(e);
    approx(replicate(withRemote).usd, 0.25);
    assert.equal(withRemote.json.quotes.length, 4);
  });
});

describe('prices and run use it', () => {
  test('`prices <model>` lists the remote price type, date and age', async (t) => {
    const e = make(t);
    const r = await e.run(['prices', 'seedance-2.0-mini', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const row = r.json.entries.find((x) => x.provider === 'replicate' && x.when.resolution === '480p');
    assert.deepEqual(row.pricing, { type: 'perSecond', usd: 0.05 });
    assert.equal(row.verifiedOn, '2026-11-20');
    assert.equal(row.ageDays, 1);
    const kie = r.json.entries.find((x) => x.provider === 'kie' && x.when.resolution === '480p');
    assert.equal(kie.verifiedOn, '2026-11-18');
    assert.equal(remoteCalls(e).length, 1);
  });

  test('`prices --check` compares the updated table (bundledUsd is the remote price)', async (t) => {
    const e = make(t);
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const x = r.json.results.find((y) => y.provider === 'replicate' && y.model === 'seedance-2.0-mini' && y.when.resolution === '480p');
    approx(x.bundledUsd, 0.05);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('`run --dry-run` estimates with the remote price and says where it came from', async (t) => {
    const e = make(t, { env: keysFor('replicate'), routes: routesFor({ replicate: {} }) });
    const r = await e.run(runArgs(...MINI, '--dry-run'));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.provider, 'replicate');
    approx(r.json.estimateUsd, 0.25);
    assert.equal(r.json.priceSource, 'bundled');
    assert.equal(r.json.verifiedOn, '2026-11-20');
    assert.equal(submitCalls(e.calls).length, 0);
  });

  test('`run` checks its cost limit against the remote price: $0.25 is over a $0.22 limit (the bundled $0.20 is not)', async (t) => {
    const e = make(t, { env: keysFor('replicate'), routes: routesFor({ replicate: {} }) });
    const r = await e.run(runArgs(...MINI, '--max-cost', '0.22'));
    assert.equal(r.code, 4, r.stderr);
    assert.equal(r.error.code, 'over_limit');
    assert.equal(submitCalls(e.calls).length, 0);
  });
});

describe('commands that do not price never fetch it', () => {
  const COMMANDS = [['models'], ['models', '--search', 'seedream'], ['spend'], ['config', 'show'], ['config', 'list'], ['config', 'path'],
    ['--version'], ['--help'], ['providers']];
  for (const argv of COMMANDS) {
    test(`cheapgen ${argv.join(' ')}`, async (t) => {
      const e = createEnvironment(t, { env: ON, routes: [] });   // no route: any request fails the test
      await e.run(argv);
      assert.equal(e.calls.length, 0);
    });
  }

  test('`config set` does not either', async (t) => {
    const e = createEnvironment(t, { env: ON, routes: [] });
    await e.run(['config', 'set', 'maxCostPerRun', '0.5']);
    assert.equal(e.calls.length, 0);
  });
});

describe('what is sent', () => {
  test('one anonymous GET: no Authorization header, no key, no user data, no body', async (t) => {
    const e = make(t, { env: keysFor('replicate'), routes: routesFor({ replicate: {} }) });
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    const calls = remoteCalls(e);
    assert.equal(calls.length, 1);
    const [c] = calls;
    assert.equal(c.method, 'GET');
    assert.equal(c.body, undefined);
    const text = JSON.stringify(c).toLowerCase();
    assert.ok(!('authorization' in c.headers) && !('x-api-key' in c.headers) && !('cookie' in c.headers), JSON.stringify(c.headers));
    for (const secret of [...Object.values(KEYS), e.home, e.cwd, 'seedance']) {
      assert.ok(!text.includes(secret.toLowerCase()), `the request carries ${secret}`);
    }
  });

  test('requests to the remote file are the only ones made without keys', async (t) => {
    const e = make(t);
    await quote(e);
    assert.deepEqual(e.calls.map((c) => c.url), [REMOTE_URL]);
  });
});

describe('the cache', () => {
  test('a successful fetch is written to ~/.cheapgen/cache/prices.json as { fetchedAt, prices }', async (t) => {
    const e = make(t);
    await quote(e);
    const file = JSON.parse(fs.readFileSync(cachePath(e), 'utf8'));
    assert.deepEqual(file.prices, NEWER);
    assert.equal(new Date(file.fetchedAt).getTime(), e.clock.ms);
  });

  test('within 24 hours there is no request, and the cached price is used', async (t) => {
    const e = make(t);
    await quote(e);
    e.setNow(e.clock.ms + 23 * HOUR + 59 * 60_000);
    const r = await quote(e);
    assert.equal(remoteCalls(e).length, 1);
    approx(replicate(r).usd, 0.25);
    assert.equal(replicate(r).verifiedOn, '2026-11-20');
  });

  test('a cache written by an earlier process is used within 24 hours: no request, the cached price', async (t) => {
    const first = make(t);
    await quote(first);
    const later = make(t, { remote: { status: 500 } });
    fs.mkdirSync(path.dirname(cachePath(later)), { recursive: true });
    fs.copyFileSync(cachePath(first), cachePath(later));
    const r = await quote(later);
    approx(replicate(r).usd, 0.25);
    assert.equal(remoteCalls(later).length, 0);
  });

  test('after 24 hours it asks again and uses the new answer', async (t) => {
    const later = remoteTable([...REPLICATE_480, { usd: 0.06, verifiedOn: '2026-11-22' }]);
    const e = make(t, { remote: [{ status: 200, json: NEWER }, { status: 200, json: later }] });
    await quote(e);
    e.setNow('2026-11-22T12:01:00Z');
    const r = await quote(e);
    assert.equal(remoteCalls(e).length, 2);
    approx(replicate(r).usd, 0.30);
    assert.equal(replicate(r).verifiedOn, '2026-11-22');
  });

  test('a new answer replaces the cache, so the next quote within 24 hours uses it', async (t) => {
    const later = remoteTable([...REPLICATE_480, { usd: 0.06, verifiedOn: '2026-11-22' }]);
    const e = make(t, { remote: [{ status: 200, json: NEWER }, { status: 200, json: later }] });
    await quote(e);
    e.setNow('2026-11-22T12:01:00Z');
    await quote(e);
    e.setNow('2026-11-22T20:00:00Z');
    approx(replicate(await quote(e)).usd, 0.30);
    assert.equal(remoteCalls(e).length, 2);
  });

  test('a cache that cannot be parsed or has no prices is ignored, and the file is fetched', async (t) => {
    for (const junk of ['not json {', '[]', '"text"', '{}', '{"fetchedAt":"2026-11-21T11:00:00Z"}', '{"fetchedAt":"2026-11-21T11:00:00Z","prices":"x"}']) {
      const e = make(t);
      fs.mkdirSync(path.dirname(cachePath(e)), { recursive: true });
      fs.writeFileSync(cachePath(e), junk);
      const r = await quote(e);
      assert.equal(r.code, 0, `${junk}: ${r.stderr}`);
      assert.equal(r.stderr, '', junk);
      approx(replicate(r).usd, 0.25);
      assert.equal(remoteCalls(e).length, 1, junk);
    }
  });

  test('a cache that cannot be written does not fail the command', async (t) => {
    const e = make(t);
    fs.mkdirSync(path.join(e.home, '.cheapgen'), { recursive: true });
    fs.writeFileSync(path.join(e.home, '.cheapgen', 'cache'), 'a file where the cache directory should be');
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    approx(replicate(r).usd, 0.25);
  });
});

describe('when the fetch fails', () => {
  const FAILURES = {
    'the fetch throws': { error: new TypeError('fetch failed') },
    'the request times out': { timeout: true },
    // A good table with an error status: the status alone must make it unusable.
    'HTTP 500': { status: 500, json: NEWER },
    'HTTP 404': { status: 404, json: NEWER },
    'HTTP 500 with an error page': { status: 500, body: 'Internal Server Error' },
    'a body that is not JSON': { status: 200, body: '<html>rate limited</html>' },
    'an empty body': { status: 200, body: '' },
    'JSON that is not a price table': { status: 200, json: { hello: 'world' } },
    'schemaVersion 2': { status: 200, json: { ...NEWER, schemaVersion: 2 } },
    // Valid JSON that would apply, but over 2 MB: the size alone must make it unusable.
    'a body over 2 MB': { status: 200, body: JSON.stringify({ ...NEWER, padding: 'x'.repeat(3 * 1024 * 1024) }) },
  };
  for (const [what, remote] of Object.entries(FAILURES)) {
    test(`${what}: the bundled price is used, the command succeeds, and nothing is printed to stderr`, async (t) => {
      const e = make(t, { remote });
      const r = await quote(e);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, '');
      assert.equal(e.allOutput().toLowerCase().includes('prices.json'), false, 'no mention of the fetch');
      approx(replicate(r).usd, 0.2);
      assert.equal(replicate(r).verifiedOn, '2026-11-10');
      assert.equal(r.json.warnings.length, 0);
      assert.equal(remoteCalls(e).length, 1);
    });
  }

  test('a body under 2 MB (1.5 MB of padding) is accepted', async (t) => {
    const e = make(t, { remote: { status: 200, body: JSON.stringify({ ...NEWER, padding: 'x'.repeat(1_500_000) }) } });
    approx(replicate(await quote(e)).usd, 0.25);
  });

  test('the human output of a quote is the same as without the remote file', async (t) => {
    const e = make(t, { remote: { error: new TypeError('fetch failed') } });
    const r = await e.run(['quote', ...MINI]);
    const base = await createEnvironment(t).run(['quote', ...MINI]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, base.stdout);
    assert.equal(r.stderr, '');
  });

  test('`prices` and a dry run finish normally too', async (t) => {
    const e = make(t, { remote: { error: new TypeError('fetch failed') }, env: keysFor('replicate'), routes: routesFor({ replicate: {} }) });
    const p = await e.run(['prices', 'seedance-2.0-mini', '--json']);
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.stderr, '');
    const d = await e.run(runArgs(...MINI, '--dry-run'));
    assert.equal(d.code, 0, d.stderr);
    assert.equal(d.stderr, '');
    approx(d.json.estimateUsd, 0.2);
  });

  test('no retry within the hour: 59 minutes later there is no second request, 61 minutes later there is', async (t) => {
    const e = make(t, { remote: [{ error: new TypeError('fetch failed') }, { error: new TypeError('fetch failed') }, { status: 200, json: NEWER }] });
    await quote(e);
    assert.equal(remoteCalls(e).length, 1);
    e.setNow(e.clock.ms + 59 * 60_000);
    approx(replicate(await quote(e)).usd, 0.2);
    assert.equal(remoteCalls(e).length, 1, 'still inside the hour');
    e.setNow(e.clock.ms + 2 * 60_000);          // 61 minutes after the failure
    approx(replicate(await quote(e)).usd, 0.2);
    assert.equal(remoteCalls(e).length, 2, 'the hour is over');
    e.setNow(e.clock.ms + 61 * 60_000);
    approx(replicate(await quote(e)).usd, 0.25);
    assert.equal(remoteCalls(e).length, 3);
  });

  test('a non-200 answer is not retried within the hour either', async (t) => {
    const e = make(t, { remote: [{ status: 503, json: NEWER }, { status: 200, json: NEWER }] });
    await quote(e);
    e.setNow(e.clock.ms + 30 * 60_000);
    await quote(e);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('each command in the hour skips the request, not only quote', async (t) => {
    const e = make(t, { remote: { error: new TypeError('fetch failed') } });
    await quote(e);
    e.setNow(e.clock.ms + 10 * 60_000);
    await e.run(['prices', 'seedance-2.0-mini', '--json']);
    await e.run(['prices', '--check', '--json']);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('the stale cache is still used after a failure, whatever its age; the failure is not retried within the hour', async (t) => {
    const e = make(t, { remote: [{ status: 200, json: NEWER }, { error: new TypeError('fetch failed') }, { status: 200, json: NEWER }] });
    await quote(e);
    e.setNow(e.clock.ms + 3 * DAY);
    const stale = await quote(e);
    assert.equal(stale.code, 0, stale.stderr);
    assert.equal(stale.stderr, '');
    approx(replicate(stale).usd, 0.25, 1e-6, 'the 3 day old cache, not the bundled price');
    assert.equal(replicate(stale).verifiedOn, '2026-11-20');
    assert.equal(remoteCalls(e).length, 2);
    e.setNow(e.clock.ms + 30 * 60_000);
    approx(replicate(await quote(e)).usd, 0.25);
    assert.equal(remoteCalls(e).length, 2, 'no retry within the hour');
    e.setNow(e.clock.ms + 31 * 60_000);
    await quote(e);
    assert.equal(remoteCalls(e).length, 3);
  });

  test('a cache of any age is used after an unusable answer too (a 400 day old cache, a 500)', async (t) => {
    const e = make(t, { remote: [{ status: 200, json: NEWER }, { status: 500, json: remoteTable([...REPLICATE_480, { usd: 0.9, verifiedOn: '2026-11-21' }]) }] });
    await quote(e);
    e.setNow(e.clock.ms + 400 * DAY);
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    approx(replicate(r).usd, 0.25);
  });
});

describe('turning it off', () => {
  const bundledQuote = async (e) => {
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '', 'no warning, for example about an unknown config key');
    approx(replicate(r).usd, 0.2);
    assert.equal(replicate(r).verifiedOn, '2026-11-10');
    assert.equal(remoteCalls(e).length, 0, 'no request for the price file');
    return r;
  };

  test('on by default: with no setting and no variable the file is fetched', async (t) => {
    const e = make(t);
    delete e.env.CHEAPGEN_PRICE_UPDATES;
    approx(replicate(await quote(e)).usd, 0.25);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('"1" and "true" leave it on', async (t) => {
    for (const value of ['1', 'true', 'on']) {
      const e = make(t, { env: { CHEAPGEN_PRICE_UPDATES: value } });
      approx(replicate(await quote(e)).usd, 0.25);
      assert.equal(remoteCalls(e).length, 1, value);
    }
  });

  for (const value of ['0', 'false', 'off']) {
    test(`CHEAPGEN_PRICE_UPDATES=${value}: no request and the bundled prices, for quote, prices and run`, async (t) => {
      const e = make(t, { env: { CHEAPGEN_PRICE_UPDATES: value, ...keysFor('replicate') }, routes: routesFor({ replicate: {} }) });
      await bundledQuote(e);
      const p = await e.run(['prices', 'seedance-2.0-mini', '--json']);
      assert.equal(p.json.entries.find((x) => x.provider === 'replicate' && x.when.resolution === '480p').verifiedOn, '2026-11-10');
      const d = await e.run(runArgs(...MINI, '--dry-run'));
      approx(d.json.estimateUsd, 0.2);
      assert.equal(remoteCalls(e).length, 0);
    });
  }

  test('config priceUpdates: false (user file): no request', async (t) => {
    await bundledQuote(make(t, { userConfig: { priceUpdates: false }, env: { CHEAPGEN_PRICE_UPDATES: undefined } }));
  });

  test('config priceUpdates: false (project file): no request', async (t) => {
    const e = make(t, { projectConfig: { priceUpdates: false }, env: { CHEAPGEN_PRICE_UPDATES: undefined } });
    await bundledQuote(e);
  });

  test('config priceUpdates: false stops `prices` and `run --dry-run` too', async (t) => {
    const e = make(t, { userConfig: { priceUpdates: false }, env: { CHEAPGEN_PRICE_UPDATES: undefined, ...keysFor('replicate') },
      routes: routesFor({ replicate: {} }) });
    await e.run(['prices', '--json']);
    const d = await e.run(runArgs(...MINI, '--dry-run'));
    approx(d.json.estimateUsd, 0.2);
    assert.equal(remoteCalls(e).length, 0);
  });

  test('config priceUpdates: true leaves it on', async (t) => {
    const e = make(t, { userConfig: { priceUpdates: true }, env: { CHEAPGEN_PRICE_UPDATES: undefined } });
    approx(replicate(await quote(e)).usd, 0.25);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('the environment variable wins over the config: "0" beats priceUpdates: true', async (t) => {
    await bundledQuote(make(t, { userConfig: { priceUpdates: true }, env: { CHEAPGEN_PRICE_UPDATES: '0' } }));
  });

  test('turned off, a cache from earlier is not used either', async (t) => {
    const first = make(t);
    await quote(first);                                  // fills the cache in first.home
    const e = make(t, { env: { CHEAPGEN_PRICE_UPDATES: 'off' } });
    fs.mkdirSync(path.dirname(cachePath(e)), { recursive: true });
    fs.copyFileSync(cachePath(first), cachePath(e));
    await bundledQuote(e);
  });
});

describe('config set priceUpdates', () => {
  const stored = (e) => JSON.parse(fs.readFileSync(e.userConfigPath, 'utf8'));

  test('`config set priceUpdates false` is accepted and written as a boolean', async (t) => {
    const e = createEnvironment(t);
    const r = await e.run(['config', 'set', 'priceUpdates', 'false', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(stored(e).priceUpdates, false);
    assert.equal(r.stderr, '', 'no "unknown setting" warning');
  });

  test('`config set priceUpdates true` too', async (t) => {
    const e = createEnvironment(t);
    assert.equal((await e.run(['config', 'set', 'priceUpdates', 'true'])).code, 0);
    assert.equal(stored(e).priceUpdates, true);
  });

  test('config show lists priceUpdates: true by default, false after it is set', async (t) => {
    const e = createEnvironment(t);
    assert.equal((await e.run(['config', 'show'])).json.settings.priceUpdates, true);
    await e.run(['config', 'set', 'priceUpdates', 'false']);
    const r = await e.run(['config', 'show']);
    assert.equal(r.json.settings.priceUpdates, false);
    assert.equal(r.stderr, '');
  });

  test('a stored false then really stops the fetch', async (t) => {
    const e = make(t, { env: { CHEAPGEN_PRICE_UPDATES: undefined } });
    assert.equal((await e.run(['config', 'set', 'priceUpdates', 'false'])).code, 0);
    const r = await quote(e);
    approx(replicate(r).usd, 0.2);
    assert.equal(remoteCalls(e).length, 0);
  });

  for (const bad of ['maybe', 'yes', '0', '1', '"false"', 'null', '[true]']) {
    test(`a value that is not true or false (${bad}) is a usage error, and nothing is stored`, async (t) => {
      const e = createEnvironment(t);
      const r = await e.run(['config', 'set', 'priceUpdates', bad, '--json']);
      assert.equal(r.code, 2);
      assert.equal(r.error.code, 'usage');
      assert.match(r.error.message, /priceUpdates/);
      assert.match(r.error.message, /true or false/);
      assert.equal(fs.existsSync(e.userConfigPath) && 'priceUpdates' in stored(e), false);
    });
  }
});

describe('through MCP', () => {
  test('a quote uses the updated price, source "bundled" and the remote date; the second quote needs no new request', async (t) => {
    const h = await startMcp(t, { env: ON, routes: [remoteRoute()] });
    await h.useLegacy();
    const args = { model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn', resolution: '480p', duration: 5 };
    const sc = await h.quote(args);
    const q = Object.fromEntries(sc.quotes.map((x) => [x.provider, x]));
    approx(q.replicate.usd, 0.25);
    assert.equal(q.replicate.source, 'bundled');
    assert.equal(q.replicate.verifiedOn, '2026-11-20');
    approx(q.kie.usd, 0.095);
    await h.quote({ ...args, duration: 6 });
    assert.equal(h.e.calls.filter((c) => c.url === REMOTE_URL).length, 1);
  });

  test('with updates off the MCP quote is the bundled price and makes no request', async (t) => {
    const h = await startMcp(t, { env: { CHEAPGEN_PRICE_UPDATES: 'off' }, routes: [] });
    await h.useLegacy();
    const sc = await h.quote({ model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn', resolution: '480p', duration: 5 });
    approx(sc.quotes.find((x) => x.provider === 'replicate').usd, 0.2);
    assert.equal(h.e.calls.length, 0);
  });

  test('an MCP quote survives a failing fetch', async (t) => {
    const h = await startMcp(t, { env: ON, routes: [remoteRoute({ error: new TypeError('fetch failed') })] });
    await h.useLegacy();
    const sc = await h.quote({ model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn', resolution: '480p', duration: 5 });
    approx(sc.quotes.find((x) => x.provider === 'replicate').usd, 0.2);
    assert.equal(h.out.stderr, '');
  });
});

describe('mergePriceUpdates: values that must not change, and divisors', () => {
  const withPricing = (e, pricing) => remoteOf(rem(e, { pricing }));

  test('a changed text field inside pricing (a Kie row name) is ignored', async () => {
    const e = pricedEntry({ provider: 'kie', model: 'kfee', pricing: { type: 'perImage', usd: 0.02,
      inputFee: { usdPerImage: 0.001, kieDescription: 'row A' } } });
    const b = { schemaVersion: 1, entries: [e] };
    const out = await merge(b, withPricing(e, { type: 'perImage', usd: 0.03, inputFee: { usdPerImage: 0.001, kieDescription: 'row B' } }));
    assert.deepEqual(out, b);
  });

  test('a changed true/false field inside pricing is ignored', async () => {
    const e = pricedEntry({ model: 'mp', pricing: { type: 'perMegapixel', usdPerRun: 0.015, usdPerOutputMp: 0.015, mpDefinition: 1048576, roundUp: true } });
    const b = { schemaVersion: 1, entries: [e] };
    assert.deepEqual(await merge(b, withPricing(e, { ...e.pricing, usdPerRun: 0.02, roundUp: false })), b);
  });

  test('a nested source link and date may change', async () => {
    const pricing = clone(B.flux.pricing);
    pricing.usd = 0.035;
    pricing.inputFee.sourceUrl = 'https://example.test/new';
    pricing.inputFee.verifiedOn = '2026-11-19';
    const out = await merge(bundled(), remoteOf(rem(B.flux, { pricing })));
    assert.deepEqual(out.entries[2].pricing, pricing);
  });

  for (const [what, e, pricing] of [
    ['mpDefinition 0', pricedEntry({ model: 'mp0', pricing: { type: 'perMegapixel', usdPerRun: 0.015, usdPerOutputMp: 0.015, mpDefinition: 1048576, roundUp: true } }),
      { type: 'perMegapixel', usdPerRun: 0, usdPerOutputMp: 0, mpDefinition: 0, roundUp: true }],
    ['fps 0', B.token, { type: 'perToken', usdPer1kTokens: 0.012, fps: 0 }],
  ]) {
    test(`a divisor of 0 (${what}) is ignored`, async () => {
      const b = { schemaVersion: 1, entries: [clone(e)] };
      assert.deepEqual(await merge(b, withPricing(e, pricing)), b);
    });
  }

  test('a null that stays null is accepted', async () => {
    const e = pricedEntry({ model: 'nul', pricing: { type: 'perSecond', usd: 0.04, cap: null } });
    const out = await merge({ schemaVersion: 1, entries: [e] }, withPricing(e, { type: 'perSecond', usd: 0.05, cap: null }));
    assert.equal(out.entries[0].pricing.usd, 0.05);
  });
});

describe('bundledPrice: a cost that is not a number is unknown', () => {
  test('an infinite unit price gives usd null with a reason, not Infinity', async () => {
    const { bundledPrice } = await import('../src/pricing/index.js');
    const catalog = { prices: { schemaVersion: 1, entries: [pricedEntry({ model: 'inf', pricing: { type: 'perSecond', usd: Number.POSITIVE_INFINITY } })] },
      frameSizes: {} };
    const p = bundledPrice(catalog, 'replicate', { model: 'inf', mode: 'text-to-video', resolution: '480p', duration: 5, aspectRatio: '16:9' }, NOW);
    assert.equal(p.usd, null);
    assert.ok(p.reason);
  });
});

describe('a failed download is remembered for the hour even when the cache cannot be written', () => {
  test('a file where the cache folder should be: one request, then none within the hour', async (t) => {
    const e = make(t, { remote: { error: new TypeError('fetch failed') } });
    fs.mkdirSync(path.join(e.home, '.cheapgen'), { recursive: true });
    fs.writeFileSync(path.join(e.home, '.cheapgen', 'cache'), 'not a folder');
    await quote(e);
    e.setNow(e.clock.ms + 30 * 60_000);
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(remoteCalls(e).length, 1);
    e.setNow(e.clock.ms + 31 * 60_000);
    await quote(e);
    assert.equal(remoteCalls(e).length, 2);
  });
});

describe('the stale-price warning when updates are on', () => {
  // The daily job only re-dates a price when it changes, so an unchanged price grows old. The
  // warning means "this install's table may be old": quiet when the table came from GitHub within
  // 14 days, back when it didn't.
  const LATER = '2026-12-31T00:00:00Z';     // every fixture date is over 14 days old by then

  test('a table downloaded today: old but unchanged prices give no warning', async (t) => {
    const e = make(t, { now: LATER });
    const r = await quote(e);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.warnings ?? [], []);
    assert.equal(remoteCalls(e).length, 1);
  });

  test('a cached table 10 days old: still no warning', async (t) => {
    const e = make(t, { now: '2026-12-21T00:00:00Z', remote: [{ status: 200, json: NEWER }, { error: new TypeError('fetch failed') }] });
    await quote(e);
    e.setNow(LATER);
    const r = await quote(e);
    assert.deepEqual(r.json.warnings ?? [], []);
  });

  test('a cached table 20 days old and no answer now: the warning is back', async (t) => {
    const e = make(t, { now: '2026-12-11T00:00:00Z', remote: [{ status: 200, json: NEWER }, { error: new TypeError('fetch failed') }] });
    await quote(e);
    e.setNow(LATER);
    const r = await quote(e);
    assert.ok((r.json.warnings ?? []).length > 0, 'expected a stale-price warning');
  });

  test('no table from GitHub at all: the warning is back', async (t) => {
    const e = make(t, { now: LATER, remote: { error: new TypeError('fetch failed') } });
    const r = await quote(e);
    assert.ok((r.json.warnings ?? []).length > 0, 'expected a stale-price warning');
  });

  test('updates off: the warning as before', async (t) => {
    const e = make(t, { now: LATER, env: { CHEAPGEN_PRICE_UPDATES: '0' } });
    const r = await quote(e);
    assert.ok((r.json.warnings ?? []).length > 0, 'expected a stale-price warning');
    assert.equal(remoteCalls(e).length, 0);
  });
});
