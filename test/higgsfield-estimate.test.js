// Higgsfield's estimate endpoint answers in two shapes: a per-request estimate ({ type: "estimate", usd })
// and, for per-second video models, a description with the rates in text ({ type: "description" }).
// Covers the adapter's livePrice for both and for errors, the request bodies of the seedance-2.5 and
// seedream-5-pro entries, and `quote` and `prices --check` on top. The answers come from recorded
// responses (test/fixtures/higgsfield/estimate-*.json); the hand-written descriptions below change one
// thing at a time. Nothing here touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog } from '../src/catalog.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { ADAPTERS } from '../src/providers/index.js';
import { buildCanonicalRequest } from '../src/request.js';
import { createFakeFetch } from './helpers/fake-fetch.js';
import { createEnvironment, keysFor, quoteArgs, approx, KEYS, PROMPT } from './helpers/harness.js';
import { routesFor, higgsfieldAnswer, higgsfieldDescription } from './helpers/providers.js';

const API = 'https://api.higgsfield.ai';
const KEY = KEYS.HIGGSFIELD_API_KEY;
const catalog = loadCatalog(SNAPSHOT_DATA_DIR);
const entryOf = (model) => catalog.models[model].providers.higgsfield;

const ESTIMATE = {
  'seedance-2.0': `${API}/estimate/bytedance/seedance-2.0/text-to-video`,
  'seedance-2.5': `${API}/estimate/bytedance/seedance-2.5/text-to-video`,
  'seedream-5-pro': `${API}/estimate/bytedance/seedream/v5.0/pro/text-to-image`,
};

const requestFor = (model, flags = {}) =>
  buildCanonicalRequest(model, { prompt: PROMPT, ...flags }, catalog, { cwd: os.tmpdir(), requirePrompt: false });

function adapterCtx(routes) {
  const fake = createFakeFetch(routes);
  return { ctx: { key: KEY, fetch: fake.fetch, memo: new Map(), now: () => new Date('2026-12-01T12:00:00Z'), sleep: async () => {} },
    calls: fake.calls };
}

/** Run the adapter's livePrice for `model` against one answer from the estimate endpoint. */
async function livePrice(model, flags, answer) {
  const h = adapterCtx([{ method: 'POST', url: ESTIMATE[model], ...answer }]);
  const live = await ADAPTERS.higgsfield.livePrice(requestFor(model, flags), h.ctx, { entry: entryOf(model) });
  return { live, calls: h.calls };
}

const within = (live, usd) => {
  assert.ok(live, 'a live price');
  assert.equal(live.unit, 'request');
  assert.ok(Math.abs(live.usd - usd) < 1e-9, `${live.usd} vs ${usd}`);
};

const WORDS = 'Total price = selected rate × output duration in seconds.';
const PER_SECOND = 'Standard self-serve rates in USD per video second';

describe('buildRequest for the other Higgsfield models', () => {
  const build = (model, flags, extra = {}) => ADAPTERS.higgsfield.buildRequest(requestFor(model, flags), { entry: entryOf(model), ...extra });

  test('seedream-5-pro 1K 16:9 posts to the full endpoint with only the prompt, aspect ratio and lower-case resolution', () => {
    const built = build('seedream-5-pro', { size: '1K', aspect: '16:9' });
    assert.equal(built.method, 'POST');
    assert.equal(built.url, `${API}/bytedance/seedream/v5.0/pro/text-to-image`);
    assert.deepEqual(built.body, { prompt: PROMPT, aspect_ratio: '16:9', resolution: '1k' });
  });

  test('seedream-5-pro 2K sends resolution 2k', () => {
    assert.deepEqual(build('seedream-5-pro', { size: '2K', aspect: '1:1' }).body, { prompt: PROMPT, aspect_ratio: '1:1', resolution: '2k' });
  });

  test('seedance-2.5 text-to-video goes to its own endpoint', () => {
    const built = build('seedance-2.5', { res: '1080p', duration: '6', aspect: '9:16' });
    assert.equal(built.url, `${API}/bytedance/seedance-2.5/text-to-video`);
    assert.deepEqual(built.body, { prompt: PROMPT, resolution: '1080p', duration: 6, aspect_ratio: '9:16', generate_audio: true });
  });

  test('seedance-2.5 image-to-video has the image URL and no aspect ratio', () => {
    const built = build('seedance-2.5', { image: 'https://example.com/a.png', aspect: '9:16' }, { imageUrl: 'https://example.com/a.png' });
    assert.equal(built.url, `${API}/bytedance/seedance-2.5/image-to-video`);
    assert.deepEqual(built.body, { prompt: PROMPT, resolution: '720p', duration: 5, generate_audio: true, image_url: 'https://example.com/a.png' });
    assert.ok(!('aspect_ratio' in built.body));
  });
});

