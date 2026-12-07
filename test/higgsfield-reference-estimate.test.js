// Higgsfield's estimate for a reference-to-video request answers with a description whose text has
// two rate lines, "Without video input" and "With video input". cheapgen's reference requests never
// carry a video, so the price is the Without rate times the duration. These tests cover the adapter's
// livePrice with the two recorded answers (test/fixtures/higgsfield/estimate-description-reference-*.json)
// and with hand-written variants that change one thing at a time, the request sent to the estimate
// endpoint, the text-to-video description as before, and `quote` / `run --dry-run` on top.
// Nothing here touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { loadCatalog } from '../src/catalog.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { ADAPTERS } from '../src/providers/index.js';
import { buildCanonicalRequest } from '../src/request.js';
import { createFakeFetch } from './helpers/fake-fetch.js';
import { createEnvironment, keysFor, quoteArgs, approx, KEYS, PROMPT } from './helpers/harness.js';
import { routesFor, higgsfieldAnswer, higgsfieldDescription, fixture } from './helpers/providers.js';

const API = 'https://api.higgsfield.ai';
const KEY = KEYS.HIGGSFIELD_API_KEY;
const catalog = loadCatalog(SNAPSHOT_DATA_DIR);
const entryOf = (model) => catalog.models[model].providers.higgsfield;

const REF_URL = (model) => `${API}/estimate/bytedance/${model}/reference-to-video`;
const T2V_URL = (model) => `${API}/estimate/bytedance/${model}/text-to-video`;

const IMAGES = ['https://img.cheapgen-test.example/in/one.png', 'https://img.cheapgen-test.example/in/two.png'];
const AUDIOS = ['https://audio.cheapgen-test.example/in/voice.wav'];

const requestFor = (model, flags = {}) =>
  buildCanonicalRequest(model, { prompt: PROMPT, ...flags }, catalog, { cwd: os.tmpdir(), requirePrompt: false });

/** Run the adapter's livePrice for a request against one answer from the given estimate URL. */
async function livePrice(model, flags, answer, url = REF_URL(model)) {
  const fake = createFakeFetch([{ method: 'POST', url, ...answer }]);
  const ctx = { key: KEY, fetch: fake.fetch, memo: new Map(), now: () => new Date('2026-12-01T12:00:00Z'), sleep: async () => {} };
  const live = await ADAPTERS.higgsfield.livePrice(requestFor(model, flags), ctx, { entry: entryOf(model) });
  return { live, calls: fake.calls };
}

const within = (live, usd) => {
  assert.ok(live, 'a live price');
  assert.equal(live.unit, 'request');
  assert.ok(Math.abs(live.usd - usd) < 1e-9, `${live.usd} vs ${usd}`);
};

const ref20 = () => higgsfieldAnswer('estimate-description-reference-seedance-2.0');
const ref25 = () => higgsfieldAnswer('estimate-description-reference-seedance-2.5');
const recordedText = (v) => fixture('higgsfield', `estimate-description-reference-seedance-${v}`).pricing_description;

const TOTAL = 'Total price = selected rate × output duration in seconds.';
const HEAD = 'Standard self-serve rates in USD per second of generated video.';
const WITHOUT = '- Without video input: 480p: $0.0804; 720p: $0.1735; 1080p: $0.4293; 4K: $0.8907.';
const WITH = '- With video input: 480p: $0.0991; 720p: $0.2128; 1080p: $0.5183; 4K: $1.0669.';
const text = ({ head = HEAD, lines = [WITHOUT, WITH], total = TOTAL } = {}) => `${head}\n\n${lines.join('\n')}\n\n${total} Image or audio references alone use the rate without video input.`;
const ask = async (pricing, res = '720p', duration = '5', model = 'seedance-2.0') =>
  (await livePrice(model, { res, duration, 'ref-image': IMAGES }, higgsfieldDescription(pricing))).live;

