// `prices --check` for Replicate: each model page embeds a "billingConfig" object; an entry with a
// `live.replicate` hint ({ tier: { <criterion title>: <value|null> }, metric }) is compared with the
// matching tier's price. No key is needed.
//
// Uses test/fixtures/data-replicate/ (16 Replicate prices, today is 2026-11-21) and the cut-down model
// pages in test/fixtures/replicate/page-*.html. The page of a model that is not listed in PAGES below
// answers 503 or fails with a network error, as the test says. Pages are routed by URL, and the fake fetch
// fails any request that has no route, so a request to any other host fails the test.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createEnvironment, keysFor, KEYS, approx } from './helpers/harness.js';

const DATA = fileURLToPath(new URL('./fixtures/data-replicate/', import.meta.url));
const CHECK = ['prices', '--check', '--json'];

const page = (name) => fs.readFileSync(new URL(`./fixtures/replicate/page-${name}.html`, import.meta.url), 'utf8');
const html = (name) => ({ status: 200, body: page(name), headers: { 'content-type': 'text/html; charset=utf-8' } });
const at = (id) => `https://replicate.com/${id}`;

const PAGES = {
  'bytedance/seedance-2.0-mini': html('bytedance_seedance-2.0-mini'),
  'bytedance/seedance-2.0': html('bytedance_seedance-2.0'),
  'bytedance/seedance-2.0-fast': html('bytedance_seedance-2.0-fast'),    // billingConfig cut off: not JSON
  'bytedance/seedream-5-pro': html('bytedance_seedream-5-pro'),
  'bytedance/seedream-5-lite': html('bytedance_seedream-5-lite'),
  'google/nano-banana-2.1': html('google_nano-banana-2.1'),              // no billingConfig at all
  // An error status with a page that has a billingConfig (for another model): the status alone makes it unavailable.
  'google/nano-banana-pro': { status: 503, body: page('bytedance_seedream-5-lite'), headers: { 'content-type': 'text/html' } },
  'bytedance/seedance-2.5': { error: new TypeError('fetch failed') },
};
const routes = (pages = PAGES) => Object.entries(pages).map(([id, response]) => ({ method: 'GET', url: at(id), ...response }));
const make = (t, { pages = PAGES, env = {} } = {}) => createEnvironment(t, { dataDir: DATA, env, routes: routes(pages) });

const find = (r, model, when, mode = '*') => r.json.results.find((x) => x.provider === 'replicate' && x.model === model
  && x.mode === mode && JSON.stringify(x.when) === JSON.stringify(when));
const pageCalls = (e, id) => e.calls.filter((c) => c.url === at(id));

