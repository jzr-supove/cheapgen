// Higgsfield (pay-as-you-go API): the adapter called directly with a fake fetch (request
// building, live estimates, upload, submit with idempotent retries, status), then the CLI on the
// real data: keys, set-key, redaction, fallback, unknown outcomes, waiting, `prices --check`.
// The estimate answers and the newer models are in higgsfield-estimate.test.js. Response shapes come from https://docs.higgsfield.ai
// (fixtures marked _synthetic). Nothing here touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog } from '../src/catalog.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { ADAPTERS, supports } from '../src/providers/index.js';
import { PROVIDER_IDS, ENV_VARS } from '../src/config.js';
import { SubmitRejected, SubmitUnknown } from '../src/providers/errors.js';
import { buildCanonicalRequest } from '../src/request.js';
import { redact } from '../src/http.js';
import { createFakeFetch } from './helpers/fake-fetch.js';
import { createEnvironment, keysFor, runArgs, quoteArgs, approx, KEYS, walkFiles, PROMPT } from './helpers/harness.js';
import { routesFor, fixture, higgsfieldEstimate, submitCalls, providerOfCall, FAKE_MEDIA_BYTES,
  HIGGSFIELD_CORRELATION_ID } from './helpers/providers.js';

const API = 'https://api.higgsfield.ai';
const KEY = KEYS.HIGGSFIELD_API_KEY;
const [KEY_ID, KEY_SECRET] = KEY.split(':');
const REQUEST_ID = fixture('higgsfield', 'submit-success').request_id;
const STATUS_URL = `${API}/requests/${REQUEST_ID}/status`;
const T2V_URL = `${API}/bytedance/seedance-2.0/text-to-video`;
const I2V_URL = `${API}/bytedance/seedance-2.0/image-to-video`;
const ESTIMATE_URL = `${API}/estimate/bytedance/seedance-2.0/text-to-video`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ENTRY = { id: 'bytedance/seedance-2.0', modes: { 'text-to-video': 'text-to-video', 'image-to-video': 'image-to-video' },
  autoDuration: false, request: { imageToVideoAspect: null } };

const catalog = loadCatalog(SNAPSHOT_DATA_DIR);
const adapter = () => {
  assert.ok(ADAPTERS.higgsfield, 'the higgsfield adapter is registered in ADAPTERS');
  return ADAPTERS.higgsfield;
};
const request = (flags = {}) => buildCanonicalRequest('seedance-2.0',
  { prompt: PROMPT, res: '720p', duration: '5', aspect: '16:9', ...flags }, catalog, { cwd: os.tmpdir(), requirePrompt: false });

/** An adapter context over a fake fetch, a fake clock that sleeping advances, and a record of every sleep. */
function adapterCtx(routes = []) {
  const fake = createFakeFetch(routes);
  const clock = { ms: Date.parse('2026-11-30T12:00:00Z') };
  const sleeps = [];
  const ctx = { key: KEY, fetch: fake.fetch, memo: new Map(), now: () => new Date(clock.ms),
    sleep: async (ms) => { sleeps.push(ms); clock.ms += ms; } };
  return { ctx, fake, clock, sleeps, calls: fake.calls };
}

const failureOf = async (promise) => {
  try { await promise; } catch (err) { return err; }
  return assert.fail('expected the call to reject');
};

const OK = (over = {}, headers = { 'x-correlation-id': 'corr-ok' }) =>
  ({ status: 200, headers, json: { ...fixture('higgsfield', 'submit-success'), ...over } });
const FAIL = (status, json = { detail: 'boom' }, headers = {}) => ({ status, headers, json });
const NETWORK = { error: new TypeError('fetch failed') };
const TIMEOUT = { timeout: true };
const submitRoute = (...responses) => ({ method: 'POST', url: T2V_URL, responses });
const idempotencyKeys = (calls) => calls.map((c) => c.headers['idempotency-key']);

describe('the adapter is registered', () => {
  test('identity, billing and key variable', () => {
    const a = adapter();
    assert.equal(a.id, 'higgsfield');
    assert.equal(a.displayName, 'Higgsfield');
    assert.equal(a.envVar, 'HIGGSFIELD_API_KEY');
    assert.deepEqual(a.billing, { failedJobCharged: false, validationErrorMayCharge: false });
  });

  test('it comes fifth among the providers, followed only by OpenRouter and Krea', () => {
    assert.deepEqual(Object.keys(ADAPTERS).slice(4), ['higgsfield', 'openrouter', 'krea']);
    assert.deepEqual(PROVIDER_IDS.slice(4), ['higgsfield', 'openrouter', 'krea']);
    assert.equal(ENV_VARS.higgsfield, 'HIGGSFIELD_API_KEY');
  });
});

describe('buildRequest', () => {
  test('text-to-video posts the five fields to the model endpoint, duration as a number', () => {
    const built = adapter().buildRequest(request({ res: '1080p', duration: '8', aspect: '9:16' }), { entry: ENTRY });
    assert.equal(built.method, 'POST');
    assert.equal(built.url, T2V_URL);
    assert.deepEqual(built.body, { prompt: PROMPT, resolution: '1080p', duration: 8, aspect_ratio: '9:16', generate_audio: true });
    assert.equal(typeof built.body.duration, 'number');
  });

  test('audio off is sent as generate_audio false', () => {
    const { body } = adapter().buildRequest(request({ 'no-audio': true }), { entry: ENTRY });
    assert.equal(body.generate_audio, false);
  });

  test('image-to-video goes to its own endpoint with the image URL and no aspect ratio', () => {
    const r = request({ image: 'https://example.com/first-frame.png', aspect: '9:16' });
    const built = adapter().buildRequest(r, { entry: ENTRY, imageUrl: 'https://example.com/first-frame.png' });
    assert.equal(built.url, I2V_URL);
    assert.deepEqual(built.body, { prompt: PROMPT, resolution: '720p', duration: 5, generate_audio: true,
      image_url: 'https://example.com/first-frame.png' });
    assert.ok(!('aspect_ratio' in built.body));
  });
});