describe('livePrice for reference-to-video with the recorded answers: the rate without video input', () => {
  for (const [res, duration, rate] of [['480p', 4, 0.0804], ['720p', 5, 0.1735], ['1080p', 6, 0.4293], ['4k', 4, 0.8907]]) {
    test(`seedance-2.0 at ${res} for ${duration} s`, async () => {
      const { live } = await livePrice('seedance-2.0', { res, duration: String(duration), 'ref-image': IMAGES }, ref20());
      within(live, rate * duration);
    });
  }

  test('seedance-2.0 at 480p for 4 s is 0.3216 and at 720p for 5 s is 0.8675', async () => {
    within((await livePrice('seedance-2.0', { res: '480p', duration: '4', 'ref-image': IMAGES }, ref20())).live, 0.3216);
    within((await livePrice('seedance-2.0', { res: '720p', duration: '5', 'ref-image': IMAGES }, ref20())).live, 0.8675);
  });

  for (const [res, duration, rate] of [['480p', 4, 0.1177], ['720p', 5, 0.2647], ['1080p', 8, 0.6518]]) {
    test(`seedance-2.5 at ${res} for ${duration} s`, async () => {
      const { live } = await livePrice('seedance-2.5', { res, duration: String(duration), 'ref-image': IMAGES }, ref25());
      within(live, rate * duration);
    });
  }

  test('reference images only, images with audio, and (2.5) audio alone are priced the same', async () => {
    const images = (await livePrice('seedance-2.0', { res: '720p', duration: '5', 'ref-image': IMAGES }, ref20())).live;
    const both = (await livePrice('seedance-2.0', { res: '720p', duration: '5', 'ref-image': IMAGES, 'ref-audio': AUDIOS }, ref20())).live;
    within(images, 0.8675);
    within(both, 0.8675);
    const audioOnly = (await livePrice('seedance-2.5', { res: '720p', duration: '5', 'ref-audio': AUDIOS }, ref25())).live;
    within(audioOnly, 0.2647 * 5);
  });

  test('a resolution the answer does not list gives no price (seedance-2.5 at 4k)', async () => {
    const { live } = await livePrice('seedance-2.5', { res: '4k', duration: '5', 'ref-image': IMAGES }, ref25());
    assert.equal(live, null);
  });
});

describe('livePrice for reference-to-video never uses the rate with video input', () => {
  test('the With line listed first still gives the Without rate', async () => {
    within(await ask(text({ lines: [WITH, WITHOUT] }), '720p', '5'), 0.1735 * 5);
    within(await ask(text({ lines: [WITH, WITHOUT] }), '4k', '4'), 0.8907 * 4);
  });

  test('the recorded text, at every resolution, never yields the With rates', async () => {
    const withRates = { '480p': 0.0991, '720p': 0.2128, '1080p': 0.5183, '4k': 1.0669 };
    for (const [res, withRate] of Object.entries(withRates)) {
      const live = await ask(recordedText('2.0'), res, '4');
      assert.ok(live === null || Math.abs(live.usd - withRate) > 1e-9, `${res}: ${live?.usd}`);
      assert.ok(live, `${res}: a price from the Without line`);
    }
  });
});

describe('livePrice for reference-to-video is strict about the text', () => {
  const cases = [
    ['no Without line, only a With line', text({ lines: [WITH] })],
    ['the Without line lacks the requested resolution while the With line has it',
      text({ lines: ['- Without video input: 480p: $0.0804; 1080p: $0.4293.', WITH] })],
    ['the rate times duration sentence is missing', text({ total: 'Total price depends on the output.' })],
    ['the USD per second wording is missing', text({ head: 'Standard self-serve rates in credits per clip.' })],
    ['the rate is not a number', text({ lines: ['- Without video input: 480p: $0.0804; 720p: n/a; 1080p: $0.4293.', WITH] })],
    ['the rate is negative', text({ lines: ['- Without video input: 480p: $0.0804; 720p: $-0.1735; 1080p: $0.4293.', WITH] })],
  ];
  for (const [name, pricing] of cases) {
    test(`gives no live price: ${name}`, async () => {
      assert.equal(await ask(pricing, '720p', '5'), null);
    });
  }
});

