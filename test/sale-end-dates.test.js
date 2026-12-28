// Sales with an end date (docs/features/sale-end-dates/spec.md): src/pricing/sale.js, quotes, the
// price cache, `prices`, `prices --check`, the MCP quote tool and remote price updates.
//
// Prices are frozen rows made here (test/helpers/sales.js). The Kie 720p Seedance 2.6 Flash row is
// $0.11/s until 2027-01-31T16:00:00Z and $0.1375/s after, so 5 seconds cost $0.55, then $0.6875.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEnvironment, keysFor, quoteArgs, approx, PROMPT } from './helpers/harness.js';
import { routesFor } from './helpers/providers.js';
import { kieRoutes, row as listRow } from './helpers/kie-price-list.js';
import { startMcp } from './helpers/mcp.js';
import { END, NEW_YEAR, VERIFIED, row, onSale, saleDataDir } from './helpers/sales.js';
import { loadCatalog, DEFAULT_DATA_DIR } from '../src/catalog.js';
import { bundledPrice } from '../src/pricing/index.js';
import { buildCanonicalRequest } from '../src/request.js';
import { mergePriceUpdates, PRICES_URL } from '../src/pricing/remote.js';

// Imported inside each test, so a missing module fails those tests and not the whole file.
const saleModule = () => import('../src/pricing/sale.js');
const usableSale = async (entry) => (await saleModule()).usableSale(entry);
const priceAt = async (entry, now) => (await saleModule()).priceAt(entry, now);

const BEFORE = '2027-01-10T12:00:00Z';
const LAST_MS = '2027-01-31T15:59:59.999Z';
const AFTER = '2027-02-02T12:00:00Z';

const deepFreeze = (x) => {
  if (x !== null && typeof x === 'object') { Object.values(x).forEach(deepFreeze); Object.freeze(x); }
  return x;
};
const clone = (x) => structuredClone(x);
const byProvider = (r) => Object.fromEntries(r.json.quotes.map((q) => [q.provider, q]));

const KIE_720 = 'bytedance/seedance-2-6-flash, 720p no video';
const FLASH = ['seedance-2.6-flash', '--res', '720p', '--duration', '5'];
const kie720 = (o = {}) => onSale(0.11, 0.1375, { live: { kieDescription: KIE_720, unlisted: VERIFIED }, ...o });
const replicate720 = (usd = 0.12) => row({ provider: 'replicate', pricing: { type: 'perSecond', usd } });
/** WaveSpeed answers one price per request: 5 seconds are $1.00 on sale and $1.25 at the regular price. */
const wave720 = (o = {}) => onSale(0.2, 0.25, { provider: 'wavespeed', ...o });

// ---------------------------------------------------------------------------------------------
// src/pricing/sale.js

const SALE = { endsAt: END, regular: 0.1375 };
const TYPES = [
  ['perSecond', { type: 'perSecond', usd: 0.11, billedSeconds: 'inputPlusOutput' }, 'usd'],
  ['perImage', { type: 'perImage', usd: 0.038, inputFee: { usdPerImage: 0.01 } }, 'usd'],
  ['perToken', { type: 'perToken', usdPer1kTokens: 0.007, fps: 24 }, 'usdPer1kTokens'],
];