describe('prices --check: Replicate pages', () => {
  test('every entry gets one result and the counts add up (16 entries: 5 same, 1 changed, 3 missing, 5 unavailable, 2 unchecked)', async (t) => {
    const r = await make(t).run(CHECK);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.results.length, 16);
    assert.deepEqual(r.json.summary, { same: 5, changed: 1, missing: 3, unavailable: 5, unchecked: 2 });
  });

  test('same: the price of the tier whose criteria match exactly (not the video_in tier listed first)', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedance-2.0-mini', { resolution: '480p' });
    assert.equal(x.status, 'same');
    approx(x.bundledUsd, 0.04);
    approx(x.liveUsd, 0.04);   // the video_in 480p tier on the same page costs $0.05
  });

  test('changed: reports the live price next to the bundled one', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedance-2.0-mini', { resolution: '720p' });
    assert.equal(x.status, 'changed');
    approx(x.bundledUsd, 0.08);
    approx(x.liveUsd, 0.09);   // non_video_in 720p
  });

  test('a price string without cents ("$1") is 1', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedance-2.0', { resolution: '4k' });
    assert.equal(x.status, 'same');
    approx(x.liveUsd, 1);
  });

  test('image prices use the image_output_count metric', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedream-5-lite', { size: '2K' });
    assert.equal(x.status, 'same');
    approx(x.liveUsd, 0.035);
  });

  test('missing: no tier matches the hint', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedance-2.0-mini', { resolution: '1080p' });
    assert.equal(x.status, 'missing');
    assert.equal(x.liveUsd, null);
    assert.equal(typeof x.reason, 'string');
    assert.ok(x.reason.length > 0);
  });

  test('missing: the tier matches but has no price with that metric', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'seedream-5-lite', { size: '3K' });
    assert.equal(x.status, 'missing');
    assert.equal(x.liveUsd, null);
  });

  test('a tier with no criteria matches the hint { tier: {} }', async (t) => {
    const r = await make(t).run(CHECK);
    assert.equal(find(r, 'seedream-5-lite', { size: '2K' }).status, 'same');
  });

  test('a null criterion value matches a null in the hint, and the hint must name every criterion', async (t) => {
    const r = await make(t).run(CHECK);
    const nullVariant = find(r, 'seedream-5-pro', { size: '1K' });
    assert.equal(nullVariant.status, 'same', '"model variant": null, "target resolution": "1K"');
    approx(nullVariant.liveUsd, 0.045);
    const nullResolution = find(r, 'seedream-5-pro', { size: '1K' }, 'image-edit');
    assert.equal(nullResolution.status, 'same', '"model variant": "layer-small", "target resolution": null');
    approx(nullResolution.liveUsd, 0.0225);
    const partial = find(r, 'seedream-5-pro', { size: '2K' });
    assert.equal(partial.status, 'missing', 'a hint without "model variant" does not match the tier that has "model variant": null');
  });

  test('a page without billingConfig is unavailable', async (t) => {
    const r = await make(t).run(CHECK);
    const x = find(r, 'nano-banana-2.1', { size: '1K' });
    assert.equal(x.status, 'unavailable');
    assert.equal(x.liveUsd, null);
  });

  test('a billingConfig that is not valid JSON is unavailable', async (t) => {
    const r = await make(t).run(CHECK);
    assert.equal(find(r, 'seedance-2.0-fast', { resolution: '480p' }).status, 'unavailable');
  });

  test('a page that answers with an error status is unavailable', async (t) => {
    const r = await make(t).run(CHECK);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(find(r, 'nano-banana-pro', { size: '1K' }).status, 'unavailable');
  });

  test('a page whose fetch throws is unavailable, and the check still finishes', async (t) => {
    const r = await make(t).run(CHECK);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(find(r, 'seedance-2.5', { resolution: '480p' }).status, 'unavailable');
  });

  test('braces and escaped quotes inside a JSON string do not break the extractor', async (t) => {
    // The recorded mini page has `{approx} }` and an escaped quote in a price description of its first tier.
    assert.match(page('bytedance_seedance-2.0-mini'), /\{approx\} \}/);
    const r = await make(t).run(CHECK);
    for (const when of [{ resolution: '480p' }, { resolution: '720p' }]) {
      const x = find(r, 'seedance-2.0-mini', when);
      assert.ok(x.status === 'same' || x.status === 'changed', `${JSON.stringify(when)} is ${x.status}`);
      assert.equal(typeof x.liveUsd, 'number');
    }
  });

  test('entries without live.replicate stay unchecked and their page is never requested', async (t) => {
    const e = make(t);
    const r = await e.run(CHECK);
    for (const size of ['1K', '2K']) {
      const x = find(r, 'flux-2-pro', { size });
      assert.equal(x.status, 'unchecked');
      assert.equal(x.liveUsd, null);
    }
    assert.equal(pageCalls(e, 'black-forest-labs/flux-2-pro').length, 0);
  });
});

describe('prices --check: Replicate requests', () => {
  test('each page is fetched once, however many entries use it, and no other URL is requested', async (t) => {
    const e = make(t);
    await e.run(CHECK);
    const urls = e.calls.map((c) => c.url).sort();
    assert.deepEqual(urls, Object.keys(PAGES).map(at).sort(), 'one GET per page: 8 pages for 14 checkable entries');
    for (const c of e.calls) assert.equal(c.method, 'GET');
  });

  test('a failing page is not retried', async (t) => {
    const e = make(t);
    await e.run(CHECK);
    assert.equal(pageCalls(e, 'google/nano-banana-pro').length, 1, 'two entries use this page, which answers 503');
    assert.equal(pageCalls(e, 'bytedance/seedance-2.5').length, 1);
  });

  test('checking one model fetches only that model\'s page', async (t) => {
    const e = make(t);
    const r = await e.run(['prices', 'seedream-5-lite', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.results.map((x) => x.model), ['seedream-5-lite', 'seedream-5-lite']);
    assert.deepEqual(e.calls.map((c) => c.url), [at('bytedance/seedream-5-lite')]);
  });

  test('needs no key: works with none, and a Replicate key is never sent to replicate.com', async (t) => {
    const without = make(t);
    const a = await without.run(CHECK);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(find(a, 'seedance-2.0-mini', { resolution: '480p' }).status, 'same');

    const withKey = make(t, { env: keysFor('replicate') });
    const b = await withKey.run(CHECK);
    assert.equal(b.code, 0, b.stderr);
    assert.deepEqual(b.json.summary, a.json.summary);
    assert.ok(withKey.calls.length > 0);
    for (const c of withKey.calls) {
      assert.ok(!('authorization' in c.headers), `${c.url} carries an Authorization header`);
      assert.ok(!JSON.stringify(c).includes(KEYS.REPLICATE_API_TOKEN), `${c.url} carries the key`);
    }
  });

  test('human output counts the Replicate rows like the others and never names a key variable', async (t) => {
    const r = await make(t).run(['prices', '--check']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Checked 16 bundled prices: 5 same, 1 changed, 3 missing, 5 unavailable, 2 unchecked/);
    assert.doesNotMatch(r.stdout, /REPLICATE_API_TOKEN/);
  });
});