describe('livePrice with a recorded estimate', () => {
  for (const [name, size, usd] of [['image-1k', '1K', 0.054], ['image-2k', '2K', 0.108]]) {
    test(`seedream-5-pro ${size}: the usd amount is the price of the request`, async () => {
      const { live, calls } = await livePrice('seedream-5-pro', { size, aspect: '16:9' }, higgsfieldAnswer(`estimate-${name}`));
      assert.deepEqual(live, { usd, unit: 'request' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, ESTIMATE['seedream-5-pro']);
      assert.equal(calls[0].headers.authorization, `Key ${KEY}`);
      assert.deepEqual(calls[0].body, { prompt: PROMPT, aspect_ratio: '16:9', resolution: size.toLowerCase() });
    });
  }

  test('the usd amount is used whatever the credits say', async () => {
    const { live } = await livePrice('seedance-2.0', {}, higgsfieldAnswer('estimate-docs-model'));
    assert.deepEqual(live, { usd: 0.004, unit: 'request' });
  });

  test('an estimate with no type is still read', async () => {
    const { live } = await livePrice('seedream-5-pro', { size: '1K' }, { status: 200, json: { usd: '0.054' } });
    assert.deepEqual(live, { usd: 0.054, unit: 'request' });
  });
});

describe('livePrice with a description', () => {
  const d20 = () => higgsfieldAnswer('estimate-description-seedance-2.0');
  const d25 = () => higgsfieldAnswer('estimate-description-seedance-2.5');

  for (const [res, duration, rate] of [['480p', 5, 0.0804], ['720p', 5, 0.1735], ['1080p', 7, 0.4293], ['4k', 4, 0.8907]]) {
    test(`seedance-2.0 at ${res} for ${duration} s is the ${res} rate times the duration`, async () => {
      const { live, calls } = await livePrice('seedance-2.0', { res, duration: String(duration) }, d20());
      within(live, rate * duration);
      assert.equal(calls.length, 1);
    });
  }

  test('seedance-2.5 uses its own rates', async () => {
    within((await livePrice('seedance-2.5', { res: '720p', duration: '10' }, d25())).live, 2.647);
    within((await livePrice('seedance-2.5', { res: '1080p', duration: '4' }, d25())).live, 0.6518 * 4);
  });

  test('the rate comes from the text, not from the bundled table', async () => {
    const { live } = await livePrice('seedance-2.0', { res: '720p', duration: '5' },
      higgsfieldDescription(`${PER_SECOND}: 480p: $0.0500; 720p: $0.2000; 1080p: $0.4000. ${WORDS}`));
    within(live, 1.0);
  });

  test('labels match case-insensitively: the text says 4K, the request says 4k', async () => {
    const { live } = await livePrice('seedance-2.0', { res: '4k', duration: '10' },
      higgsfieldDescription(`${PER_SECOND}: 720p: $0.1735; 4K: $0.5000. ${WORDS}`));
    within(live, 5.0);
  });

  test('image-to-video is priced from the same description through the text-to-video endpoint', async () => {
    const { live, calls } = await livePrice('seedance-2.0', { image: 'https://example.com/a.png', res: '1080p', duration: '6' }, d20());
    within(live, 0.4293 * 6);
    assert.equal(calls[0].url, ESTIMATE['seedance-2.0']);
    assert.ok(!('image_url' in calls[0].body));
  });

  test('turning audio off does not change the answer', async () => {
    within((await livePrice('seedance-2.0', { res: '720p', duration: '5', 'no-audio': true }, d20())).live, 0.1735 * 5);
  });

  test('a resolution the text does not list gives no live price (seedance-2.5 at 4k)', async () => {
    assert.equal((await livePrice('seedance-2.5', { res: '4k', duration: '5' }, d25())).live, null);
  });

  test('a missing label is not filled from another resolution\'s line', async () => {
    const { live } = await livePrice('seedance-2.0', { res: '720p' },
      higgsfieldDescription(`${PER_SECOND}: 480p: $0.0804; 1080p: $0.4293. ${WORDS}`));
    assert.equal(live, null);
  });

  for (const [name, rate] of [['not a number', 'n/a'], ['negative', '$-0.1735'], ['too large to be a number', '$1e999'], ['empty', '']]) {
    test(`a rate that is ${name} gives no live price`, async () => {
      const { live } = await livePrice('seedance-2.0', { res: '720p' },
        higgsfieldDescription(`${PER_SECOND}: 480p: $0.0804; 720p: ${rate}; 1080p: $0.4293. ${WORDS}`));
      assert.equal(live, null);
    });
  }

  for (const [name, text] of [
    ['the rates are per clip, not per video second', `Standard self-serve rates in USD per clip: 720p: $0.1735. ${WORDS}`],
    ['the rates are not in USD', `Standard self-serve rates in credits per video second: 720p: 0.1735. ${WORDS}`],
    ['the total is not described', `${PER_SECOND}: 720p: $0.1735.`],
    ['the total is something else', `${PER_SECOND}: 720p: $0.1735. Total price = selected rate + a flat fee of $1.`],
    ['the text is empty', ''],
  ]) {
    test(`wording that has changed gives no live price: ${name}`, async () => {
      assert.equal((await livePrice('seedance-2.0', { res: '720p' }, higgsfieldDescription(text))).live, null);
    });
  }

  test('a description with no text gives no live price', async () => {
    assert.equal((await livePrice('seedance-2.0', { res: '720p' }, { status: 200, json: { type: 'description' } })).live, null);
  });

  test('an image request gets no price from a description', async () => {
    assert.equal((await livePrice('seedream-5-pro', { size: '1K' }, d20())).live, null);
  });

  test('an unknown answer type with no amount gives no live price', async () => {
    assert.equal((await livePrice('seedance-2.0', {}, { status: 200, json: { type: 'quote', note: 'ask us' } })).live, null);
  });
});

describe('livePrice with an error from the estimate endpoint', () => {
  test('a 400 for an invalid value (seedance-2.5 at 4k) gives no live price and does not throw', async () => {
    const { live, calls } = await livePrice('seedance-2.5', { res: '4k', duration: '5' }, higgsfieldAnswer('estimate-400-invalid-resolution', 400));
    assert.equal(live, null);
    assert.equal(calls.length, 1);
  });

  test('a 404 for an unknown model gives no live price and does not throw', async () => {
    assert.equal((await livePrice('seedance-2.0', {}, higgsfieldAnswer('estimate-404-model-not-found', 404))).live, null);
  });
});

describe('quote with Higgsfield\'s estimate answers', () => {
  const hfCalls = (calls) => calls.filter((c) => new URL(c.url).hostname === 'api.higgsfield.ai');
  const quoteHf = async (t, answer, ...args) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'), routes: routesFor({ higgsfield: { live: answer } }) });
    const r = await e.run(quoteArgs(...args));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return { e, q: r.json.quotes.find((x) => x.provider === 'higgsfield') };
  };

  test('seedance-2.0 at 720p for 5 s shows Higgsfield at 0.1735 x 5, live', async (t) => {
    const { e, q } = await quoteHf(t, higgsfieldAnswer('estimate-description-seedance-2.0'), 'seedance-2.0', '--res', '720p', '--duration', '5');
    approx(q.usd, 0.1735 * 5);
    assert.equal(q.source, 'live');
    assert.equal(q.connected, true);
    assert.deepEqual(hfCalls(e.calls).map((c) => c.url), [ESTIMATE['seedance-2.0']]);
  });

  test('the live rate wins over the bundled one when they differ', async (t) => {
    const { q } = await quoteHf(t, higgsfieldDescription(`${PER_SECOND}: 480p: $0.0500; 720p: $0.2000; 1080p: $0.4000; 4K: $0.9000. ${WORDS}`),
      'seedance-2.0', '--res', '720p', '--duration', '5');
    approx(q.usd, 1.0);
    assert.equal(q.source, 'live');
  });

  test('4k is read from the 4K label', async (t) => {
    const { q } = await quoteHf(t, higgsfieldAnswer('estimate-description-seedance-2.0'), 'seedance-2.0', '--res', '4k', '--duration', '10');
    approx(q.usd, 8.907);
    assert.equal(q.source, 'live');
  });

  test('wording the parser does not accept falls back to the bundled price', async (t) => {
    const { q } = await quoteHf(t, higgsfieldDescription('Rates per second of video, in dollars: 720p: $0.9999. The cost depends on the length.'),
      'seedance-2.0', '--res', '720p', '--duration', '5');
    approx(q.usd, 0.1735 * 5);
    assert.equal(q.source, 'bundled');
  });

  test('seedance-2.5 is quoted from its own description', async (t) => {
    const { q } = await quoteHf(t, higgsfieldAnswer('estimate-description-seedance-2.5'), 'seedance-2.5', '--res', '1080p', '--duration', '5');
    approx(q.usd, 0.6518 * 5);
    assert.equal(q.source, 'live');
  });

  test('seedream-5-pro is quoted from the estimate at 1K and at 2K', async (t) => {
    const one = await quoteHf(t, higgsfieldAnswer('estimate-image-1k'), 'seedream-5-pro', '--size', '1K');
    approx(one.q.usd, 0.054);
    assert.equal(one.q.source, 'live');
    const two = await quoteHf(t, higgsfieldAnswer('estimate-image-2k'), 'seedream-5-pro', '--size', '2K');
    approx(two.q.usd, 0.108);
    assert.equal(two.q.source, 'live');
  });

  test('seedance-2.5 at 4k does not offer Higgsfield and does not contact it', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield', 'kie'),
      routes: routesFor({ higgsfield: { live: higgsfieldAnswer('estimate-description-seedance-2.5') }, kie: {} }) });
    const r = await e.run(quoteArgs('seedance-2.5', '--res', '4k'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!r.json.quotes.some((x) => x.provider === 'higgsfield'), JSON.stringify(r.json.quotes.map((x) => x.provider)));
    assert.deepEqual(hfCalls(e.calls), []);
  });
});