const UNUSABLE = [
  ['no endsAt', { regular: 0.1375 }],
  ['a date only', { endsAt: '2027-01-31', regular: 0.1375 }],
  ['no Z', { endsAt: '2027-01-31T16:00:00', regular: 0.1375 }],
  ['an offset instead of Z', { endsAt: '2027-01-31T16:00:00+00:00', regular: 0.1375 }],
  ['milliseconds', { endsAt: '2027-01-31T16:00:00.000Z', regular: 0.1375 }],
  ['no seconds', { endsAt: '2027-01-31T16:00Z', regular: 0.1375 }],
  ['a space instead of T', { endsAt: '2027-01-31 16:00:00Z', regular: 0.1375 }],
  ['a leading space', { endsAt: ` ${END}`, regular: 0.1375 }],
  ['February 30', { endsAt: '2027-02-30T00:00:00Z', regular: 0.1375 }],
  ['April 31', { endsAt: '2027-04-31T00:00:00Z', regular: 0.1375 }],
  ['month 13', { endsAt: '2027-13-01T00:00:00Z', regular: 0.1375 }],
  ['hour 25', { endsAt: '2027-01-31T25:00:00Z', regular: 0.1375 }],
  ['minute 60', { endsAt: '2027-01-31T16:60:00Z', regular: 0.1375 }],
  ['endsAt as a number', { endsAt: Date.parse(END), regular: 0.1375 }],
  ['no regular price', { endsAt: END }],
  ['a regular price of 0', { endsAt: END, regular: 0 }],
  ['a negative regular price', { endsAt: END, regular: -0.1 }],
  ['a regular price as a string', { endsAt: END, regular: '0.1375' }],
  ['a regular price of NaN', { endsAt: END, regular: Number.NaN }],
  ['an infinite regular price', { endsAt: END, regular: Number.POSITIVE_INFINITY }],
  ['a null regular price', { endsAt: END, regular: null }],
];

describe('sale.js: usableSale', () => {
  for (const [type, pricing] of TYPES) {
    test(`a ${type} row with a good sale gives that sale`, async () => {
      assert.deepEqual(await usableSale(deepFreeze(row({ pricing: clone(pricing), sale: { ...SALE } }))), SALE);
    });
  }

  test('a row without a sale, or with a sale that is not an object, gives null', async () => {
    assert.equal(await usableSale(row()), null);
    for (const sale of [null, undefined, END, 0.1375, true, []]) {
      assert.equal(await usableSale(row({ sale })), null, `sale: ${JSON.stringify(sale)}`);
    }
  });

  for (const [what, sale] of UNUSABLE) {
    test(`${what}: null`, async () => {
      assert.equal(await usableSale(row({ sale })), null);
    });
  }

  for (const pricing of [{ type: 'perMegapixel', usd: 0.01 }, { type: 'tiered', usd: 0.01 }, { type: 'perRequest', usd: 0.01 }]) {
    test(`a sale on a ${pricing.type} price is not supported: null`, async () => {
      assert.equal(await usableSale(row({ pricing, sale: { ...SALE } })), null);
    });
  }
});