describe('livePrice', () => {
  const price = (over, flags, opts = {}) => {
    const h = adapterCtx([{ method: 'POST', url: ESTIMATE_URL, ...over }]);
    return adapter().livePrice(request(flags), h.ctx, { entry: ENTRY, ...opts }).then((live) => ({ live, ...h }));
  };

  test('posts the request body to the estimate endpoint with the key, and returns the dollar amount', async () => {
    const { live, calls } = await price({ status: 200, json: { usd: '0.47' } }, { res: '480p', duration: '6', aspect: '1:1' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, ESTIMATE_URL);
    assert.equal(calls[0].headers.authorization, `Key ${KEY}`);
    assert.deepEqual(calls[0].body, { prompt: PROMPT, resolution: '480p', duration: 6, aspect_ratio: '1:1', generate_audio: true });
    assert.deepEqual(live, { usd: 0.47, unit: 'request' });
  });

  for (const [name, over] of [
    ['a non-numeric amount', { status: 200, json: { usd: 'abc' } }],
    ['a negative amount', { status: 200, json: { usd: '-1' } }],
    ['no amount', { status: 200, json: { currency: 'USD' } }],
    ['a 403 answer', { status: 403, json: { detail: 'Insufficient balance' } }],
    ['a 500 answer', { status: 500, json: { detail: 'Internal Server Error' } }],
    ['a network error', { error: new TypeError('fetch failed') }],
  ]) {
    test(`${name} gives no live price`, async () => {
      assert.equal((await price(over)).live, null);
    });
  }

  test('an image-to-video request is estimated through text-to-video, with no image', async () => {
    const { live, calls } = await price({ status: 200, json: { usd: '0.31' } },
      { image: 'https://example.com/first-frame.png', res: '1080p', duration: '4', aspect: '9:16', 'no-audio': true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, ESTIMATE_URL);
    assert.deepEqual(calls[0].body, { prompt: PROMPT, resolution: '1080p', duration: 4, aspect_ratio: '9:16', generate_audio: false });
    assert.deepEqual(live, { usd: 0.31, unit: 'request' });
  });

  test('a request without a prompt is estimated with a placeholder prompt', async () => {
    const { calls } = await price({ status: 200, json: { usd: '0.2' } }, { prompt: undefined });
    assert.equal(calls[0].body.prompt, 'price estimate');
  });
});

describe('balance', () => {
  test('is unknown and costs no request', async () => {
    const h = adapterCtx();
    assert.equal(await adapter().balance(h.ctx), null);
    assert.equal(h.calls.length, 0);
  });
});

describe('upload', () => {
  const PUT_URL = fixture('higgsfield', 'upload-url').upload_url;
  const png = (t, name = 'first-frame.png', bytes = 'PNG-BYTES-123') => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-hf-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  };
  const routes = (over = {}) => [
    { method: 'POST', url: `${API}/files/generate-upload-url`, status: 200, json: fixture('higgsfield', 'upload-url'), ...over.init },
    { method: 'PUT', url: PUT_URL, status: 200, body: '', ...over.put },
  ];

  test('asks for an upload URL, PUTs the bytes with exactly the returned headers and no key, and returns the public URL', async (t) => {
    const file = png(t);
    const h = adapterCtx();
    const sent = [];
    h.ctx.fetch = async (url, init) => { sent.push({ url, init }); return h.fake.fetch(url, init); };
    h.fake.setRoutes(routes());
    const url = await adapter().upload(file, h.ctx);
    assert.equal(url, 'https://upload.higgsfield-test.example/public/first-frame-001.png');
    assert.equal(h.calls.length, 2);
    const [init, put] = h.calls;
    assert.equal(init.method, 'POST');
    assert.equal(init.url, `${API}/files/generate-upload-url`);
    assert.equal(init.headers.authorization, `Key ${KEY}`);
    assert.deepEqual(init.body, { content_type: 'image/png' });
    assert.equal(put.method, 'PUT');
    assert.equal(put.url, PUT_URL);
    assert.deepEqual(put.headers, { 'content-type': 'image/png', 'x-amz-tagging': 'retention=temporary' });
    assert.ok(!JSON.stringify(put).includes(KEY_SECRET), 'the key is not sent to the upload host');
    const body = sent[1].init.body;
    assert.equal(Buffer.from(await new Response(body).arrayBuffer()).toString(), 'PNG-BYTES-123');
  });

  test('asks for the content type of the file', async (t) => {
    const h = adapterCtx([
      { method: 'POST', url: `${API}/files/generate-upload-url`, status: 200,
        json: { ...fixture('higgsfield', 'upload-url'), content_type: 'image/jpeg',
          upload_headers: { 'Content-Type': 'image/jpeg', 'x-amz-tagging': 'retention=temporary' } } },
      { method: 'PUT', url: PUT_URL, status: 200, body: '' }]);
    await adapter().upload(png(t, 'photo.jpg'), h.ctx);
    assert.deepEqual(h.calls[0].body, { content_type: 'image/jpeg' });
    assert.deepEqual(h.calls[1].headers, { 'content-type': 'image/jpeg', 'x-amz-tagging': 'retention=temporary' });
  });

  const { upload_url: _u, ...withoutUploadUrl } = fixture('higgsfield', 'upload-url');
  const { public_url: _p, ...withoutPublicUrl } = fixture('higgsfield', 'upload-url');
  for (const [name, over] of [
    ['the upload URL request is refused', { init: { status: 403, json: { detail: 'Insufficient balance' } } }],
    ['the upload URL request fails with a server error', { init: { status: 500, json: { detail: 'boom' } } }],
    ['the answer has no upload_url', { init: { json: withoutUploadUrl } }],
    ['the answer has no public_url', { init: { json: withoutPublicUrl } }],
    ['the PUT is refused', { put: { status: 403, body: 'SignatureDoesNotMatch' } }],
    ['the PUT fails with a server error', { put: { status: 500, body: '' } }],
    ['the PUT has a network error', { put: { error: new TypeError('fetch failed') } }],
  ]) {
    test(`a clear rejection when ${name}`, async (t) => {
      const h = adapterCtx(routes(over));
      const err = await failureOf(adapter().upload(png(t), h.ctx));
      assert.ok(err instanceof SubmitRejected, `${err.name}: ${err.message}`);
    });
  }
});

describe('submit: what is sent and what comes back', () => {
  test('posts the built request with the key and a fresh UUID idempotency key', async () => {
    const h = adapterCtx([submitRoute(OK())]);
    const r = request();
    const accepted = await adapter().submit(r, h.ctx, { entry: ENTRY });
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, T2V_URL);
    assert.deepEqual(call.body, adapter().buildRequest(r, { entry: ENTRY }).body);
    assert.equal(call.headers.authorization, `Key ${KEY}`);
    assert.match(call.headers['idempotency-key'], UUID_V4);
    assert.equal(accepted.nativeId, REQUEST_ID);
  });

  test('two separate submits use different idempotency keys', async () => {
    const h = adapterCtx([submitRoute(OK())]);
    await adapter().submit(request(), h.ctx, { entry: ENTRY });
    await adapter().submit(request(), h.ctx, { entry: ENTRY });
    const [a, b] = idempotencyKeys(h.calls);
    assert.match(a, UUID_V4);
    assert.match(b, UUID_V4);
    assert.notEqual(a, b);
  });

  test('image-to-video posts to its endpoint with the image URL', async () => {
    const h = adapterCtx([{ method: 'POST', url: I2V_URL, ...OK() }]);
    const r = request({ image: 'https://example.com/a.png' });
    await adapter().submit(r, h.ctx, { entry: ENTRY, imageUrl: 'https://example.com/a.png' });
    assert.equal(h.calls[0].body.image_url, 'https://example.com/a.png');
    assert.ok(!('aspect_ratio' in h.calls[0].body));
  });

  test('returns the request id, the status URL and the correlation id', async () => {
    const h = adapterCtx([submitRoute(OK())]);
    assert.deepEqual(await adapter().submit(request(), h.ctx, { entry: ENTRY }),
      { nativeId: REQUEST_ID, meta: { statusUrl: STATUS_URL, correlationId: 'corr-ok' } });
  });

  test('a missing correlation id header is recorded as absent', async () => {
    const h = adapterCtx([submitRoute(OK({}, {}))]);
    const { meta } = await adapter().submit(request(), h.ctx, { entry: ENTRY });
    assert.equal(meta.correlationId ?? null, null);
  });

  for (const [name, statusUrl, expected] of [
    ['an https URL on platform.higgsfield.ai is kept', 'https://platform.higgsfield.ai/requests/abc/status', 'https://platform.higgsfield.ai/requests/abc/status'],
    ['a URL on another host is replaced', 'https://evil.example/requests/abc/status', STATUS_URL],
    ['a look-alike host is replaced', 'https://api.higgsfield.ai.evil.example/requests/abc/status', STATUS_URL],
    ['a URL with credentials for another host is replaced', 'https://api.higgsfield.ai@evil.example/requests/abc/status', STATUS_URL],
    ['a plain http URL is replaced', 'http://api.higgsfield.ai/requests/abc/status', STATUS_URL],
    ['a missing URL is built from the request id', undefined, STATUS_URL],
  ]) {
    test(`status URL: ${name}`, async () => {
      const h = adapterCtx([submitRoute(OK({ status_url: statusUrl }))]);
      const { meta } = await adapter().submit(request(), h.ctx, { entry: ENTRY });
      assert.equal(meta.statusUrl, expected);
    });
  }

  test('a 200 answer without a request id is an unknown outcome', async () => {
    const { request_id: _gone, ...noId } = fixture('higgsfield', 'submit-success');
    const h = adapterCtx([submitRoute({ status: 200, json: noId })]);
    const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
    assert.ok(err instanceof SubmitUnknown, `${err.name}: ${err.message}`);
  });
});

describe('submit: a refusal on the first attempt is final', () => {
  for (const [status, body, headers, text] of [
    [400, { detail: 'Invalid duration for this model' }, {}, 'Invalid duration for this model'],
    [401, fixture('higgsfield', 'submit-401'), {}, 'Invalid credentials'],
    [403, fixture('higgsfield', 'submit-403-balance'), {}, 'not_enough_credits'],
    [404, { detail: 'Model not found' }, {}, 'Model not found'],
    [422, fixture('higgsfield', 'submit-422'), {}, 'duration must be between 4 and 15'],
    [423, { detail: 'Model is blocked' }, {}, 'Model is blocked'],
    [429, fixture('higgsfield', 'submit-429'), { 'retry-after': '7' }, 'Too many requests are queued'],
  ]) {
    test(`${status} is a clear rejection with the provider's message, sent once and not retried`, async () => {
      const h = adapterCtx([submitRoute(FAIL(status, body, headers))]);
      const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
      assert.ok(err instanceof SubmitRejected, `${err.name}: ${err.message}`);
      assert.equal(err.status, status);
      assert.ok(err.message.includes(text), err.message);
      assert.equal(h.calls.length, 1);
      assert.deepEqual(h.sleeps, []);
    });
  }
});