describe('prices --check for Higgsfield: descriptions and image estimates', () => {
  const entry = (model, when, pricing) => ({ provider: 'higgsfield', model, mode: '*', when, pricing,
    sourceUrl: 'https://example.com/price', verifiedOn: '2026-12-01' });
  const sec = (model, resolution, usd) => entry(model, { resolution }, { type: 'perSecond', usd });
  const img = (size, usd) => entry('seedream-5-pro', { size }, { type: 'perImage', usd });

  /** The real models and frame sizes, with prices.json holding only the given entries. */
  function dataDirWith(t, entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-data-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const f of fs.readdirSync(SNAPSHOT_DATA_DIR)) fs.copyFileSync(path.join(SNAPSHOT_DATA_DIR, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries }));
    return dir;
  }
  const check = async (t, entries, answer) => {
    const route = { method: 'POST', url: /^https:\/\/api\.higgsfield\.ai\/estimate\//,
      responses: [(req) => answer(req) ?? { status: 404, json: { detail: 'model_not_found' } }] };
    const e = createEnvironment(t, { dataDir: dataDirWith(t, entries), env: keysFor('higgsfield'), routes: [route] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const find = (model, when) => r.json.results.find((x) => x.model === model && JSON.stringify(x.when) === JSON.stringify(when));
    return { e, find };
  };
  const byModel = (req) => {
    if (req.url.endsWith('/bytedance/seedance-2.0/text-to-video')) return higgsfieldAnswer('estimate-description-seedance-2.0');
    if (req.url.endsWith('/bytedance/seedance-2.5/text-to-video')) return higgsfieldAnswer('estimate-description-seedance-2.5');
    if (req.url.endsWith('/bytedance/seedream/v5.0/pro/text-to-image')) {
      return higgsfieldAnswer(req.body.resolution === '2k' ? 'estimate-image-2k' : 'estimate-image-1k');
    }
    return null;
  };

  test('a per-second entry is compared with the parsed rate and is the same when they match', async (t) => {
    const rows = [['seedance-2.0', '480p', 0.0804], ['seedance-2.0', '720p', 0.1735], ['seedance-2.0', '1080p', 0.4293],
      ['seedance-2.0', '4k', 0.8907], ['seedance-2.5', '1080p', 0.6518]];
    const { find, e } = await check(t, rows.map((r) => sec(...r)), byModel);
    for (const [model, resolution, usd] of rows) {
      const x = find(model, { resolution });
      assert.equal(x.status, 'same', `${model} ${resolution}: ${x.status} ${x.reason ?? ''}`);
      approx(x.liveUsd, usd);
      approx(x.bundledUsd, usd);
    }
    assert.equal(e.calls.length, rows.length, 'one estimate per entry');
  });

  test('a per-second entry whose rate has moved is changed, with the live rate', async (t) => {
    const { find } = await check(t, [sec('seedance-2.0', '720p', 0.15)], byModel);
    const x = find('seedance-2.0', { resolution: '720p' });
    assert.equal(x.status, 'changed');
    approx(x.liveUsd, 0.1735);
    approx(x.bundledUsd, 0.15);
  });

  test('wording that has changed makes the entry unavailable', async (t) => {
    const { find } = await check(t, [sec('seedance-2.0', '720p', 0.1735)], () => higgsfieldDescription('Rates per second: 720p: $0.1735.'));
    assert.equal(find('seedance-2.0', { resolution: '720p' }).status, 'unavailable');
  });

  test('a resolution missing from the description makes the entry unavailable', async (t) => {
    const { find } = await check(t, [sec('seedance-2.5', '720p', 0.2647)],
      () => higgsfieldDescription(`${PER_SECOND}: 480p: $0.1177. ${WORDS}`));
    assert.equal(find('seedance-2.5', { resolution: '720p' }).status, 'unavailable');
  });

  test('a per-image entry is compared with the usd estimate', async (t) => {
    const { find, e } = await check(t, [img('1K', 0.054), img('2K', 0.108)], byModel);
    for (const [size, usd] of [['1K', 0.054], ['2K', 0.108]]) {
      const x = find('seedream-5-pro', { size });
      assert.equal(x.status, 'same', `${size}: ${x.status} ${x.reason ?? ''}`);
      approx(x.liveUsd, usd);
    }
    assert.deepEqual(e.calls.map((c) => c.body.resolution).sort(), ['1k', '2k']);
  });

  test('a per-image entry whose price has moved is changed', async (t) => {
    const { find } = await check(t, [img('1K', 0.04)], byModel);
    const x = find('seedream-5-pro', { size: '1K' });
    assert.equal(x.status, 'changed');
    approx(x.liveUsd, 0.054);
  });

  test('a 400 from the estimate makes the entry unavailable', async (t) => {
    const { find } = await check(t, [sec('seedance-2.5', '720p', 0.2647), img('1K', 0.054)],
      (req) => (req.url.includes('seedance') ? higgsfieldAnswer('estimate-400-invalid-resolution', 400) : null));
    assert.equal(find('seedance-2.5', { resolution: '720p' }).status, 'unavailable');
    assert.equal(find('seedream-5-pro', { size: '1K' }).status, 'unavailable');
  });
});