describe('sale.js: priceAt', () => {
  for (const [type, pricing, field] of TYPES) {
    const entry = () => deepFreeze(row({ pricing: clone(pricing), sale: { ...SALE }, notes: 'a note', live: { kieDescription: 'x' } }));

    test(`${type}: the entry itself while the sale is on, to the last millisecond`, async () => {
      const e = entry();
      assert.equal(await priceAt(e, new Date(BEFORE)), e);
      assert.equal(await priceAt(e, new Date(LAST_MS)), e);
    });

    test(`${type}: from endsAt on, a copy with the regular ${field} and no sale; all else stays; the input is unchanged`, async () => {
      const e = entry();
      const before = clone(e);
      const { sale, ...rest } = before;
      const want = { ...rest, pricing: { ...pricing, [field]: sale.regular } };
      for (const now of [END, AFTER]) {
        const out = await priceAt(e, new Date(now));
        assert.deepEqual(out, want, now);
        assert.ok(!('sale' in out), now);
        assert.notEqual(out, e);
      }
      assert.deepEqual(e, before);
    });
  }

  test('the entry itself when there is no sale or an unusable one, however late', async () => {
    const plain = row();
    assert.equal(await priceAt(plain, new Date('2030-01-01T00:00:00Z')), plain);
    for (const [what, sale] of UNUSABLE) {
      const e = row({ sale });
      assert.equal(await priceAt(e, new Date('2030-01-01T00:00:00Z')), e, what);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// bundledPrice

describe('bundledPrice prices the entry as of `now`', () => {
  const catalog = () => ({ ...loadCatalog(DEFAULT_DATA_DIR), prices: deepFreeze({ schemaVersion: 1, entries: [kie720()] }) });
  const price = (now) => {
    const c = catalog();
    const request = buildCanonicalRequest('seedance-2.6-flash', { prompt: PROMPT, res: '720p' }, c, { cwd: process.cwd() });
    return bundledPrice(c, 'kie', request, new Date(now));
  };

  test('the sale price until endsAt, the regular price from it on', () => {
    approx(price(LAST_MS).usd, 0.55);
    const ended = price(END);
    approx(ended.usd, 0.6875);
    assert.equal(ended.entry.pricing.usd, 0.1375);
  });

  test('an unusable sale is ignored: the price stays the one in `pricing`', () => {
    const c = loadCatalog(DEFAULT_DATA_DIR);
    c.prices = { schemaVersion: 1, entries: [row({ sale: { endsAt: '2027-01-31', regular: 0.1375 } })] };
    const request = buildCanonicalRequest('seedance-2.6-flash', { prompt: PROMPT, res: '720p' }, c, { cwd: process.cwd() });
    approx(bundledPrice(c, 'kie', request, new Date(AFTER)).usd, 0.55);
  });
});

// ---------------------------------------------------------------------------------------------
// quote

/** A quote on a data dir with these rows, with no keys: every price is bundled and nothing is called. */
async function quoteAt(t, now, rows, args = FLASH) {
  const e = createEnvironment(t, { dataDir: saleDataDir(t, rows), now });
  const r = await e.run(quoteArgs(...args));
  assert.equal(r.code, 0, r.stderr);
  return r;
}

describe('quote: a bundled price', () => {
  for (const [label, now] of [['well before endsAt', BEFORE], ['one millisecond before endsAt', LAST_MS]]) {
    test(`${label}: the sale price, with sale.endsAt and sale.regularUsd for this request`, async (t) => {
      const q = byProvider(await quoteAt(t, now, [kie720(), replicate720()]));
      assert.equal(q.kie.source, 'bundled');
      approx(q.kie.usd, 0.55);
      assert.deepEqual(Object.keys(q.kie.sale ?? {}).sort(), ['endsAt', 'regularUsd']);
      assert.equal(q.kie.sale.endsAt, END);
      approx(q.kie.sale.regularUsd, 0.6875);
      approx(q.replicate.usd, 0.6);
      assert.ok(!('sale' in q.replicate), 'a row without a sale has no sale key');
    });
  }

  for (const [label, now] of [['exactly at endsAt', END], ['after endsAt', AFTER]]) {
    test(`${label}: the regular price and no sale key`, async (t) => {
      const q = byProvider(await quoteAt(t, now, [kie720()]));
      approx(q.kie.usd, 0.6875);
      assert.equal(q.kie.source, 'bundled');
      assert.equal(q.kie.verifiedOn, VERIFIED);
      assert.ok(!('sale' in q.kie));
    });
  }

  test('regularUsd follows the request: a longer video', async (t) => {
    const q = byProvider(await quoteAt(t, BEFORE, [kie720()], ['seedance-2.6-flash', '--res', '720p', '--duration', '10']));
    approx(q.kie.usd, 1.1);
    approx(q.kie.sale?.regularUsd, 1.375);
  });

  test('regularUsd keeps the other pricing fields: input seconds billed with the output', async (t) => {
    const video = onSale(0.066, 0.0825, { when: { resolution: '720p', videoInput: true }, pricing: { billedSeconds: 'inputPlusOutput' } });
    const q = byProvider(await quoteAt(t, BEFORE, [kie720(), video],
      [...FLASH, '--ref-video', 'https://example.com/move.mp4', '--input-seconds', '10']));
    approx(q.kie.usd, 0.99);
    approx(q.kie.sale?.regularUsd, 1.2375);
  });

  test('regularUsd keeps the input fee of an image edit', async (t) => {
    const edit = onSale(0.03, 0.05, { model: 'seedream-5-pro', mode: 'image-edit', when: { size: '1K' },
      pricing: { type: 'perImage', inputFee: { usdPerImage: 0.01 } } });
    const q = byProvider(await quoteAt(t, BEFORE, [edit], ['seedream-5-pro', '--image', 'https://example.com/a.png', '--aspect', '1:1']));
    approx(q.kie.usd, 0.04);
    approx(q.kie.sale?.regularUsd, 0.06);
  });

  test('a per-token sale: regularUsd at the regular token price', async (t) => {
    const token = row({ provider: 'fal', model: 'seedance-2.0-mini', when: { resolution: '480p' },
      pricing: { type: 'perToken', usdPer1kTokens: 0.007, fps: 24 }, sale: { endsAt: END, regular: 0.014 } });
    const args = ['seedance-2.0-mini', '--res', '480p', '--duration', '5'];
    const during = byProvider(await quoteAt(t, BEFORE, [token], args)).fal;
    const after = byProvider(await quoteAt(t, AFTER, [token], args)).fal;
    assert.ok(during.usd > 0, 'fal has a price');
    approx(during.sale?.regularUsd, during.usd * 2);
    approx(after.usd, during.usd * 2);
  });

  for (const [what, sale] of [['a date-only endsAt', { endsAt: '2027-01-31', regular: 0.1375 }],
    ['a regular price of 0', { endsAt: END, regular: 0 }]]) {
    test(`an unusable sale (${what}) is ignored before and after: price from pricing, no sale key`, async (t) => {
      for (const now of [BEFORE, AFTER]) {
        const q = byProvider(await quoteAt(t, now, [row({ sale })]));
        approx(q.kie.usd, 0.55, 1e-6, now);
        assert.ok(!('sale' in q.kie), now);
      }
    });
  }

  test('the cheapest provider changes when the sale ends', async (t) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, [kie720(), replicate720(0.12)]), now: BEFORE,
      env: keysFor('kie', 'replicate'), routes: routesFor({ kie: {}, replicate: {} }) });
    const during = await e.run(quoteArgs(...FLASH));
    assert.equal(during.json.chosen, 'kie');
    e.setNow(END);
    const after = await e.run(quoteArgs(...FLASH));
    assert.equal(after.json.chosen, 'replicate');
  });
});

describe('quote: the text', () => {
  const lineOf = (r, provider) => r.stdout.split('\n').find((l) => l.trim().startsWith(`${provider} `));
  const text = async (t, now, rows, args = FLASH) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, rows), now });
    const r = await e.run(['quote', ...args]);
    assert.equal(r.code, 0, r.stderr);
    return r;
  };

  test('shows "sale until <UTC date>" after the source and date, only on the row on sale', async (t) => {
    const r = await text(t, BEFORE, [kie720(), replicate720()]);
    assert.match(lineOf(r, 'kie'), /bundled 2026-12-25\W+sale until 2027-01-31\b/);
    assert.doesNotMatch(lineOf(r, 'replicate'), /sale until/);
  });

  test('the date is the UTC date of endsAt, at midnight too', async (t) => {
    const magi = onSale(0.04, 0.08, { provider: 'higgsfield', model: 'magi-2', when: { resolution: '1080p' }, endsAt: NEW_YEAR });
    const r = await text(t, '2026-12-28T12:00:00Z', [magi], ['magi-2']);
    assert.match(lineOf(r, 'higgsfield'), /sale until 2027-01-01\b/);
  });

  test('says nothing about a sale once it has ended', async (t) => {
    const r = await text(t, END, [kie720()]);
    assert.match(lineOf(r, 'kie'), /bundled 2026-12-25/);
    assert.doesNotMatch(r.stdout, /sale until/);
  });
});