describe('the request sent to the estimate endpoint for a reference-to-video request', () => {
  test('is a POST to the reference-to-video estimate URL with stand-in addresses, one per input', async () => {
    const { calls } = await livePrice('seedance-2.0', { res: '720p', duration: '5', 'ref-image': IMAGES, 'ref-audio': AUDIOS }, ref20());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, REF_URL('seedance-2.0'));
    assert.equal(calls[0].headers.authorization, `Key ${KEY}`);
    assert.equal(calls[0].body.image_urls.length, IMAGES.length);
    assert.equal(calls[0].body.audio_urls.length, AUDIOS.length);
    for (const u of [...calls[0].body.image_urls, ...calls[0].body.audio_urls]) {
      assert.equal(new URL(u).hostname, 'example.com', u);
    }
    const sent = JSON.stringify(calls[0].body);
    for (const own of [...IMAGES, ...AUDIOS]) assert.ok(!sent.includes(own), `the user's address ${own} is not sent`);
  });

  test('images only has no audio_urls', async () => {
    const { calls } = await livePrice('seedance-2.0', { res: '720p', 'ref-image': IMAGES }, ref20());
    assert.equal(calls[0].body.image_urls.length, IMAGES.length);
    assert.ok(!('audio_urls' in calls[0].body));
  });
});

describe('text-to-video descriptions are read as before', () => {
  test('the text-to-video description gives the same rates', async () => {
    const d = higgsfieldAnswer('estimate-description-seedance-2.0');
    const t2v = (res, duration) => livePrice('seedance-2.0', { res, duration }, d, T2V_URL('seedance-2.0'));
    within((await t2v('720p', '5')).live, 0.1735 * 5);
    within((await t2v('4k', '4')).live, 0.8907 * 4);
  });

  test('a text-to-video request is never priced from the With video input line of a reference-shaped answer', async () => {
    for (const res of ['480p', '720p', '1080p']) {
      const { live } = await livePrice('seedance-2.0', { res, duration: '4' }, ref20(), T2V_URL('seedance-2.0'));
      const withRate = { '480p': 0.0991, '720p': 0.2128, '1080p': 0.5183 }[res];
      assert.ok(live === null || Math.abs(live.usd - withRate) > 1e-9, `${res}: priced from the With line (${live?.usd})`);
    }
  });
});

describe('quote and run --dry-run with a reference image', () => {
  const REF = 'https://img.cheapgen-test.example/in/ref.png';
  const envWith = (t, live) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
    routes: routesFor({ higgsfield: { live } }) });
  const quoteRow = async (t, live) => {
    const e = envWith(t, live);
    const r = await e.run(quoteArgs('seedance-2.0', '--res', '480p', '--duration', '4', '--ref-image', REF));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return { e, row: r.json.quotes.find((x) => x.provider === 'higgsfield') };
  };

  test('quote shows Higgsfield at 0.3216, live, from the recorded answer', async (t) => {
    const { e, row } = await quoteRow(t, ref20());
    assert.ok(row, 'a Higgsfield row');
    approx(row.usd, 0.3216);
    assert.equal(row.source, 'live');
    const estimates = e.calls.filter((c) => c.url.includes('/estimate/'));
    assert.deepEqual(estimates.map((c) => c.url), [REF_URL('seedance-2.0')]);
  });

  test('a 500 from the estimate endpoint falls back to the bundled rate x duration', async (t) => {
    const { row } = await quoteRow(t, { status: 500, json: { detail: 'Internal Server Error' } });
    assert.ok(row, 'a Higgsfield row');
    approx(row.usd, 0.0804 * 4);
    assert.equal(row.source, 'bundled');
  });

  test('an unreadable description falls back to the bundled rate x duration', async (t) => {
    const { row } = await quoteRow(t, higgsfieldDescription('Rates per second, in dollars: 480p: $0.0804. The cost depends on length.'));
    assert.ok(row, 'a Higgsfield row');
    approx(row.usd, 0.0804 * 4);
    assert.equal(row.source, 'bundled');
  });

  test('run --dry-run shows the live estimate and needs no confirmation under the cost limit', async (t) => {
    const e = envWith(t, ref20());
    const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'higgsfield',
      '--res', '480p', '--duration', '4', '--ref-image', REF]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(r.json.estimateUsd, 0.3216);
    assert.equal(r.json.priceSource, 'live');
    assert.equal(r.json.overLimit, false);
    assert.equal(r.json.needsConfirmation, false);
  });
});