describe('submit: an ambiguous first attempt is retried with the same idempotency key', () => {
  test('three 503s: three identical requests, sleeping 1 s then 2 s, then an unknown outcome naming the key', async () => {
    const h = adapterCtx([submitRoute(FAIL(503, fixture('higgsfield', 'submit-503'), { 'x-correlation-id': 'corr-503' }))]);
    const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
    assert.ok(err instanceof SubmitUnknown && !(err instanceof SubmitRejected), `${err.name}: ${err.message}`);
    assert.equal(h.calls.length, 3);
    assert.deepEqual(h.sleeps, [1000, 2000]);
    const [first, ...rest] = h.calls;
    for (const c of rest) {
      assert.equal(c.url, first.url);
      assert.deepEqual(c.body, first.body);
      assert.equal(c.headers['idempotency-key'], first.headers['idempotency-key']);
    }
    const key = first.headers['idempotency-key'];
    assert.match(key, UUID_V4);
    assert.ok(err.message.includes(key), err.message);
    assert.deepEqual(err.details, { idempotencyKey: key, correlationId: 'corr-503' });
  });

  test('network errors and timeouts are retried too; without a response the correlation id is null', async () => {
    const h = adapterCtx([submitRoute(NETWORK, TIMEOUT, NETWORK)]);
    const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
    assert.ok(err instanceof SubmitUnknown);
    assert.equal(h.calls.length, 3);
    assert.deepEqual(err.details, { idempotencyKey: h.calls[0].headers['idempotency-key'], correlationId: null });
  });

  test('a plain-text 502 is retried like any 5xx', async () => {
    const h = adapterCtx([submitRoute({ status: 502, body: 'Bad Gateway', headers: { 'content-type': 'text/plain' } })]);
    const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
    assert.ok(err instanceof SubmitUnknown);
    assert.equal(h.calls.length, 3);
  });

  test('a success on the retry returns normally, with that answer\'s ids', async () => {
    const h = adapterCtx([submitRoute(FAIL(500, { detail: 'Internal Server Error' }), NETWORK,
      OK({}, { 'x-correlation-id': 'corr-third' }))]);
    const accepted = await adapter().submit(request(), h.ctx, { entry: ENTRY });
    assert.equal(h.calls.length, 3);
    assert.deepEqual(h.sleeps, [1000, 2000]);
    assert.equal(new Set(idempotencyKeys(h.calls)).size, 1, 'one key for all attempts');
    assert.deepEqual(accepted, { nativeId: REQUEST_ID, meta: { statusUrl: STATUS_URL, correlationId: 'corr-third' } });
  });

  test('a success on the first retry stops there', async () => {
    const h = adapterCtx([submitRoute(TIMEOUT, OK())]);
    await adapter().submit(request(), h.ctx, { entry: ENTRY });
    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.sleeps, [1000]);
  });

  test('a Retry-After header sets the wait in seconds, capped at 30 s', async () => {
    const h = adapterCtx([submitRoute(FAIL(503, {}, { 'retry-after': '7' }), FAIL(503, {}, { 'retry-after': '600' }), FAIL(503))]);
    await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
    assert.deepEqual(h.sleeps, [7000, 30_000]);
  });

  for (const [status, body] of [[400, { detail: 'bad' }], [401, fixture('higgsfield', 'submit-401')],
    [403, fixture('higgsfield', 'submit-403-balance')], [422, fixture('higgsfield', 'submit-422')],
    [429, fixture('higgsfield', 'submit-429')]]) {
    test(`a ${status} on a retry is still an unknown outcome, because the first attempt may have been accepted`, async () => {
      const h = adapterCtx([submitRoute(FAIL(503, {}, { 'x-correlation-id': 'corr-first' }), FAIL(status, body))]);
      const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
      assert.ok(err instanceof SubmitUnknown && !(err instanceof SubmitRejected), `${err.name}: ${err.message}`);
      assert.equal(h.calls.length, 2, 'no further attempt after a refusal');
      const key = h.calls[0].headers['idempotency-key'];
      assert.ok(err.message.includes(key));
      assert.equal(err.details.idempotencyKey, key);
    });
  }

  describe('time limit', () => {
    /** Each attempt takes `seconds` of the fake clock before it fails with a 503. */
    const slowFailures = (h, seconds) => ({ method: 'POST', url: T2V_URL,
      responses: [() => { h.clock.ms += seconds * 1000; return FAIL(503); }] });

    test('no new attempt once 240 s have passed since the first one started', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([slowFailures(h, 130)]);
      const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
      assert.ok(err instanceof SubmitUnknown);
      assert.equal(h.calls.length, 2, 'the third attempt would start after 260 s');
      assert.ok(err.message.includes(h.calls[0].headers['idempotency-key']));
    });

    test('a first attempt that alone takes longer than that is not retried', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([slowFailures(h, 250)]);
      const err = await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
      assert.ok(err instanceof SubmitUnknown);
      assert.equal(h.calls.length, 1);
      assert.deepEqual(err.details, { idempotencyKey: h.calls[0].headers['idempotency-key'], correlationId: null });
    });

    test('attempts that finish well within it all happen', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([slowFailures(h, 60)]);
      await failureOf(adapter().submit(request(), h.ctx, { entry: ENTRY }));
      assert.equal(h.calls.length, 3);
    });
  });
});