// ---------------------------------------------------------------------------------------------
// Live and cached prices

const answer = (usd) => ({ status: 200, json: { code: 200, message: 'success', data: { price: usd, discounted_price: usd } } });
const waveRoutes = (usd) => routesFor({ wavespeed: usd === undefined ? {} : { live: answer(usd) } });
const waveEnv = (t, now, live, rows = [wave720()]) => createEnvironment(t, { dataDir: saleDataDir(t, rows), now,
  env: keysFor('wavespeed'), routes: waveRoutes(live) });
const waveQuote = async (e, args = FLASH) => {
  const r = await e.run(quoteArgs(...args));
  assert.equal(r.code, 0, r.stderr);
  return byProvider(r).wavespeed;
};

describe('quote: a live price', () => {
  for (const live of [1.0, 1.004, 0.996]) {
    test(`$${live} is within 0.5% of the $1.00 sale cost: it is the sale's price`, async (t) => {
      const q = await waveQuote(waveEnv(t, BEFORE, live));
      assert.equal(q.source, 'live');
      approx(q.usd, live);
      assert.equal(q.sale?.endsAt, END);
      approx(q.sale.regularUsd, 1.25);
    });
  }

  for (const live of [1.006, 0.994, 0.8, 1.25]) {
    test(`$${live} is not the sale's price: no sale key`, async (t) => {
      const q = await waveQuote(waveEnv(t, BEFORE, live));
      assert.equal(q.source, 'live');
      approx(q.usd, live);
      assert.ok(!('sale' in q));
    });
  }

  test('after the sale a live price is shown as answered, with no sale key, even when it still is the sale price', async (t) => {
    const q = await waveQuote(waveEnv(t, AFTER, 1.0));
    assert.equal(q.source, 'live');
    approx(q.usd, 1.0);
    assert.ok(!('sale' in q));
  });
});

describe('quote: a cached live price', () => {
  const AT_10 = '2027-01-31T10:00:00Z';

  test('read during the sale: used with the sale until it ends, then dropped for the regular bundled price', async (t) => {
    const e = waveEnv(t, AT_10, 1.0);
    assert.equal((await waveQuote(e)).source, 'live');
    e.setRoutes(waveRoutes());
    e.setNow(LAST_MS);
    const cached = await waveQuote(e);
    assert.equal(cached.source, 'cache');
    approx(cached.usd, 1.0);
    assert.equal(cached.sale?.endsAt, END);
    approx(cached.sale.regularUsd, 1.25);
    e.setNow(END);
    const ended = await waveQuote(e);
    assert.equal(ended.source, 'bundled');
    approx(ended.usd, 1.25);
    assert.ok(!('sale' in ended));
  });

  test('a cached price other than the sale\'s has no sale key, and is dropped at endsAt as well', async (t) => {
    const e = waveEnv(t, AT_10, 0.9);
    await waveQuote(e);
    e.setRoutes(waveRoutes());
    e.setNow(LAST_MS);
    const cached = await waveQuote(e);
    assert.equal(cached.source, 'cache');
    assert.ok(!('sale' in cached));
    e.setNow(END);
    const ended = await waveQuote(e);
    assert.equal(ended.source, 'bundled');
    approx(ended.usd, 1.25);
  });

  test('read during the sale: dropped at its end also when the table no longer has the sale', async (t) => {
    const dataDir = saleDataDir(t, [wave720()]);
    const e = createEnvironment(t, { dataDir, now: AT_10, env: keysFor('wavespeed'), routes: waveRoutes(1.0) });
    assert.equal((await waveQuote(e)).source, 'live');
    // What the daily job writes once the sale has ended.
    const regular = row({ provider: 'wavespeed', pricing: { type: 'perSecond', usd: 0.25 }, verifiedOn: '2027-01-31' });
    fs.writeFileSync(path.join(dataDir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries: [regular] }));
    e.setRoutes(waveRoutes());
    e.setNow('2027-01-31T17:00:00Z');
    const q = await waveQuote(e);
    assert.equal(q.source, 'bundled');
    approx(q.usd, 1.25);
  });

  for (const readAt of [END, '2027-01-31T17:00:00Z']) {
    test(`read after the sale ended (${readAt}): used as any cached price`, async (t) => {
      const e = waveEnv(t, readAt, 1.1);
      await waveQuote(e);
      e.setRoutes(waveRoutes());
      e.setNow('2027-01-31T20:00:00Z');
      const q = await waveQuote(e);
      assert.equal(q.source, 'cache');
      approx(q.usd, 1.1);
      assert.ok(!('sale' in q));
    });
  }

  for (const [what, entry] of [
    ['without a sale', row({ provider: 'wavespeed', pricing: { type: 'perSecond', usd: 0.2 } })],
    ['with an unusable sale', row({ provider: 'wavespeed', pricing: { type: 'perSecond', usd: 0.2 },
      sale: { endsAt: '2027-01-31', regular: 0.25 } })],
  ]) {
    test(`a row ${what} keeps its cached price past that instant`, async (t) => {
      const e = waveEnv(t, AT_10, 0.9, [entry]);
      await waveQuote(e);
      e.setRoutes(waveRoutes());
      e.setNow('2027-01-31T17:00:00Z');
      const q = await waveQuote(e);
      assert.equal(q.source, 'cache');
      approx(q.usd, 0.9);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// MCP

describe('MCP quote', () => {
  const args = { model: 'seedance-2.6-flash', prompt: PROMPT, resolution: '720p', duration: 5 };
  const start = async (t, now) => {
    const h = await startMcp(t, { dataDir: saleDataDir(t, [kie720()]), now, env: keysFor('kie'), routes: routesFor({ kie: {} }) });
    await h.useLegacy();
    return h;
  };

  test('passes the sale on while it is on', async (t) => {
    const h = await start(t, BEFORE);
    const kie = (await h.quote(args)).quotes.find((q) => q.provider === 'kie');
    approx(kie.usd, 0.55);
    assert.equal(kie.sale?.endsAt, END);
    approx(kie.sale.regularUsd, 0.6875);
  });

  test('has no sale once it has ended', async (t) => {
    const h = await start(t, AFTER);
    const kie = (await h.quote(args)).quotes.find((q) => q.provider === 'kie');
    approx(kie.usd, 0.6875);
    assert.ok(!('sale' in kie));
  });

  test('a quote made just before the sale ends is refused by run after it: the price went up, nothing is sent', async (t) => {
    const h = await start(t, '2027-01-31T15:55:00Z');
    const { quoteId } = await h.quote(args);
    h.e.setNow('2027-01-31T16:01:00Z');
    const r = await h.call('run', { quoteId });
    assert.equal(r.isError, true, JSON.stringify(r.structuredContent));
    assert.equal(r.structuredContent.error.code, 'price_changed');
    assert.equal(h.submits(), 0);
  });
});

// ---------------------------------------------------------------------------------------------
// prices and prices --check

describe('prices', () => {
  const rows = () => [kie720(), replicate720(), row({ provider: 'fal', sale: { endsAt: '2027-01-31', regular: 0.2 } })];
  const list = async (t, now) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, rows()), now });
    const r = await e.run(['prices', '--json']);
    assert.equal(r.code, 0, r.stderr);
    return Object.fromEntries(r.json.entries.map((x) => [x.provider, x]));
  };

  test('--json: the sale price and the sale while it is on', async (t) => {
    const by = await list(t, LAST_MS);
    assert.equal(by.kie.pricing.usd, 0.11);
    assert.deepEqual(by.kie.sale, SALE);
    assert.ok(!('sale' in by.replicate));
    assert.ok(!('sale' in by.fal), 'an unusable sale is not one that is on');
    assert.equal(by.fal.pricing.usd, 0.11);
  });

  test('--json: the regular price and no sale from endsAt on', async (t) => {
    const by = await list(t, END);
    assert.equal(by.kie.pricing.usd, 0.1375);
    assert.ok(!('sale' in by.kie));
    assert.equal(by.replicate.pricing.usd, 0.12);
  });

  test('the text shows "sale until <date>" on the row on sale, and not after it ended', async (t) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, rows()), now: BEFORE });
    const during = (await e.run(['prices'])).stdout.split('\n');
    const lineOf = (provider) => during.find((l) => l.startsWith(`${provider} `));
    assert.match(lineOf('kie'), /sale until 2027-01-31\b/);
    assert.doesNotMatch(lineOf('replicate'), /sale until/);
    assert.doesNotMatch(lineOf('fal'), /sale until/);
    e.setNow(END);
    const after = await e.run(['prices']);
    assert.match(after.stdout, /kie\s+seedance-2\.6-flash/);
    assert.doesNotMatch(after.stdout, /sale until/);
  });
});