describe('status', () => {
  const statusCtx = (json, { status = 200, url = STATUS_URL } = {}) =>
    adapterCtx([{ method: 'GET', url, status, json }]);
  const read = async (name, over = {}) => {
    const h = statusCtx({ ...fixture('higgsfield', `status-${name}`), ...over });
    return { s: await adapter().status(REQUEST_ID, h.ctx, { statusUrl: STATUS_URL }), ...h };
  };

  test('reads the status URL with the key', async () => {
    const { calls } = await read('queued');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, STATUS_URL);
    assert.equal(calls[0].headers.authorization, `Key ${KEY}`);
  });

  for (const [name, state] of [['queued', 'queued'], ['in-progress', 'running'], ['canceled', 'cancelled']]) {
    test(`${name} is ${state}`, async () => {
      const { s } = await read(name);
      assert.equal(s.state, state);
      assert.deepEqual(s.outputs, []);
    });
  }

  test('an unrecognised status is treated as still running', async () => {
    const { s } = await read('queued', { status: 'pending_review' });
    assert.equal(s.state, 'running');
  });

  test('completed with a video returns its URL', async () => {
    const { s } = await read('completed-video');
    assert.equal(s.state, 'succeeded');
    assert.deepEqual(s.outputs, ['https://cdn.cheapgen-test.example/out/higgsfield-1.mp4']);
  });

  test('completed with images returns every URL in order', async () => {
    const { s } = await read('completed-images');
    assert.equal(s.state, 'succeeded');
    assert.deepEqual(s.outputs, ['https://cdn.cheapgen-test.example/out/higgsfield-1.png',
      'https://cdn.cheapgen-test.example/out/higgsfield-2.png']);
  });

  test('failed carries the provider\'s error and is not the provider\'s fault', async () => {
    const { s } = await read('failed');
    assert.equal(s.state, 'failed');
    assert.deepEqual(s.outputs, []);
    assert.deepEqual(s.error, { code: null, message: 'The model could not render this prompt', providerFault: false });
  });

  test('failed without an error text says the job failed', async () => {
    const { s } = await read('failed', { error: null });
    assert.deepEqual(s.error, { code: null, message: 'the job failed', providerFault: false });
  });

  test('nsfw is a failure coded nsfw that mentions moderation and that nothing was charged', async () => {
    const { s } = await read('nsfw');
    assert.equal(s.state, 'failed');
    assert.equal(s.error.code, 'nsfw');
    assert.match(s.error.message, /moderation/i);
    assert.match(s.error.message, /(not|n't) charged/i);
    assert.equal(s.error.providerFault, false);
  });

  test('request data is gone after 7 days: a 404 is a failed job that says so, not an exception', async () => {
    const h = statusCtx({ detail: 'Request not found' }, { status: 404 });
    const s = await adapter().status(REQUEST_ID, h.ctx, { statusUrl: STATUS_URL });
    assert.equal(s.state, 'failed');
    assert.match(s.error.message, /7 days/);
    assert.match(s.error.message, /delet/i);
  });

  test('a rejected key throws an error carrying the HTTP status, so waiting stops', async () => {
    const h = statusCtx(fixture('higgsfield', 'submit-401'), { status: 401 });
    const err = await failureOf(adapter().status(REQUEST_ID, h.ctx, { statusUrl: STATUS_URL }));
    assert.equal(err.status, 401);
  });

  test('an allowed status URL from the submit answer is used as it is', async () => {
    const url = 'https://platform.higgsfield.ai/requests/abc/status';
    const h = statusCtx(fixture('higgsfield', 'status-queued'), { url });
    await adapter().status('abc', h.ctx, { statusUrl: url });
    assert.equal(h.calls[0].url, url);
  });

  for (const [name, meta] of [
    ['another host', { statusUrl: 'https://evil.example/requests/abc/status' }],
    ['a look-alike host', { statusUrl: 'https://api.higgsfield.ai.evil.example/requests/abc/status' }],
    ['credentials for another host', { statusUrl: 'https://api.higgsfield.ai@evil.example/requests/abc/status' }],
    ['plain http', { statusUrl: 'http://api.higgsfield.ai/requests/abc/status' }],
    ['no meta at all', undefined],
    ['meta without a status URL', {}],
  ]) {
    test(`${name}: the key goes to api.higgsfield.ai only`, async () => {
      const h = adapterCtx([{ method: 'GET', url: `${API}/requests/abc/status`, status: 200, json: fixture('higgsfield', 'status-queued') }]);
      const s = await adapter().status('abc', h.ctx, meta);
      assert.equal(s.state, 'queued');
      assert.deepEqual(h.calls.map((c) => c.url), [`${API}/requests/abc/status`]);
      assert.equal(h.calls[0].headers.authorization, `Key ${KEY}`);
    });
  }
});

describe('supports(): providers that cannot pick the duration themselves', () => {
  const synthetic = { models: { m: { providers: { picky: { id: 'x', autoDuration: false }, easy: { id: 'y' } } } } };
  const req = (over) => ({ model: 'm', mode: 'text-to-video', aspectRatio: '16:9', duration: 5, autoDuration: false, ...over });

  test('an entry with autoDuration false rejects an auto-duration request and says why', () => {
    const s = supports(synthetic, 'picky', req({ duration: -1, autoDuration: true }));
    assert.equal(s.ok, false);
    assert.match(s.reason, /auto/i);
    assert.match(s.reason, /picky/);
  });

  test('the same entry still accepts a fixed duration', () => {
    assert.equal(supports(synthetic, 'picky', req()).ok, true);
  });

  test('an entry without the flag still accepts auto duration', () => {
    assert.equal(supports(synthetic, 'easy', req({ duration: -1, autoDuration: true })).ok, true);
  });

  test('on the real catalog, Higgsfield does not offer seedance-2.0 with auto duration but fal does', () => {
    const r = buildCanonicalRequest('seedance-2.0', { prompt: 'x', duration: 'auto', 'allow-auto-duration': true }, catalog,
      { cwd: os.tmpdir(), requirePrompt: false });
    const hf = supports(catalog, 'higgsfield', r);
    assert.equal(hf.ok, false);
    assert.match(hf.reason, /auto/i);
    assert.equal(supports(catalog, 'fal', r).ok, true);
  });

  test('a fixed-duration request is supported by Higgsfield in both modes', () => {
    for (const flags of [{}, { image: 'https://example.com/a.png' }]) {
      const r = buildCanonicalRequest('seedance-2.0', { prompt: 'x', ...flags }, catalog, { cwd: os.tmpdir(), requirePrompt: false });
      assert.equal(supports(catalog, 'higgsfield', r).ok, true, r.mode);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The CLI on the real data. Higgsfield's live estimate is $0.30 unless a test says otherwise, which
// makes it the cheapest connected provider for seedance-2.0 at 480p (Replicate's bundled price is $0.40).

const V20 = ['seedance-2.0', '--res', '480p'];
const make = (t, spec, extra = {}) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor(...Object.keys(spec)),
  routes: routesFor(spec), ...extra });
const hf = (opts = {}) => ({ live: higgsfieldEstimate('0.30'), ...opts });
const hfCalls = (calls) => calls.filter((c) => new URL(c.url).hostname.endsWith('higgsfield.ai'));
const allText = (r) => r.stdout + r.stderr;

/** The key (or either half) must reach api.higgsfield.ai only, never the upload host or anyone else. */
function assertKeyStaysAtApi(e) {
  const sentTo = e.calls.filter((c) => JSON.stringify(c.headers).includes(KEY_ID) || JSON.stringify(c.headers).includes(KEY_SECRET));
  assert.ok(sentTo.length > 0, 'the key should be used');
  for (const c of sentTo) assert.equal(new URL(c.url).hostname, 'api.higgsfield.ai', `${c.method} ${c.url}`);
}

describe('run with Higgsfield', () => {
  test('the live estimate makes it cheapest; the job is submitted there and logged with its status URL', async (t) => {
    const e = make(t, { higgsfield: hf(), replicate: {} });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.provider, 'higgsfield');
    assert.equal(r.json.job, `higgsfield:${REQUEST_ID}`);
    approx(r.json.estimateUsd, 0.30);
    assert.equal(r.json.priceSource, 'live');
    assert.deepEqual(submitCalls(e.calls).map(providerOfCall), ['higgsfield']);

    const [submit] = submitCalls(e.calls, 'higgsfield');
    assert.equal(submit.url, T2V_URL);
    assert.deepEqual(submit.body, { prompt: PROMPT, resolution: '480p', duration: 5, aspect_ratio: '16:9', generate_audio: true });
    assert.equal(submit.headers.authorization, `Key ${KEY}`);
    assert.match(submit.headers['idempotency-key'], UUID_V4);
    const estimate = e.calls.find((c) => c.url === ESTIMATE_URL);
    assert.deepEqual(estimate.body, submit.body, 'the estimate asks about the same request');

    const [logged] = e.spendLines();
    assert.equal(logged.event, 'submitted');
    assert.equal(logged.job, `higgsfield:${REQUEST_ID}`);
    assert.deepEqual(logged.meta, { statusUrl: STATUS_URL, correlationId: HIGGSFIELD_CORRELATION_ID });
    assertKeyStaysAtApi(e);
  });

  test('without a live estimate the bundled price is used', async (t) => {
    const e = make(t, { higgsfield: { live: 'down' } });
    const r = await e.run(runArgs(...V20, '--duration', '10', '--dry-run'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.provider, 'higgsfield');
    assert.equal(r.json.priceSource, 'bundled');
    approx(r.json.estimateUsd, 0.804);
    assert.deepEqual(hfCalls(e.calls).map((c) => c.url), [ESTIMATE_URL]);
  });

  test('--wait polls the status URL, then downloads the video', async (t) => {
    const e = make(t, { higgsfield: hf({ states: ['queued', 'in-progress', 'completed-video'] }) });
    const r = await e.run(runArgs(...V20, '--wait'));
    assert.equal(r.code, 0, allText(r));
    const polls = e.calls.filter((c) => c.method === 'GET' && c.url === STATUS_URL);
    assert.equal(polls.length, 3);
    for (const p of polls) assert.equal(p.headers.authorization, `Key ${KEY}`);
    const [submitted, finished] = e.spendLines();
    assert.equal(submitted.event, 'submitted');
    assert.equal(finished.event, 'finished');
    assert.equal(finished.state, 'succeeded');
    assert.equal(fs.readFileSync(path.resolve(e.cwd, finished.files[0]), 'utf8'), FAKE_MEDIA_BYTES);
    const download = e.calls.find((c) => c.url.startsWith('https://cdn.cheapgen-test.example/'));
    assert.equal(download.headers.authorization, undefined, 'the key is not sent to the download host');
  });

  test('a failed job exits 6 with the provider\'s reason', async (t) => {
    const e = make(t, { higgsfield: hf({ states: ['failed'] }) });
    const r = await e.run(runArgs(...V20, '--wait'));
    assert.equal(r.code, 6, allText(r));
    assert.ok(r.error.message.includes('The model could not render this prompt'), r.error.message);
    assert.equal(e.spendLines().at(-1).state, 'failed');
  });

  test('a job stopped by content moderation exits 6 and says it was not charged', async (t) => {
    const e = make(t, { higgsfield: hf({ states: ['nsfw'] }) });
    const r = await e.run(runArgs(...V20, '--wait'));
    assert.equal(r.code, 6, allText(r));
    assert.match(r.error.message, /moderation/i);
    assert.match(r.error.message, /(not|n't) charged/i);
  });

  test('a dry run shows the request and sends only the estimate', async (t) => {
    const e = make(t, { higgsfield: hf() });
    const r = await e.run(runArgs(...V20, '--dry-run'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.request.url, T2V_URL);
    assert.deepEqual(r.json.request.body, { prompt: PROMPT, resolution: '480p', duration: 5, aspect_ratio: '16:9', generate_audio: true });
    assert.deepEqual(hfCalls(e.calls).map((c) => c.url), [ESTIMATE_URL]);
  });

  test('--no-audio and --aspect reach the request body', async (t) => {
    const e = make(t, { higgsfield: hf() });
    const r = await e.run(runArgs(...V20, '--aspect', '9:16', '--no-audio', '--duration', '8'));
    assert.equal(r.code, 0, allText(r));
    assert.deepEqual(submitCalls(e.calls, 'higgsfield')[0].body,
      { prompt: PROMPT, resolution: '480p', duration: 8, aspect_ratio: '9:16', generate_audio: false });
  });
});

describe('run with a first-frame image on Higgsfield', () => {
  const frame = (e) => {
    const file = path.join(e.cwd, 'first-frame.png');
    fs.writeFileSync(file, 'PNG-BYTES-123');
    return file;
  };

  test('a local image is uploaded without the key, then submitted by public URL without an aspect ratio', async (t) => {
    const e = make(t, { higgsfield: hf() });
    frame(e);
    const r = await e.run(runArgs(...V20, '--image', 'first-frame.png'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.provider, 'higgsfield');

    const steps = e.calls.map((c) => `${c.method} ${c.url.split('?')[0]}`);
    const at = (s) => steps.indexOf(s);
    assert.ok(at(`POST ${ESTIMATE_URL}`) >= 0 && at(`POST ${ESTIMATE_URL}`) < at(`POST ${API}/files/generate-upload-url`));
    assert.ok(at(`POST ${API}/files/generate-upload-url`) < at('PUT https://upload.higgsfield-test.example/presigned/first-frame-001.png'));
    assert.ok(at('PUT https://upload.higgsfield-test.example/presigned/first-frame-001.png') < at(`POST ${I2V_URL}`));

    const put = e.calls.find((c) => c.method === 'PUT');
    assert.deepEqual(put.headers, { 'content-type': 'image/png', 'x-amz-tagging': 'retention=temporary' });
    assert.deepEqual(submitCalls(e.calls, 'higgsfield')[0].body, { prompt: PROMPT, resolution: '480p', duration: 5,
      generate_audio: true, image_url: 'https://upload.higgsfield-test.example/public/first-frame-001.png' });
    const estimate = e.calls.find((c) => c.url === ESTIMATE_URL);
    assert.ok(!('image_url' in estimate.body), 'the estimate goes through text-to-video, which takes no image');
    assertKeyStaysAtApi(e);
  });

  test('an image URL is passed through without an upload', async (t) => {
    const e = make(t, { higgsfield: hf() });
    const r = await e.run(runArgs(...V20, '--image', 'https://example.com/a.png'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(e.calls.filter((c) => c.method === 'PUT' || c.url.includes('/files/')).length, 0);
    assert.equal(submitCalls(e.calls, 'higgsfield')[0].body.image_url, 'https://example.com/a.png');
  });

  test('a failed upload is a clear rejection that falls back to the next provider', async (t) => {
    const e = make(t, { higgsfield: hf(), replicate: {} });
    frame(e);
    e.setRoutes([...routesFor({ higgsfield: hf(), replicate: {} }).filter((x) => x.method !== 'PUT'),
      { method: 'PUT', url: /^https:\/\/upload\.higgsfield-test\.example\//, status: 403, body: 'SignatureDoesNotMatch' },
      { method: 'POST', url: 'https://api.replicate.com/v1/files', status: 201, json: fixture('replicate', 'file-upload') }]);
    const r = await e.run(runArgs(...V20, '--image', 'first-frame.png'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.provider, 'replicate');
    assert.equal(submitCalls(e.calls, 'higgsfield').length, 0);
  });

  test('a dry run does not upload', async (t) => {
    const e = make(t, { higgsfield: hf() });
    frame(e);
    const r = await e.run(runArgs(...V20, '--image', 'first-frame.png', '--dry-run'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.request.url, I2V_URL);
    assert.deepEqual(hfCalls(e.calls).map((c) => c.url), [ESTIMATE_URL]);
    assert.equal(e.calls.filter((c) => c.method === 'PUT').length, 0);
  });
});

describe('auto duration never goes to Higgsfield', () => {
  test('with another provider connected, that one is used and Higgsfield is not contacted', async (t) => {
    const e = make(t, { higgsfield: hf(), replicate: {} });
    const r = await e.run(runArgs(...V20, '--duration', 'auto', '--allow-auto-duration', '--yes'));
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.provider, 'replicate');
    assert.deepEqual(hfCalls(e.calls), []);
  });

  test('pinning Higgsfield with --provider fails and explains that auto duration is not offered', async (t) => {
    const e = make(t, { higgsfield: hf() });
    const r = await e.run(runArgs(...V20, '--duration', 'auto', '--allow-auto-duration', '--provider', 'higgsfield'));
    assert.equal(r.code, 3, allText(r));
    assert.match(r.error.message, /higgsfield/i);
    assert.match(r.error.message, /auto/i);
    assert.deepEqual(hfCalls(e.calls), []);
  });
});

describe('fallback and unknown outcomes with Higgsfield', () => {
  for (const [name, outcome] of [['out of balance (403)', 'insufficient'], ['queue full (429)', 'rate-limited'],
    ['bad key (401)', 'unauthorized'], ['refused parameters (422)', 'validation']]) {
    test(`${name} falls back to the next-cheapest provider, trying Higgsfield once`, async (t) => {
      const e = make(t, { higgsfield: hf({ submit: outcome }), replicate: {} });
      const r = await e.run(runArgs(...V20));
      assert.equal(r.code, 0, allText(r));
      assert.equal(r.json.provider, 'replicate');
      assert.deepEqual(submitCalls(e.calls).map(providerOfCall), ['higgsfield', 'replicate']);
      assert.match(r.stderr, /higgsfield/i);
      const logged = e.spendLines().filter((l) => l.event === 'submitted');
      assert.equal(logged.length, 1);
      assert.ok(logged[0].job.startsWith('replicate:'));
    });
  }

  test('when Higgsfield is the only provider and refuses, run fails with exit 3 and quotes its message', async (t) => {
    const e = make(t, { higgsfield: hf({ submit: 'insufficient' }) });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 3, allText(r));
    assert.match(r.error.message, /not_enough_credits/);
    assert.equal(e.spendLines().length, 0);
  });

  test('three 503s stop with exit 5: same request and key each time, no other provider, and a submit_unknown line', async (t) => {
    const e = make(t, { higgsfield: hf({ submit: 'unavailable' }), replicate: {} });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 5, allText(r));
    assert.equal(r.error.provider, 'higgsfield');
    const posts = submitCalls(e.calls);
    assert.deepEqual(posts.map(providerOfCall), ['higgsfield', 'higgsfield', 'higgsfield']);
    const key = posts[0].headers['idempotency-key'];
    assert.match(key, UUID_V4);
    for (const p of posts) {
      assert.equal(p.headers['idempotency-key'], key);
      assert.deepEqual(p.body, posts[0].body);
    }
    assert.ok(r.error.message.includes(key), 'the message names the idempotency key');
    assert.match(r.error.message, /Higgsfield/);

    const lines = e.spendLines();
    assert.equal(lines.length, 1);
    const { at, estimateUsd, ...line } = lines[0];
    assert.ok(Number.isFinite(Date.parse(at)));
    approx(estimateUsd, 0.30);
    assert.deepEqual(line, { event: 'submit_unknown', provider: 'higgsfield', model: 'seedance-2.0', mode: 'text-to-video',
      params: { resolution: '480p', duration: 5, aspectRatio: '16:9', audio: true },
      idempotencyKey: key, correlationId: HIGGSFIELD_CORRELATION_ID });
  });

  test('a network error on every attempt logs a null correlation id', async (t) => {
    const e = make(t, { higgsfield: hf({ submit: 'network-error' }) });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 5, allText(r));
    assert.equal(submitCalls(e.calls, 'higgsfield').length, 3);
    const line = e.spendLines()[0];
    assert.equal(line.event, 'submit_unknown');
    assert.equal(line.correlationId, null);
    assert.match(line.idempotencyKey, UUID_V4);
  });

  test('a success on the second attempt is accepted and logged as a normal job', async (t) => {
    const e = make(t, { higgsfield: hf({ submit: { responses: [{ error: new TypeError('fetch failed') },
      { status: 200, headers: { 'x-correlation-id': 'corr-retry' }, json: fixture('higgsfield', 'submit-success') }] } }) });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 0, allText(r));
    assert.equal(submitCalls(e.calls, 'higgsfield').length, 2);
    const [line, ...rest] = e.spendLines();
    assert.equal(rest.length, 0);
    assert.equal(line.event, 'submitted');
    assert.equal(line.meta.correlationId, 'corr-retry');
  });

  test('an unknown outcome is not counted by spend', async (t) => {
    const e = make(t, { higgsfield: hf({ submit: 'unavailable' }) });
    assert.equal((await e.run(runArgs(...V20))).code, 5);
    const spend = await e.run(['spend', '--json']);
    assert.equal(spend.code, 0, spend.stderr);
    assert.equal(spend.json.totalUsd, 0);
    assert.deepEqual(spend.json.jobs, []);
  });
});

describe('wait and status for a Higgsfield job', () => {
  const submitted = (meta) => ({ event: 'submitted', job: `higgsfield:${REQUEST_ID}`, provider: 'higgsfield', model: 'seedance-2.0',
    mode: 'text-to-video', params: { resolution: '480p', duration: 5, aspectRatio: '16:9', audio: true }, estimateUsd: 0.3,
    priceSource: 'live', at: '2026-11-30T11:00:00.000Z', ...(meta ? { meta } : {}) });
  const finishing = (url) => ({ method: 'GET', url, responses: [
    { status: 200, json: fixture('higgsfield', 'status-in-progress') },
    { status: 200, json: fixture('higgsfield', 'status-completed-video') }] });

  test('wait reads the status URL recorded in the spend log', async (t) => {
    const url = `https://platform.higgsfield.ai/requests/${REQUEST_ID}/status`;
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'), routes: [finishing(url)] });
    e.writeSpendLines([submitted({ statusUrl: url, correlationId: 'c-1' })]);
    const r = await e.run(['wait', `higgsfield:${REQUEST_ID}`, '--no-download', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.state, 'succeeded');
    assert.deepEqual(r.json.outputs, ['https://cdn.cheapgen-test.example/out/higgsfield-1.mp4']);
    assert.deepEqual(e.calls.map((c) => c.url), [url, url]);
  });

  test('without a recorded URL it uses the API host', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'), routes: [finishing(STATUS_URL)] });
    const r = await e.run(['wait', `higgsfield:${REQUEST_ID}`, '--no-download', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.deepEqual(e.calls.map((c) => c.url), [STATUS_URL, STATUS_URL]);
    assertKeyStaysAtApi(e);
  });

  test('a recorded URL on another host is ignored and the key goes only to the API host', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'), routes: [finishing(STATUS_URL)] });
    e.writeSpendLines([submitted({ statusUrl: `https://evil.example/requests/${REQUEST_ID}/status`, correlationId: null })]);
    const r = await e.run(['wait', `higgsfield:${REQUEST_ID}`, '--no-download', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.ok(e.calls.every((c) => c.url === STATUS_URL), JSON.stringify(e.calls.map((c) => c.url)));
    assertKeyStaysAtApi(e);
  });

  test('a job whose data Higgsfield has deleted fails with an explanation', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
      routes: [{ method: 'GET', url: STATUS_URL, status: 404, json: { detail: 'Request not found' } }] });
    const r = await e.run(['wait', `higgsfield:${REQUEST_ID}`, '--no-download', '--json']);
    assert.equal(r.code, 6, allText(r));
    assert.match(r.error.message, /7 days/);
  });

  test('status maps in_progress to running', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
      routes: [{ method: 'GET', url: STATUS_URL, status: 200, json: fixture('higgsfield', 'status-in-progress') }] });
    const r = await e.run(['status', `higgsfield:${REQUEST_ID}`, '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.equal(r.json.state, 'running');
  });

  test('a job id for Higgsfield is refused when it is not connected', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('kie') });
    const r = await e.run(['wait', `higgsfield:${REQUEST_ID}`, '--json']);
    assert.equal(r.code, 3);
    assert.equal(r.error.code, 'not_connected');
  });
});

describe('provider lists show Higgsfield', () => {
  test('providers --json lists it fifth with its key variable', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield') });
    const r = await e.run(['providers', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.deepEqual(r.json.providers.map((p) => p.id), ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield', 'openrouter', 'krea']);
    const p = r.json.providers.find((x) => x.id === 'higgsfield');
    assert.deepEqual([p.name, p.envVar, p.connected, p.keySource, p.balance], ['Higgsfield', 'HIGGSFIELD_API_KEY', true, 'env', null]);
  });

  test('models --json: only seedance-2.0, seedance-2.5 and seedream-5-pro list Higgsfield', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield') });
    const r = await e.run(['models', '--json']);
    const withHf = r.json.models.filter((m) => m.providers.some((p) => p.id === 'higgsfield'));
    assert.deepEqual(withHf.map((m) => m.id).sort(), ['seedance-2.0', 'seedance-2.5', 'seedream-5-pro']);
    for (const m of withHf) assert.equal(m.providers.find((p) => p.id === 'higgsfield').connected, true, m.id);
  });

  test('quote lists Higgsfield for seedance-2.0, priced per second from the bundled table', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(quoteArgs('seedance-2.0', '--res', '1080p', '--duration', '10'));
    const q = r.json.quotes.find((x) => x.provider === 'higgsfield');
    approx(q.usd, 4.293);
    assert.equal(q.source, 'bundled');
    assert.equal(q.connected, false);
    assert.equal(e.calls.length, 0);
  });
});

describe('Higgsfield keys', () => {
  const PAIR = { HF_API_KEY_ID: 'hf-id-Abcd1234', HF_API_KEY_SECRET: 'hf-secret-Wxyz5678' };
  const PAIR_KEY = 'hf-id-Abcd1234:hf-secret-Wxyz5678';
  const PAIR_SOURCE = 'HF_API_KEY_ID + HF_API_KEY_SECRET';
  const mask = (key) => `****${key.slice(-4)}`;
  // `providers` refuses to run with no key at all, so the not-connected cases also connect Kie.
  const env = (t, vars, { withKie = false } = {}) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR,
    env: { ...(withKie ? { KIE_API_KEY: KEYS.KIE_API_KEY } : {}), ...vars }, routes: withKie ? routesFor({ kie: {} }) : [] });
  const getKey = (e) => e.run(['config', 'get-key', 'higgsfield', '--json']);
  const estimateAuth = async (e) => {
    e.setRoutes(routesFor({ higgsfield: hf() }));
    await e.run(quoteArgs(...V20));
    return e.calls.find((c) => c.url === ESTIMATE_URL)?.headers.authorization;
  };

  test('HIGGSFIELD_API_KEY connects it, from the environment', async (t) => {
    const e = env(t, { HIGGSFIELD_API_KEY: KEY });
    const r = await getKey(e);
    assert.deepEqual(r.json, { provider: 'higgsfield', envVar: 'HIGGSFIELD_API_KEY', set: true, source: 'env', masked: mask(KEY) });
    assert.match((await e.run(['providers'])).stdout, /higgsfield\s+connected \(key from HIGGSFIELD_API_KEY\)/);
  });

  test('a key id and a key secret together make one key, shown with their own names as the source', async (t) => {
    const e = env(t, PAIR);
    const got = await getKey(e);
    assert.equal(got.code, 0, allText(got));
    assert.equal(got.json.set, true);
    assert.equal(got.json.source, 'env');
    assert.equal(got.json.masked, mask(PAIR_KEY));
    assert.ok(!allText(got).includes(PAIR.HF_API_KEY_SECRET));

    const text = await e.run(['config', 'get-key', 'higgsfield']);
    assert.ok(text.stdout.includes(PAIR_SOURCE), text.stdout);
    assert.ok(text.stdout.includes(mask(PAIR_KEY)));
    const list = await e.run(['config', 'list']);
    const line = list.stdout.split('\n').find((l) => /higgsfield/i.test(l));
    assert.ok(line.includes(PAIR_SOURCE), line);
    assert.ok(line.includes(mask(PAIR_KEY)), line);
    const providers = await e.run(['providers']);
    assert.match(providers.stdout, new RegExp(`higgsfield\\s+connected \\(key from ${PAIR_SOURCE.replace(/[+]/g, '\\+')}\\)`));
    const listJson = await e.run(['config', 'list', '--json']);
    assert.equal(listJson.json.keys.find((k) => k.provider === 'higgsfield').set, true);
  });

  test('the pair is sent as one key, KEY_ID:KEY_SECRET', async (t) => {
    assert.equal(await estimateAuth(env(t, PAIR)), `Key ${PAIR_KEY}`);
  });

  test('HIGGSFIELD_API_KEY wins over the pair', async (t) => {
    const e = env(t, { HIGGSFIELD_API_KEY: KEY, ...PAIR });
    assert.equal((await getKey(e)).json.masked, mask(KEY));
    assert.equal(await estimateAuth(e), `Key ${KEY}`);
  });

  for (const [label, value] of [['unset', undefined], ['empty', ''], ['an unfilled ${...} placeholder', '${user_config.higgsfield_api_key}'],
    ['an unfilled $VAR placeholder', '$HIGGSFIELD_API_KEY']]) {
    test(`HIGGSFIELD_API_KEY ${label}: the pair is used`, async (t) => {
      const e = env(t, { ...(value === undefined ? {} : { HIGGSFIELD_API_KEY: value }), ...PAIR });
      const r = await getKey(e);
      assert.equal(r.json.masked, mask(PAIR_KEY));
      assert.equal(await estimateAuth(e), `Key ${PAIR_KEY}`);
    });
  }

  test('an unfilled HIGGSFIELD_API_KEY placeholder does not hide a stored key', async (t) => {
    const e = env(t, { HIGGSFIELD_API_KEY: '${user_config.higgsfield_api_key}' });
    await e.run(['config', 'set-key', 'higgsfield'], { stdin: 'stored-id-12345678:stored-secret-12345678\n' });
    const r = await getKey(e);
    assert.equal(r.json.source, 'file');
    assert.equal(r.json.masked, mask('stored-id-12345678:stored-secret-12345678'));
  });

  test('the environment (the pair too) wins over the config file', async (t) => {
    const e = env(t, PAIR);
    await e.run(['config', 'set-key', 'higgsfield'], { stdin: 'stored-id-12345678:stored-secret-12345678\n' });
    const r = await getKey(e);
    assert.equal(r.json.source, 'env');
    assert.equal(r.json.masked, mask(PAIR_KEY));
  });

  for (const [label, vars] of [
    ['only the key id is set', { HF_API_KEY_ID: PAIR.HF_API_KEY_ID }],
    ['only the key secret is set', { HF_API_KEY_SECRET: PAIR.HF_API_KEY_SECRET }],
    ['the key id is empty', { HF_API_KEY_ID: '', HF_API_KEY_SECRET: PAIR.HF_API_KEY_SECRET }],
    ['the key secret is blank', { HF_API_KEY_ID: PAIR.HF_API_KEY_ID, HF_API_KEY_SECRET: '   ' }],
    ['the key id is an unfilled placeholder', { HF_API_KEY_ID: '${user_config.hf_key_id}', HF_API_KEY_SECRET: PAIR.HF_API_KEY_SECRET }],
    ['the key secret is an unfilled placeholder', { HF_API_KEY_ID: PAIR.HF_API_KEY_ID, HF_API_KEY_SECRET: '$HF_API_KEY_SECRET' }],
    ['HF_KEY and HF_API_KEY are set (they are not read)', { HF_KEY: 'a-key-id-12345:a-key-secret-12345', HF_API_KEY: 'b-key-id-12345:b-key-secret-12345' }],
    ['HF_API_KEY is set next to only one half of the pair', { HF_API_KEY: PAIR_KEY, HF_API_KEY_ID: PAIR.HF_API_KEY_ID }],
  ]) {
    test(`not connected when ${label}`, async (t) => {
      const e = env(t, vars, { withKie: true });
      const r = await getKey(e);
      assert.equal(r.code, 3, allText(r));
      assert.equal(r.error.code, 'not_connected');
      const providers = await e.run(['providers', '--json']);
      assert.equal(providers.json.providers.find((p) => p.id === 'higgsfield').connected, false);
    });
  }
});

describe('config set-key higgsfield', () => {
  const prompter = (answer) => {
    const calls = [];
    const fn = async (...args) => { calls.push(args); return answer; };
    fn.calls = calls;
    return fn;
  };
  const stored = (e) => (fs.existsSync(e.userConfigPath) ? fs.readFileSync(e.userConfigPath, 'utf8') : '');

  test('asks for KEY_ID:KEY_SECRET and stores the trimmed answer like other keys', async (t) => {
    const e = createEnvironment(t);
    const p = prompter('  my-key-id-1234:my-key-secret-5678 \n');
    const r = await e.run(['config', 'set-key', 'higgsfield', '--json'], { promptSecret: p });
    assert.equal(r.code, 0, allText(r));
    assert.deepEqual(p.calls.map((c) => c[0]), ['Higgsfield key (KEY_ID:KEY_SECRET, hidden): ']);
    assert.ok(stored(e).includes('"my-key-id-1234:my-key-secret-5678"'));
    assert.ok(!allText(r).includes('my-key-secret-5678'));
    const got = await e.run(['config', 'get-key', 'higgsfield', '--json']);
    assert.deepEqual([got.json.source, got.json.masked], ['file', '****5678']);
  });

  test('a key piped on standard input is stored when valid', async (t) => {
    const e = createEnvironment(t);
    const r = await e.run(['config', 'set-key', 'higgsfield'], { stdin: 'piped-id-1234:piped-secret-5678\n' });
    assert.equal(r.code, 0, allText(r));
    assert.ok(stored(e).includes('"piped-id-1234:piped-secret-5678"'));
  });

  for (const [label, input] of [
    ['no colon', 'justonepiece-of-text-1234'],
    ['two colons', 'first-part-1234:second-part-5678:third-part-9012'],
    ['an empty key id', ':only-the-secret-5678'],
    ['an empty secret', 'only-the-key-id-1234:'],
    ['a space inside', 'key-id-1234: secret-with-space-5678'],
    ['a tab inside', 'key-id-1234:secret\twith-tab-5678'],
  ]) {
    test(`${label} is a usage error, nothing is stored and the input is not printed`, async (t) => {
      const e = createEnvironment(t);
      for (const answer of [{ promptSecret: prompter(input) }, { stdin: `${input}\n` }]) {
        const r = await e.run(['config', 'set-key', 'higgsfield'], answer);
        assert.equal(r.code, 2, allText(r));
        assert.match(allText(r), /KEY_ID:KEY_SECRET/);
        assert.ok(!stored(e).includes('"key"'), 'nothing stored');
        for (const piece of [input, ...input.split(/[:\s]/).filter((s) => s.length >= 8)]) {
          assert.ok(!allText(r).includes(piece), `the output repeats part of the input: ${piece}`);
        }
      }
    });
  }

  test('an empty answer is a usage error and nothing is stored', async (t) => {
    const e = createEnvironment(t);
    const p = prompter('');
    const r = await e.run(['config', 'set-key', 'higgsfield'], { promptSecret: p });
    assert.equal(p.calls.length, 1, 'the key was asked for');
    assert.equal(r.code, 2);
    assert.ok(!stored(e).includes('"key"'));
  });

  test('a rejected answer leaves an earlier stored key unchanged', async (t) => {
    const e = createEnvironment(t);
    const first = await e.run(['config', 'set-key', 'higgsfield'], { stdin: 'first-id-12345678:first-secret-12345678\n' });
    assert.equal(first.code, 0, allText(first));
    const before = stored(e);
    assert.ok(before.includes('first-id-12345678:first-secret-12345678'));
    const r = await e.run(['config', 'set-key', 'higgsfield'], { promptSecret: prompter('no-colon-here-12345') });
    assert.equal(r.code, 2);
    assert.equal(stored(e), before);
  });

  test('other providers keep accepting a key without a colon', async (t) => {
    const e = createEnvironment(t);
    const r = await e.run(['config', 'set-key', 'kie'], { stdin: 'plain-kie-key-123456\n' });
    assert.equal(r.code, 0, allText(r));
  });
});

describe('redaction of Higgsfield keys', () => {
  test('redact() removes a "Key id:secret" credential whose secret has characters beyond letters, digits, dots and dashes', () => {
    const out = redact('Invalid credentials: Key abc123:s3cr/et+v=al== (request failed)', []);
    assert.ok(!/abc123|s3cr|et\+v|al==/.test(out), out);
    assert.match(out, /Invalid credentials/);
  });

  const scenarios = [
    { name: 'a refusal echoing the whole Authorization header', code: 3,
      submit: (req) => FAIL(401, { detail: `Invalid credentials ${req.headers.authorization}` }) },
    { name: 'a refusal echoing only the key secret', code: 3, submit: () => FAIL(401, { detail: `bad secret ${KEY_SECRET}` }) },
    { name: 'a refusal echoing only the key id', code: 3, submit: () => FAIL(403, { detail: `unknown key id ${KEY_ID}` }) },
    { name: 'a refusal echoing the secret in a list of details', code: 3,
      submit: () => FAIL(422, { detail: [{ loc: ['header', 'authorization'], msg: `bad value ${KEY_SECRET}`, type: 'value_error' }] }) },
    { name: 'an unknown outcome whose 503 body echoes only the secret', code: 5, submit: () => FAIL(503, { detail: `upstream saw ${KEY_SECRET}` }) },
    { name: 'a network error whose message holds the whole key', code: 5, submit: { error: new TypeError(`fetch failed: Key ${KEY}`) } },
    { name: 'a network error whose message holds only the key id', code: 5, submit: { error: new TypeError(`fetch failed for ${KEY_ID}`) } },
  ];
  for (const s of scenarios) {
    for (const json of [false, true]) {
      test(`${s.name}${json ? ' (--json)' : ''}: no output, spend log or file holds the key or either half`, async (t) => {
        const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
          routes: routesFor({ higgsfield: hf({ submit: s.submit }) }) });
        const argv = ['run', ...V20, '--prompt', PROMPT];
        if (json) argv.push('--json');
        const r = await e.run(argv);
        assert.equal(r.code, s.code, allText(r));
        assert.ok(e.calls.some((c) => JSON.stringify(c.headers).includes(KEY_SECRET)), 'the key was used');
        assertNothingLeaked(e);
      });
    }
  }

  test('a failed job whose error text holds the secret is redacted in output and the spend log', async (t) => {
    const routes = routesFor({ higgsfield: hf({ states: ['failed'] }) });
    routes.find((x) => x.method === 'GET' && String(x.url).includes('requests')).responses =
      [{ status: 200, json: { ...fixture('higgsfield', 'status-failed'), error: `auth ${KEY_SECRET} rejected for ${KEY_ID}` } }];
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'), routes });
    const r = await e.run(runArgs(...V20, '--wait'));
    assert.equal(r.code, 6, allText(r));
    assertNothingLeaked(e);
  });

  test('a key stored with set-key is redacted in the same way', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR,
      routes: routesFor({ higgsfield: hf({ submit: () => FAIL(401, { detail: `bad secret ${KEY_SECRET}` }) }) }) });
    await e.run(['config', 'set-key', 'higgsfield'], { stdin: `${KEY}\n` });
    const r = await e.run(runArgs(...V20));
    assert.equal(r.code, 3, allText(r));
    assert.ok(e.calls.some((c) => JSON.stringify(c.headers).includes(KEY_SECRET)));
    const text = [e.allOutput(), e.spendText(), ...walkFiles(e.home).filter((f) => f !== e.userConfigPath && f !== e.spendPath)
      .map((f) => fs.readFileSync(f, 'utf8'))].join('\n');
    for (const secret of [KEY, KEY_ID, KEY_SECRET]) assert.ok(!text.includes(secret), secret.slice(0, 10));
  });

  function assertNothingLeaked(e) {
    const haystacks = { output: e.allOutput(), spendLog: e.spendText() };
    for (const dir of [e.home, e.cwd]) {
      for (const f of walkFiles(dir)) if (!f.endsWith('.mp4')) haystacks[f] = fs.readFileSync(f, 'utf8');
    }
    for (const [where, text] of Object.entries(haystacks)) {
      for (const secret of [KEY, KEY_ID, KEY_SECRET]) {
        assert.ok(!text.includes(secret), `${secret.slice(0, 12)}... leaked into ${where}`);
      }
    }
  }
});