describe('prices --check', () => {
  const check = async (t, now, listed) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, [kie720({ live: { kieDescription: KIE_720 } })]), now,
      routes: kieRoutes([listRow(KIE_720, { usd: listed })]) });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    return r.json.results[0];
  };

  for (const [when, now, listed, status, bundledUsd] of [
    ['during the sale, the list at the sale price', LAST_MS, 0.11, 'same', 0.11],
    ['during the sale, the list at the regular price', LAST_MS, 0.1375, 'changed', 0.11],
    ['once it ended, the list at the regular price', END, 0.1375, 'same', 0.1375],
    ['once it ended, the list still at the sale price', END, 0.11, 'changed', 0.1375],
  ]) {
    test(`${when}: ${status}, against $${bundledUsd}`, async (t) => {
      const r = await check(t, now, listed);
      assert.equal(r.status, status);
      assert.equal(r.bundledUsd, bundledUsd);
    });
  }

  test('a price asked per request (WaveSpeed) is compared the same way', async (t) => {
    const e = createEnvironment(t, { dataDir: saleDataDir(t, [wave720()]), now: END, env: keysFor('wavespeed'),
      routes: waveRoutes(1.25) });
    const [r] = (await e.run(['prices', '--check', '--json'])).json.results;
    assert.equal(r.bundledUsd, 0.25);
    assert.equal(r.status, 'same');
  });
});

// ---------------------------------------------------------------------------------------------
// Remote price updates

const NOW = new Date('2027-01-10T12:00:00Z');
const NEWER = '2027-01-08';
const table = (...entries) => ({ schemaVersion: 1, entries });
const merge = (bundled, remote) => mergePriceUpdates(table(bundled), table(remote), NOW).entries[0];
const plain = (o = {}) => row(o);

describe('mergePriceUpdates: a taken row brings its sale', () => {
  test('the remote sale is added to a row that had none', () => {
    const remote = kie720({ verifiedOn: NEWER });
    const out = merge(plain({ pricing: { type: 'perSecond', usd: 0.1375 } }), remote);
    assert.equal(out.pricing.usd, 0.11);
    assert.equal(out.verifiedOn, NEWER);
    assert.deepEqual(out.sale, { endsAt: END, regular: 0.1375 });
  });

  test('the remote sale replaces the installed one', () => {
    const out = merge(kie720(), onSale(0.1, 0.1375, { endsAt: '2027-02-28T16:00:00Z', verifiedOn: NEWER }));
    assert.equal(out.pricing.usd, 0.1);
    assert.deepEqual(out.sale, { endsAt: '2027-02-28T16:00:00Z', regular: 0.1375 });
  });

  test('a remote row without a sale removes the installed one', () => {
    const out = merge(kie720(), plain({ pricing: { type: 'perSecond', usd: 0.1375 }, verifiedOn: NEWER }));
    assert.equal(out.pricing.usd, 0.1375);
    assert.equal(out.verifiedOn, NEWER);
    assert.ok(!('sale' in out));
  });

  test('a sale that has ended is still usable: it is taken, and priced at the regular price', async () => {
    const remote = onSale(0.1, 0.15, { endsAt: NEW_YEAR, verifiedOn: NEWER });
    const out = merge(plain(), remote);
    assert.deepEqual(out.sale, { endsAt: NEW_YEAR, regular: 0.15 });
    assert.equal((await priceAt(out, NOW)).pricing.usd, 0.15);
  });

  test('neither table is changed, and the merged sale is its own copy', () => {
    const bundled = deepFreeze(table(plain()));
    const remote = table(kie720({ verifiedOn: NEWER }));
    const before = clone(remote);
    const out = mergePriceUpdates(bundled, remote, NOW);
    out.entries[0].sale.regular = 99;
    assert.deepEqual(remote, before);
  });

  test('a row that is not newer gives neither its sale nor its lack of one', () => {
    assert.deepEqual(merge(kie720(), plain({ pricing: { type: 'perSecond', usd: 0.1375 } })), kie720());
    assert.deepEqual(merge(plain(), kie720()), plain());
  });

  test('a newer row whose pricing has another shape is not taken, sale or no sale', () => {
    const other = kie720({ verifiedOn: NEWER, pricing: { billedSeconds: 'inputPlusOutput' } });
    assert.deepEqual(merge(plain(), other), plain());
    const without = plain({ pricing: { type: 'perSecond', usd: 0.2, billedSeconds: 'inputPlusOutput' }, verifiedOn: NEWER });
    assert.deepEqual(merge(kie720(), without), kie720());
  });

  for (const [what, sale] of UNUSABLE) {
    test(`a remote row with an unusable sale (${what}) is not taken`, () => {
      const remote = plain({ pricing: { type: 'perSecond', usd: 0.2 }, verifiedOn: NEWER, sale });
      assert.deepEqual(merge(plain(), remote), plain());
      assert.deepEqual(merge(kie720(), remote), kie720(), 'the installed sale stays');
    });
  }
});