describe('prices --check for Higgsfield', () => {
  const SOURCE = 'https://dash.higgsfield.ai/models/bytedance/seedance-2.0/text-to-video/llms.txt';
  const PER_SECOND = { '480p': 0.0804, '720p': 0.1735, '1080p': 0.4293 };
  const entry = (resolution, mode = '*') => ({ provider: 'higgsfield', model: 'seedance-2.0', mode, when: { resolution },
    pricing: { type: 'perSecond', usd: PER_SECOND[resolution] }, sourceUrl: SOURCE, verifiedOn: '2026-11-30' });

  /** The real data files, with seedance-2.0 mapped for Higgsfield and prices.json holding only Higgsfield entries. */
  function dataDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-data-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const f of fs.readdirSync(SNAPSHOT_DATA_DIR)) fs.copyFileSync(path.join(SNAPSHOT_DATA_DIR, f), path.join(dir, f));
    const models = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'));
    models['seedance-2.0'].providers.higgsfield = ENTRY;
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify(models));
    fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1,
      entries: [entry('480p'), entry('720p'), entry('1080p', 'image-to-video')] }));
    return dir;
  }
  const run = async (t, { keys = ['higgsfield'], route } = {}) => {
    const e = createEnvironment(t, { dataDir: dataDir(t), env: keysFor(...keys), routes: route ? [route] : [] });
    const r = await e.run(['prices', '--check', '--json']);
    assert.equal(r.code, 0, r.stderr);
    return { e, r };
  };
  const find = (r, resolution) => r.json.results.find((x) => x.provider === 'higgsfield' && x.when.resolution === resolution);
  const estimateAt = (perSecond) => ({ method: 'POST', url: /^https:\/\/api\.higgsfield\.ai\/estimate\//,
    responses: [(req) => ({ status: 200, json: { usd: String((perSecond[req.body.resolution] ?? 0.05) * req.body.duration) } })] });

  test('without a key every entry is unchecked, needs a key, and nothing is sent', async (t) => {
    const { e, r } = await run(t, { keys: [] });
    assert.equal(e.calls.length, 0);
    for (const res of ['480p', '720p', '1080p']) {
      assert.equal(find(r, res).status, 'unchecked', res);
      assert.match(find(r, res).reason, /needs a key/i);
    }
  });

  test('with a key each entry is estimated and compared per second', async (t) => {
    const { e, r } = await run(t, { route: estimateAt({ '480p': 0.0804, '720p': 0.2, '1080p': 0.4293 }) });
    assert.equal(find(r, '480p').status, 'same');
    approx(find(r, '480p').liveUsd, 0.0804);
    assert.equal(find(r, '720p').status, 'changed');
    approx(find(r, '720p').liveUsd, 0.2);
    approx(find(r, '720p').bundledUsd, 0.1735);
    assert.equal(find(r, '1080p').status, 'same');
    assert.equal(e.calls.length, 3, 'one estimate per entry');
    for (const c of e.calls) {
      assert.equal(c.url, ESTIMATE_URL, 'an image-to-video entry is estimated through text-to-video too');
      assert.equal(c.headers.authorization, `Key ${KEY}`);
      assert.equal(typeof c.body.duration, 'number');
      assert.ok(!('image_url' in c.body));
    }
    assert.deepEqual(e.calls.map((c) => c.body.resolution).sort(), ['1080p', '480p', '720p']);
  });

  for (const [name, route] of [
    ['a 503', { status: 503, json: { detail: 'unavailable' } }],
    ['a network error', { error: new TypeError('fetch failed') }],
    ['an unusable amount', { status: 200, json: { usd: 'abc' } }],
  ]) {
    test(`${name} makes every entry unavailable`, async (t) => {
      const { r } = await run(t, { route: { method: 'POST', url: /^https:\/\/api\.higgsfield\.ai\/estimate\//, ...route } });
      for (const res of ['480p', '720p', '1080p']) assert.equal(find(r, res).status, 'unavailable', res);
    });
  }

  test('the output never prints the key', async (t) => {
    const { e } = await run(t, { route: estimateAt(PER_SECOND) });
    assert.ok(e.calls.some((c) => c.headers.authorization === `Key ${KEY}`), 'the key was used');
    assert.ok(!e.allOutput().includes(KEY_SECRET));
  });
});