describe('quote with price updates on', () => {
  const make = (t, installed, remote) => createEnvironment(t, { dataDir: saleDataDir(t, [installed]), now: BEFORE,
    env: { CHEAPGEN_PRICE_UPDATES: '1' }, routes: [{ method: 'GET', url: PRICES_URL, status: 200, json: table(remote) }] });
  const kieQuote = async (e) => {
    const r = await e.run(quoteArgs(...FLASH));
    assert.equal(r.code, 0, r.stderr);
    return byProvider(r).kie;
  };

  test('a downloaded sale is quoted as a sale', async (t) => {
    const e = make(t, plain({ pricing: { type: 'perSecond', usd: 0.1375 } }), kie720({ verifiedOn: NEWER }));
    const q = await kieQuote(e);
    approx(q.usd, 0.55);
    approx(q.sale?.regularUsd, 0.6875);
  });

  test('a downloaded row without a sale ends the installed one', async (t) => {
    const e = make(t, kie720(), plain({ pricing: { type: 'perSecond', usd: 0.1375 }, verifiedOn: NEWER }));
    const q = await kieQuote(e);
    approx(q.usd, 0.6875);
    assert.ok(!('sale' in q));
  });
});

// ---------------------------------------------------------------------------------------------
// The real price table. Which rows have a sale is not pinned: the daily job removes ended ones.

/** What is wrong with the sales in `entries`, judged by the spec's rules and not by sale.js. */
function saleProblems(entries) {
  const problems = [];
  for (const e of entries) {
    if (!('sale' in e)) continue;
    const label = `${e.provider} ${e.model} ${e.mode} ${JSON.stringify(e.when)}`;
    const { endsAt, regular } = e.sale ?? {};
    const real = typeof endsAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(endsAt)
      && Number.isFinite(Date.parse(endsAt)) && new Date(endsAt).toISOString() === endsAt.replace('Z', '.000Z');
    if (!real) problems.push(`${label}: endsAt`);
    const unit = { perSecond: e.pricing.usd, perImage: e.pricing.usd, perToken: e.pricing.usdPer1kTokens }[e.pricing.type];
    if (unit === undefined) problems.push(`${label}: a sale on a ${e.pricing.type} price`);
    if (!(Number.isFinite(regular) && regular > 0)) problems.push(`${label}: regular`);
    else if (unit !== undefined && !(regular > unit)) problems.push(`${label}: regular is not above the sale price`);
  }
  return problems;
}

describe('data/prices.json: sales', () => {
  test('the check below reports each kind of bad sale', () => {
    assert.deepEqual(saleProblems([kie720(), row()]), []);
    for (const bad of [
      row({ sale: { endsAt: '2027-01-31', regular: 0.2 } }),
      row({ sale: { endsAt: '2027-02-30T00:00:00Z', regular: 0.2 } }),
      row({ sale: { endsAt: END, regular: 0 } }),
      row({ sale: { endsAt: END, regular: 0.11 } }),
      row({ sale: { endsAt: END, regular: 0.05 } }),
      row({ sale: null }),
      row({ pricing: { type: 'perMegapixel', usd: 0.1 }, sale: { endsAt: END, regular: 0.2 } }),
    ]) assert.ok(saleProblems([bad]).length > 0, JSON.stringify(bad));
  });

  test('every sale is usable and its regular price is above the sale price', () => {
    const { entries } = JSON.parse(fs.readFileSync(path.join(DEFAULT_DATA_DIR, 'prices.json'), 'utf8'));
    assert.ok(entries.length > 0);
    assert.deepEqual(saleProblems(entries), []);
  });
});
