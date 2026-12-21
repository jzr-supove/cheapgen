// OpenRouter (https://openrouter.ai/api/v1): the adapter called directly with a fake fetch (request
// building, inline image uploads, submit with idempotent retries, status, balance, the live price
// from the public video-models feed), then the CLI on the real data (run, wait, status, cancel,
// fallback). Response shapes come from OpenRouter's docs (fixtures marked _synthetic); nothing
// here touches the network or spends credits. The behaviour is specified in
// docs/features/openrouter-krea/spec.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS } from '../src/providers/index.js';
import { PROVIDER_IDS, ENV_VARS } from '../src/config.js';
import { SubmitRejected, SubmitUnknown } from '../src/providers/errors.js';
import { bundledPrice } from '../src/pricing/index.js';
import { createEnvironment, keysFor, approx, PROMPT, KEYS } from './helpers/harness.js';
import { fixture, routesFor, submitCalls, OPENROUTER_FEED_URL } from './helpers/providers.js';
import { writeInputs } from './helpers/video-inputs.js';
import {
  REAL_DATA_DIR, catalog, request, entryOf, adapterOf, adapterCtx, failureOf, MODELS, UUID_V4, NOW, tokens,
} from './helpers/new-providers.js';

const API = 'https://openrouter.ai/api/v1';
const VIDEOS = `${API}/videos`;
const JOB = fixture('openrouter', 'submit-success').id;
const POLLING = `${API}/videos/${JOB}`;
const KEY = KEYS.OPENROUTER_API_KEY;
const IMAGE = 'https://img.cheapgen-test.example/in/first.png';
const LAST = 'https://img.cheapgen-test.example/in/last.png';

const adapter = () => adapterOf('openrouter');
const buildFor = (model, flags, inputs = {}) =>
  adapter().buildRequest(request(model, flags), { entry: entryOf(model, 'openrouter'), ...inputs });
const submitFor = (model, flags, ctx, inputs = {}) =>
  adapter().submit(request(model, flags), ctx, { entry: entryOf(model, 'openrouter'), ...inputs });
const keys = (calls) => calls.map((c) => c.headers['idempotency-key']);

const OK = (over = {}) => ({ status: 200, json: { ...fixture('openrouter', 'submit-success'), ...over } });
const FAIL = (status, json = { error: { code: status, message: 'boom' } }, headers = {}) => ({ status, json, headers });
const NETWORK = { error: new TypeError('fetch failed') };
const TIMEOUT = { timeout: true };
const submitRoute = (...responses) => ({ method: 'POST', url: VIDEOS, responses });

describe('the adapter is registered', () => {
  test('identity, billing and the local file kinds it can take', () => {
    const a = adapter();
    assert.equal(a.id, 'openrouter');
    assert.equal(a.displayName, 'OpenRouter');
    assert.equal(a.envVar, 'OPENROUTER_API_KEY');
    assert.deepEqual(a.billing, { failedJobCharged: false, validationErrorMayCharge: false });
    assert.ok(!('failedJobFree' in a.billing), 'a job its provider blocked in moderation can still be charged');
    assert.deepEqual(a.localInputs, ['image']);
  });

  test('it has no cancel: OpenRouter documents no cancel endpoint', () => {
    assert.equal(adapter().cancel, undefined);
  });

  test('provider list and key variable: after Higgsfield, before Krea', () => {
    assert.deepEqual(PROVIDER_IDS.slice(4), ['higgsfield', 'openrouter', 'krea']);
    assert.deepEqual(Object.keys(ADAPTERS).slice(4), ['higgsfield', 'openrouter', 'krea']);
    assert.equal(ENV_VARS.openrouter, 'OPENROUTER_API_KEY');
  });
});

describe('buildRequest', () => {
  const IDS = { 'seedance-2.0-mini': 'bytedance/seedance-2.0-mini', 'seedance-2.0-fast': 'bytedance/seedance-2.0-fast',
    'seedance-2.0': 'bytedance/seedance-2.0', 'seedance-2.5-flash': 'bytedance/seedance-2.5-flash', 'seedance-2.5': 'bytedance/seedance-2.5' };

  for (const model of MODELS) {
    test(`${model}: text-to-video posts exactly the six fields to /videos`, () => {
      const built = buildFor(model, { res: '480p', duration: '6', aspect: '9:16' });
      assert.equal(built.method, 'POST');
      assert.equal(built.url, VIDEOS);
      assert.deepEqual(built.body, { model: IDS[model], prompt: PROMPT, resolution: '480p', duration: 6, aspect_ratio: '9:16',
        generate_audio: true });
    });
  }

  test('4k is sent as 4K, and the other resolutions as they are', () => {
    assert.equal(buildFor('seedance-2.0', { res: '4k' }).body.resolution, '4K');
    assert.equal(buildFor('seedance-2.5-flash', { res: '480p' }).body.resolution, '480p');
    assert.equal(buildFor('seedance-2.0', { res: '1080p' }).body.resolution, '1080p');
    assert.equal(buildFor('seedance-2.0', { res: '720p' }).body.resolution, '720p');
  });

  test('--no-audio is generate_audio false, and --seed is sent as seed (and only then)', () => {
    assert.equal(buildFor('seedance-2.0', { 'no-audio': true }).body.generate_audio, false);
    assert.equal(buildFor('seedance-2.0', { seed: '7' }).body.seed, 7);
    assert.ok(!('seed' in buildFor('seedance-2.0', {}).body));
  });

  test('an automatic length is duration -1 (the 2.5 family only)', () => {
    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) {
      assert.equal(buildFor(model, { duration: 'auto', 'allow-auto-duration': true }).body.duration, -1, model);
    }
  });

  test('image-to-video: the first frame goes in frame_images and the aspect ratio is left out, whatever --aspect says', () => {
    for (const aspect of ['16:9', '9:16']) {
      const { body } = buildFor('seedance-2.0', { image: IMAGE, aspect }, { imageUrl: IMAGE });
      assert.deepEqual(body, { model: 'bytedance/seedance-2.0', prompt: PROMPT, resolution: '720p', duration: 5, generate_audio: true,
        frame_images: [{ type: 'image_url', image_url: { url: IMAGE }, frame_type: 'first_frame' }] }, aspect);
      assert.ok(!('aspect_ratio' in body));
    }
  });

  test('image-to-video with a last frame: first_frame, then last_frame', () => {
    const { body, url } = buildFor('seedance-2.5', { image: IMAGE, 'last-image': LAST }, { imageUrl: IMAGE, lastImageUrl: LAST });
    assert.equal(url, VIDEOS);
    assert.deepEqual(body.frame_images, [
      { type: 'image_url', image_url: { url: IMAGE }, frame_type: 'first_frame' },
      { type: 'image_url', image_url: { url: LAST }, frame_type: 'last_frame' },
    ]);
    assert.ok(!('aspect_ratio' in body));
  });

  test('reference-to-video: input_references lists the images, then the videos, then the audio, each in the order given', () => {
    const imgs = ['https://m.test/a.png', 'https://m.test/b.png'];
    const vids = ['https://m.test/a.mp4', 'https://m.test/b.mp4'];
    const auds = ['https://m.test/a.mp3', 'https://m.test/b.mp3'];
    const flags = { 'ref-audio': auds, 'ref-video': vids, 'ref-image': imgs, 'input-seconds': '6' };
    const { body, url } = buildFor('seedance-2.0', flags, { refImageUrls: imgs, refVideoUrls: vids, refAudioUrls: auds });
    assert.equal(url, VIDEOS);
    assert.deepEqual(body.input_references, [
      { type: 'image_url', image_url: { url: imgs[0] } }, { type: 'image_url', image_url: { url: imgs[1] } },
      { type: 'video_url', video_url: { url: vids[0] } }, { type: 'video_url', video_url: { url: vids[1] } },
      { type: 'audio_url', audio_url: { url: auds[0] } }, { type: 'audio_url', audio_url: { url: auds[1] } },
    ]);
    assert.equal(body.aspect_ratio, '16:9', 'only image-to-video leaves the ratio out');
    assert.ok(!('frame_images' in body));
  });

  test('reference-to-video names the inputs in the prompt in the plain form: @Image1, @Video1, @Audio1', () => {
    const built = buildFor('seedance-2.0', { prompt: '@image1 walks past @video1 to @audio1', 'ref-image': ['https://m.test/a.png'],
      'ref-video': ['https://m.test/a.mp4'], 'ref-audio': ['https://m.test/a.mp3'], 'input-seconds': '4' },
    { refImageUrls: ['https://m.test/a.png'], refVideoUrls: ['https://m.test/a.mp4'], refAudioUrls: ['https://m.test/a.mp3'] });
    assert.equal(built.body.prompt, '@Image1 walks past @Video1 to @Audio1');
  });

  test('no provider routing field is ever sent', () => {
    for (const body of [buildFor('seedance-2.0', {}).body, buildFor('seedance-2.0', { image: IMAGE }, { imageUrl: IMAGE }).body]) {
      assert.ok(!('provider' in body));
    }
  });
});

describe('upload', () => {
  const file = (t, name, bytes) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-or-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const p = path.join(dir, name);
    fs.writeFileSync(p, bytes);
    return p;
  };

  test('a local image comes back as a data: URL carrying its bytes, and no request is made', async (t) => {
    const bytes = Buffer.from('PNG-BYTES-123');
    const h = adapterCtx();
    const url = await adapter().upload(file(t, 'first-frame.png', bytes), h.ctx);
    assert.equal(url, `data:image/png;base64,${bytes.toString('base64')}`);
    assert.equal(h.calls.length, 0);
  });

  test('the MIME type is the one given, else the one the extension says', async (t) => {
    const bytes = Buffer.from('JPEG-BYTES-456');
    const h = adapterCtx();
    assert.equal(await adapter().upload(file(t, 'photo.jpg', bytes), h.ctx), `data:image/jpeg;base64,${bytes.toString('base64')}`);
    assert.equal(await adapter().upload(file(t, 'photo.png', bytes), h.ctx, 'image/webp'), `data:image/webp;base64,${bytes.toString('base64')}`);
    assert.equal(h.calls.length, 0);
  });
});

describe('submit', () => {
  test('posts the built request with the key and a fresh UUID idempotency key, and returns the job id and polling URL', async () => {
    const h = adapterCtx([submitRoute(OK())], { key: KEY });
    const accepted = await submitFor('seedance-2.5-flash', { res: '720p' }, h.ctx);
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, VIDEOS);
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.match(call.headers['idempotency-key'], UUID_V4);
    assert.deepEqual(call.body, buildFor('seedance-2.5-flash', { res: '720p' }).body);
    assert.equal(accepted.nativeId, JOB);
    assert.equal(accepted.meta.pollingUrl, POLLING);
    assert.deepEqual(h.sleeps, []);
  });

  test('two separate submits use different idempotency keys', async () => {
    const h = adapterCtx([submitRoute(OK())]);
    await submitFor('seedance-2.0', {}, h.ctx);
    await submitFor('seedance-2.0', {}, h.ctx);
    const [a, b] = keys(h.calls);
    assert.match(a, UUID_V4);
    assert.match(b, UUID_V4);
    assert.notEqual(a, b);
  });

  for (const url of [`${API}/videos/${JOB}`, `https://eu.openrouter.ai/api/v1/videos/${JOB}`, `https://us.openrouter.ai/api/v1/videos/${JOB}`]) {
    test(`a polling URL on ${new URL(url).hostname} is kept`, async () => {
      const h = adapterCtx([submitRoute(OK({ polling_url: url }))]);
      assert.equal((await submitFor('seedance-2.0', {}, h.ctx)).meta.pollingUrl, url);
    });
  }

  for (const [why, url] of [
    ['plain http', `http://openrouter.ai/api/v1/videos/${JOB}`],
    ['another host', `https://evil.example/api/v1/videos/${JOB}`],
    ['a look-alike host', `https://openrouter.ai.evil.example/api/v1/videos/${JOB}`],
    ['a port', `https://openrouter.ai:8443/api/v1/videos/${JOB}`],
    ['credentials', `https://user:pass@openrouter.ai/api/v1/videos/${JOB}`],
    ['not a URL', 'not a url'],
    ['a number', 42],
  ]) {
    test(`a polling URL with ${why} is dropped`, async () => {
      const h = adapterCtx([submitRoute(OK({ polling_url: url }))]);
      const accepted = await submitFor('seedance-2.0', {}, h.ctx);
      assert.equal(accepted.nativeId, JOB);
      assert.ok(!accepted.meta?.pollingUrl, `kept ${accepted.meta?.pollingUrl}`);
    });
  }

  test('a 2xx answer without an id is an unknown outcome', async () => {
    const h = adapterCtx([submitRoute({ status: 200, json: { status: 'pending' } })]);
    const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
    assert.ok(err instanceof SubmitUnknown, String(err));
    assert.equal(h.calls.length, 1, 'nothing is retried after an accepted answer');
  });

  describe('an ambiguous attempt is retried with the same idempotency key', () => {
    for (const [name, first] of [['a 500', FAIL(500)], ['a 502', FAIL(502)], ['a 503', FAIL(503)], ['a 409 (the key is still being processed)', FAIL(409)],
      ['a network error', NETWORK], ['a timeout', TIMEOUT]]) {
      test(`${name} then success: two attempts, one key, the same body, a 1 s wait`, async () => {
        const h = adapterCtx([submitRoute(first, OK())]);
        const accepted = await submitFor('seedance-2.0', {}, h.ctx);
        assert.equal(accepted.nativeId, JOB);
        assert.equal(h.calls.length, 2);
        assert.equal(new Set(keys(h.calls)).size, 1, 'both attempts carry the same key');
        assert.match(keys(h.calls)[0], UUID_V4);
        assert.deepEqual(h.calls[1].body, h.calls[0].body);
        assert.deepEqual(h.sleeps, [1_000]);
      });
    }

    test('two failures then success: waits of 1 s and 2 s, one key', async () => {
      const h = adapterCtx([submitRoute(FAIL(503), NETWORK, OK())]);
      assert.equal((await submitFor('seedance-2.0', {}, h.ctx)).nativeId, JOB);
      assert.equal(h.calls.length, 3);
      assert.equal(new Set(keys(h.calls)).size, 1);
      assert.deepEqual(h.sleeps, [1_000, 2_000]);
    });

    test('a Retry-After header replaces the wait, capped at 30 s', async () => {
      const short = adapterCtx([submitRoute(FAIL(503, undefined, { 'retry-after': '7' }), OK())]);
      await submitFor('seedance-2.0', {}, short.ctx);
      assert.deepEqual(short.sleeps, [7_000]);
      const long = adapterCtx([submitRoute(FAIL(503, undefined, { 'retry-after': '120' }), OK())]);
      await submitFor('seedance-2.0', {}, long.ctx);
      assert.deepEqual(long.sleeps, [30_000]);
    });

    test('three failures: at most 2 retries, then SubmitUnknown whose message and details carry the key', async () => {
      const h = adapterCtx([submitRoute(FAIL(503), FAIL(500), FAIL(502))]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(h.calls.length, 3, 'one attempt and two retries');
      const key = keys(h.calls)[0];
      assert.match(key, UUID_V4);
      assert.ok(err.message.includes(key), err.message);
      assert.equal(err.details?.idempotencyKey, key);
      assert.equal(err.status, 502, 'the last status is kept');
      assert.deepEqual(h.sleeps, [1_000, 2_000], 'no wait after the last attempt');
    });

    test('network errors that never end are an unknown outcome with the key too', async () => {
      const h = adapterCtx([submitRoute(NETWORK, TIMEOUT, NETWORK)]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(h.calls.length, 3);
      assert.ok(err.message.includes(keys(h.calls)[0]));
      assert.equal(err.details?.idempotencyKey, keys(h.calls)[0]);
    });

    test('no retry starts after 240 s, counting the wait: a 503 at 236 s with Retry-After 30 is the last attempt', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([submitRoute(() => { h.clock.ms += 236_000; return FAIL(503, undefined, { 'retry-after': '30' }); }, OK())]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(h.calls.length, 1);
      assert.deepEqual(h.sleeps, []);
    });

    test('a wait that ends by 240 s still runs: a 503 at 200 s with Retry-After 30 is retried', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([submitRoute(() => { h.clock.ms += 200_000; return FAIL(503, undefined, { 'retry-after': '30' }); }, OK())]);
      const job = await submitFor('seedance-2.0', {}, h.ctx);
      assert.ok(job.nativeId);
      assert.equal(h.calls.length, 2);
      assert.deepEqual(h.sleeps, [30_000]);
    });

    test('no retry starts after 240 s: a first attempt that took 250 s is the last', async () => {
      const h = adapterCtx();
      h.fake.setRoutes([submitRoute(() => { h.clock.ms += 250_000; return FAIL(500); }, OK())]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(h.calls.length, 1);
      assert.deepEqual(h.sleeps, []);
      assert.equal(err.details?.idempotencyKey, keys(h.calls)[0]);
    });
  });

  describe('a 4xx answer on the first attempt is a clear rejection', () => {
    for (const [status, why] of [[400, 'a bad value'], [401, 'a bad key'], [402, 'too few credits'], [403, 'moderation or a key limit'],
      [404, 'no endpoint available'], [422, 'invalid'], [429, 'rate limited']]) {
      test(`HTTP ${status} (${why}): SubmitRejected with the status, one attempt, no wait`, async () => {
        const h = adapterCtx([submitRoute(FAIL(status, { error: { code: status, message: `provider said ${status}` } }), OK())]);
        const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
        assert.ok(err instanceof SubmitRejected, String(err));
        assert.equal(err.status, status);
        assert.match(err.message, new RegExp(`provider said ${status}`));
        assert.equal(h.calls.length, 1);
        assert.deepEqual(h.sleeps, []);
      });
    }
  });

  describe('a 4xx answer after an earlier attempt is unknown: the earlier attempt may have created the job', () => {
    for (const [name, first] of [['a 500', FAIL(500)], ['a timeout', TIMEOUT], ['a 409', FAIL(409)]]) {
      for (const status of [400, 402]) {
        test(`${name}, then HTTP ${status}: SubmitUnknown with the key`, async () => {
          const h = adapterCtx([submitRoute(first, FAIL(status))]);
          const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
          assert.ok(err instanceof SubmitUnknown, String(err));
          assert.ok(!(err instanceof SubmitRejected));
          assert.equal(h.calls.length, 2);
          assert.equal(err.details?.idempotencyKey, keys(h.calls)[0]);
        });
      }
    }
  });
});

describe('status', () => {
  const statusOf = (body, meta = { pollingUrl: POLLING }, id = JOB) => {
    const h = adapterCtx([{ method: 'GET', url: POLLING, status: 200, json: { id, ...body } }], { key: KEY });
    return adapter().status(id, h.ctx, meta).then((s) => ({ s, ...h }));
  };

  for (const [state, expected] of [['pending', 'queued'], ['in_progress', 'running'], ['completed', 'succeeded'], ['failed', 'failed'],
    ['expired', 'failed'], ['cancelled', 'cancelled'], ['something_new', 'running']]) {
    test(`${state} is ${expected}`, async () => {
      const { s } = await statusOf({ status: state, urls: ['https://cdn.cheapgen-test.example/out/a.mp4'] });
      assert.equal(s.state, expected);
      assert.ok(Array.isArray(s.outputs));
      if (expected !== 'succeeded') assert.deepEqual(s.outputs, [], 'only a completed job has outputs');
    });
  }

  test('it reads the polling URL with the key', async () => {
    const { calls } = await statusOf({ status: 'pending' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, POLLING);
    assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  test('a polling URL on the EU host is read there', async () => {
    const url = `https://eu.openrouter.ai/api/v1/videos/${JOB}`;
    const h = adapterCtx([{ method: 'GET', url, status: 200, json: { status: 'in_progress' } }]);
    assert.equal((await adapter().status(JOB, h.ctx, { pollingUrl: url })).state, 'running');
    assert.equal(h.calls[0].url, url);
  });

  for (const [why, meta] of [['no meta at all', undefined], ['an empty meta', {}], ['a null polling URL', { pollingUrl: null }],
    ['a polling URL on another host', { pollingUrl: `https://evil.example/api/v1/videos/${JOB}` }],
    ['a plain http polling URL', { pollingUrl: `http://openrouter.ai/api/v1/videos/${JOB}` }],
    ['a polling URL with a port', { pollingUrl: `https://openrouter.ai:444/api/v1/videos/${JOB}` }]]) {
    test(`with ${why} it reads GET /videos/<id>, and the key goes nowhere else`, async () => {
      const h = adapterCtx([{ method: 'GET', url: POLLING, status: 200, json: { status: 'pending' } }], { key: KEY });
      assert.equal((await adapter().status(JOB, h.ctx, meta)).state, 'queued');
      assert.deepEqual(h.calls.map((c) => c.url), [POLLING]);
      assert.equal(h.calls[0].headers.authorization, `Bearer ${KEY}`);
    });
  }

  describe('outputs of a completed job', () => {
    const SIGNED = ['https://cdn.cheapgen-test.example/out/a.mp4', 'https://cdn.cheapgen-test.example/out/b.mp4'];
    const UNSIGNED = [`${API}/videos/${JOB}/content?index=0`];

    test('the signed urls, when both lists are there', async () => {
      assert.deepEqual((await statusOf({ status: 'completed', urls: SIGNED, unsigned_urls: UNSIGNED })).s.outputs, SIGNED);
    });

    for (const [why, urls] of [['urls is empty', []], ['urls is missing', undefined], ['urls is not a list', 'https://x.test/a.mp4'],
      ['urls is null', null]]) {
      test(`unsigned_urls, when ${why}`, async () => {
        const { s } = await statusOf({ status: 'completed', ...(urls === undefined ? {} : { urls }), unsigned_urls: UNSIGNED });
        assert.deepEqual(s.outputs, UNSIGNED);
        assert.equal(s.state, 'succeeded');
      });
    }

    test('nothing, when neither list has links', async () => {
      assert.deepEqual((await statusOf({ status: 'completed' })).s.outputs, []);
    });
  });

  describe('the charge', () => {
    for (const [cost, expected] of [[0.756, 0.756], [0, 0], [12, 12]]) {
      test(`usage.cost ${cost} on a completed job is actualUsd ${expected}`, async () => {
        const { s } = await statusOf({ status: 'completed', urls: ['https://x.test/a.mp4'], usage: { cost } });
        assert.equal(s.actualUsd, expected);
      });
    }

    for (const [label, usage] of [['missing', undefined], ['null', { cost: null }], ['negative', { cost: -0.1 }], ['text', { cost: '0.756' }],
      ['not finite', { cost: Number.POSITIVE_INFINITY }], ['an object', { cost: {} }], ['an empty usage', {}]]) {
      test(`usage.cost that is ${label} gives no actualUsd`, async () => {
        const { s } = await statusOf({ status: 'completed', urls: ['https://x.test/a.mp4'], ...(usage === undefined ? {} : { usage }) });
        assert.equal(s.state, 'succeeded');
        assert.ok(!('actualUsd' in s));
      });
    }

    for (const state of ['pending', 'in_progress', 'failed', 'expired', 'cancelled']) {
      test(`a ${state} job reports no actualUsd even when usage.cost is there`, async () => {
        const { s } = await statusOf({ status: state, usage: { cost: 0.5 } });
        assert.ok(!('actualUsd' in s));
      });
    }
  });

  describe('failures', () => {
    test('a failed job carries the error text, no code, and is not the provider\'s fault', async () => {
      const { s } = await statusOf({ status: 'failed', error: 'the provider rejected the prompt' });
      assert.equal(s.state, 'failed');
      assert.deepEqual(s.outputs, []);
      assert.deepEqual(s.error, { code: null, message: 'the provider rejected the prompt', providerFault: false });
    });

    test('a failed job without text still has a message', async () => {
      const { s } = await statusOf({ status: 'failed' });
      assert.equal(s.error.code, null);
      assert.equal(s.error.providerFault, false);
      assert.equal(typeof s.error.message, 'string');
      assert.ok(s.error.message.length > 0);
    });

    test('an expired job says it ran past OpenRouter\'s time limit', async () => {
      const { s } = await statusOf({ status: 'expired' });
      assert.equal(s.state, 'failed');
      assert.deepEqual(s.error, { code: null, message: 'the job ran past OpenRouter\'s time limit', providerFault: false });
    });

    test('an expired job with its own error text keeps that text', async () => {
      const { s } = await statusOf({ status: 'expired', error: 'queue timeout' });
      assert.equal(s.error.message, 'queue timeout');
    });
  });

  for (const status of [401, 404, 500]) {
    test(`a ${status} answer throws with the status on the error`, async () => {
      const h = adapterCtx([{ method: 'GET', url: POLLING, status, json: { error: { code: status, message: `no way ${status}` } } }]);
      const err = await failureOf(adapter().status(JOB, h.ctx, { pollingUrl: POLLING }));
      assert.equal(err.status, status);
      assert.match(err.message, new RegExp(`no way ${status}`));
    });
  }
});

describe('balance', () => {
  const credits = (over) => adapterCtx([{ method: 'GET', url: `${API}/credits`, ...over }], { key: KEY });

  test('is total_credits minus total_usage, read from /credits with the key', async () => {
    const h = credits({ status: 200, json: fixture('openrouter', 'credits') });
    approx(await adapter().balance(h.ctx), 25.5 - 3.25);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].url, `${API}/credits`);
    assert.equal(h.calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  test('is 0 when everything is used', async () => {
    assert.equal(await adapter().balance(credits({ status: 200, json: { data: { total_credits: 5, total_usage: 5 } } }).ctx), 0);
  });

  for (const [label, over] of [
    ['a 403 (a key that can\'t read account credits)', { status: 403, json: { error: { code: 403, message: 'forbidden' } } }],
    ['a 500', { status: 500, json: {} }],
    ['no data', { status: 200, json: {} }],
    ['credits that are not numbers', { status: 200, json: { data: { total_credits: '25.5', total_usage: 3 } } }],
    ['usage that is missing', { status: 200, json: { data: { total_credits: 25.5 } } }],
  ]) {
    test(`${label} gives null`, async () => {
      assert.equal(await adapter().balance(credits(over).ctx), null);
    });
  }
});

describe('livePrice: the public video-models feed', () => {
  // The shape of the feed is not given in the spec: it is assumed from OpenRouter's docs as
  // { data: [{ id, pricing_skus: { <sku>: "<dollars per token>" } }] }.
  const feed = (skus, id = 'bytedance/seedance-2.5-flash') => ({ status: 200, json: { data: [
    { id: 'bytedance/seedance-2.0-mini', pricing_skus: { video_tokens: '0.000001' } },
    { id, pricing_skus: skus }] } });

  /** The live price of `model` with `flags`, given the feed answer; the bundled row comes from data/prices.json. */
  async function live(over, model = 'seedance-2.5-flash', flags = {}, h = adapterCtx([{ method: 'GET', url: OPENROUTER_FEED_URL, ...over }], { key: KEY })) {
    const r = request(model, flags);
    const bundled = bundledPrice(catalog, 'openrouter', r, NOW);
    assert.ok(bundled.entry, `data/prices.json has no OpenRouter row for ${model} ${r.resolution}: ${bundled.reason}`);
    const price = await adapter().livePrice(r, h.ctx, { entry: entryOf(model, 'openrouter'), bundled, frameSizes: catalog.frameSizes });
    return { price, r, ...h };
  }
  const frame = (model, res, aspect = '16:9') => catalog.frameSizes[catalog.models[model].frameSeries][res][aspect];
  const FLASH = 'bytedance/seedance-2.5-flash';

  test('reads the feed without the API key, and prices the request at the feed\'s per-token rate x 1000', async () => {
    const { price, calls } = await live(feed({ video_tokens: '0.000005' }));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, OPENROUTER_FEED_URL);
    assert.ok(!('authorization' in calls[0].headers), 'the feed is public: no key is sent');
    assert.ok(!JSON.stringify(calls[0]).includes(KEY));
    assert.equal(price.unit, 'token');
    approx(price.usd, (tokens(frame('seedance-2.5-flash', '720p'), 5) / 1000) * 0.005); // 0.54
    approx(price.usd, 0.54);
  });

  test('a request priced at the feed rate the bundled table has comes out at the bundled price: $0.756 for 5 s of 720p', async () => {
    const { price } = await live(feed({ video_tokens: '0.000007' }));
    approx(price.usd, 0.756);
  });

  test('the SKU value is read as dollars per token: 0.0000035 is $0.378', async () => {
    approx((await live(feed({ video_tokens: '0.0000035' }))).price.usd, 0.378);
  });

  test('the model is found by its OpenRouter id, not by position', async () => {
    const { price } = await live(feed({ video_tokens: '0.000005' }, FLASH));
    approx(price.usd, 0.54);
    const other = await live({ status: 200, json: { data: [{ id: 'bytedance/seedance-2.0', pricing_skus: { video_tokens: '0.000001' } },
      { id: FLASH, pricing_skus: { video_tokens: '0.000005' } }] } });
    approx(other.price.usd, 0.54);
  });

  test('1080p uses video_tokens_1080p when the feed has it, and video_tokens when it does not', async () => {
    const skus = { video_tokens: '0.000007', video_tokens_1080p: '0.0000077', video_tokens_4k: '0.000004' };
    const withSku = await live(feed(skus, 'bytedance/seedance-2.0'), 'seedance-2.0', { res: '1080p' });
    approx(withSku.price.usd, (tokens(frame('seedance-2.0', '1080p'), 5) / 1000) * 0.0077);
    const without = await live(feed({ video_tokens: '0.000007' }, 'bytedance/seedance-2.0'), 'seedance-2.0', { res: '1080p' });
    approx(without.price.usd, (tokens(frame('seedance-2.0', '1080p'), 5) / 1000) * 0.007);
  });

  test('4k uses video_tokens_4k when the feed has it, and video_tokens when it does not', async () => {
    const skus = { video_tokens: '0.000007', video_tokens_1080p: '0.0000077', video_tokens_4k: '0.000004' };
    const withSku = await live(feed(skus, 'bytedance/seedance-2.0'), 'seedance-2.0', { res: '4k' });
    approx(withSku.price.usd, (tokens(frame('seedance-2.0', '4k'), 5) / 1000) * 0.004);
    const without = await live(feed({ video_tokens: '0.000007' }, 'bytedance/seedance-2.0'), 'seedance-2.0', { res: '4k' });
    approx(without.price.usd, (tokens(frame('seedance-2.0', '4k'), 5) / 1000) * 0.007);
  });

  test('a lower resolution ignores the 1080p and 4k SKUs', async () => {
    const skus = { video_tokens: '0.000007', video_tokens_1080p: '0.0000077', video_tokens_4k: '0.000004' };
    const { price } = await live(feed(skus, 'bytedance/seedance-2.0'), 'seedance-2.0', { res: '720p' });
    approx(price.usd, (tokens(frame('seedance-2.0', '720p'), 5) / 1000) * 0.007);
  });

  describe('with an input video the SKU also ends in _with_video_input', () => {
    // A 6 s reference video and a 5 s clip: 6 s of input (above 2/3 of 5 s) plus 5 s of output is 11 billed seconds.
    const VIDEO = { 'ref-video': ['https://media.cheapgen-test.example/in/clip.mp4'], 'input-seconds': '6' };
    const SKUS = { video_tokens: '0.000007', video_tokens_with_video_input: '0.0000043', video_tokens_1080p_with_video_input: '0.0000047',
      video_tokens_4k_with_video_input: '0.0000024' };

    test('720p: video_tokens_with_video_input, over the billed input plus output seconds', async () => {
      const { price } = await live(feed(SKUS, 'bytedance/seedance-2.0'), 'seedance-2.0', VIDEO);
      approx(price.usd, (tokens(frame('seedance-2.0', '720p'), 11) / 1000) * 0.0043);
      assert.equal(price.unit, 'token');
    });

    test('4k: video_tokens_4k_with_video_input comes before video_tokens_with_video_input', async () => {
      const { price } = await live(feed(SKUS, 'bytedance/seedance-2.0'), 'seedance-2.0', { ...VIDEO, res: '4k' });
      approx(price.usd, (tokens(frame('seedance-2.0', '4k'), 11) / 1000) * 0.0024);
    });

    test('4k falls back to video_tokens_with_video_input when the 4k one is missing', async () => {
      const { video_tokens_4k_with_video_input: _gone, ...rest } = SKUS;
      const { price } = await live(feed(rest, 'bytedance/seedance-2.0'), 'seedance-2.0', { ...VIDEO, res: '4k' });
      approx(price.usd, (tokens(frame('seedance-2.0', '4k'), 11) / 1000) * 0.0043);
    });

    test('1080p: video_tokens_1080p_with_video_input', async () => {
      const { price } = await live(feed(SKUS, 'bytedance/seedance-2.0'), 'seedance-2.0', { ...VIDEO, res: '1080p' });
      approx(price.usd, (tokens(frame('seedance-2.0', '1080p'), 11) / 1000) * 0.0047);
    });

    test('a feed with only the plain SKU gives no price for a request with an input video', async () => {
      const { price } = await live(feed({ video_tokens: '0.000007' }, 'bytedance/seedance-2.0'), 'seedance-2.0', VIDEO);
      assert.equal(price, null);
    });

    test('a request without an input video never uses the _with_video_input SKU', async () => {
      const { price } = await live(feed({ video_tokens_with_video_input: '0.0000043' }, 'bytedance/seedance-2.0'), 'seedance-2.0');
      assert.equal(price, null);
    });
  });

  describe('the price is null when', () => {
    for (const [why, over] of [
      ['the feed answers 503', { status: 503, json: { error: 'down' } }],
      ['the feed answers 404', { status: 404, json: {} }],
      ['the feed can\'t be fetched', { error: new TypeError('fetch failed') }],
      ['the feed is not JSON', { status: 200, body: '<html>', headers: { 'content-type': 'text/html' } }],
      ['the feed has no models', { status: 200, json: { data: [] } }],
      ['the model is not in the feed', { status: 200, json: { data: [{ id: 'bytedance/seedance-2.0', pricing_skus: { video_tokens: '0.000007' } }] } }],
      ['the model has no pricing', { status: 200, json: { data: [{ id: FLASH }] } }],
      ['the SKU is missing', feed({ video_tokens_1080p: '0.000007' })],
      ['the value is zero', feed({ video_tokens: '0' })],
      ['the value is negative', feed({ video_tokens: '-0.000007' })],
      ['the value is not a number', feed({ video_tokens: 'free' })],
      ['the value is empty', feed({ video_tokens: '' })],
    ]) {
      test(why, async () => {
        assert.equal((await live(over)).price, null);
      });
    }

    test('the bundled entry is not a per-token price', async () => {
      const h = adapterCtx([{ method: 'GET', url: OPENROUTER_FEED_URL, ...feed({ video_tokens: '0.000007' }) }]);
      const r = request('seedance-2.5-flash');
      const bundled = { usd: 0.5, source: 'bundled', entry: { pricing: { type: 'perSecond', usd: 0.1 } } };
      const price = await adapter().livePrice(r, h.ctx, { entry: entryOf('seedance-2.5-flash', 'openrouter'), bundled, frameSizes: catalog.frameSizes });
      assert.equal(price, null);
    });
  });

  test('the feed is fetched at most once per process: the answer is shared through ctx.memo', async () => {
    const h = adapterCtx([{ method: 'GET', url: OPENROUTER_FEED_URL, ...feed({ video_tokens: '0.000005', video_tokens_4k: '0.000003' }, FLASH) }]);
    await live(undefined, 'seedance-2.5-flash', {}, h);
    assert.equal(h.calls.length, 1);
    assert.ok(h.ctx.memo.has('openrouter:video-models'), 'stored under openrouter:video-models');
    await live(undefined, 'seedance-2.5-flash', { res: '480p' }, h);
    await live(undefined, 'seedance-2.5-flash', { duration: '8' }, h);
    assert.equal(h.calls.length, 1, 'later prices come from the memo');
  });

  test('a feed that could not be read is not fetched again either', async () => {
    const h = adapterCtx([{ method: 'GET', url: OPENROUTER_FEED_URL, status: 503, json: {} }]);
    assert.equal((await live(undefined, 'seedance-2.5-flash', {}, h)).price, null);
    const attempts = h.calls.length;
    assert.ok(attempts >= 1);
    assert.equal((await live(undefined, 'seedance-2.5-flash', {}, h)).price, null);
    assert.equal(h.calls.length, attempts);
  });
});

// ---------------------------------------------------------------------------------------------
// The CLI on the real data

describe('the CLI with an OpenRouter key', () => {
  const env = (t, providers = ['openrouter'], opts = {}, routeOpts = {}) => createEnvironment(t, {
    dataDir: REAL_DATA_DIR, env: keysFor(...providers),
    routes: routesFor(Object.fromEntries(providers.map((p) => [p, p === 'openrouter' ? routeOpts : {}]))), ...opts });
  const FLASH_720 = ['seedance-2.5-flash', '--res', '720p', '--duration', '5'];
  const run = (e, ...flags) => e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes', '--provider', 'openrouter', ...flags]);

  test('run --wait: submits with an idempotency key, polls the polling URL, saves the file, and logs the charge', async (t) => {
    const e = env(t);
    const r = await run(e, '--wait');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'openrouter');
    assert.equal(r.json.job, `openrouter:${JOB}`);
    approx(r.json.estimateUsd, 0.756);
    approx(r.json.actualUsd, 0.756);
    const [submit] = submitCalls(e.calls, 'openrouter');
    assert.match(submit.headers['idempotency-key'], UUID_V4);
    assert.equal(submit.headers.authorization, `Bearer ${KEY}`);
    assert.equal(submit.body.model, 'bytedance/seedance-2.5-flash');
    const spend = e.spendLines();
    assert.equal(spend.find((l) => l.event === 'submitted').meta.pollingUrl, POLLING);
    assert.equal(spend.find((l) => l.event === 'finished').state, 'succeeded');
    assert.ok(e.calls.some((c) => c.method === 'GET' && c.url === POLLING));
    assert.equal(r.json.files.length, 1);
  });

  test('status uses the polling URL stored in the spend log', async (t) => {
    const eu = `https://eu.openrouter.ai/api/v1/videos/${JOB}`;
    const e = env(t, ['openrouter'], { routes: [{ method: 'GET', url: eu, status: 200, json: fixture('openrouter', 'status-in-progress') }] });
    e.writeSpendLines([{ at: '2026-12-21T10:00:00Z', event: 'submitted', job: `openrouter:${JOB}`, model: 'seedance-2.5-flash',
      params: {}, estimateUsd: 0.756, priceSource: 'bundled', meta: { pollingUrl: eu } }]);
    const r = await e.run(['status', `openrouter:${JOB}`, '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.state, 'running');
    assert.deepEqual(e.calls.map((c) => c.url), [eu]);
  });

  test('a failed job is exit 6 and says why; an expired one says it ran past the time limit', async (t) => {
    const failed = await run(env(t, ['openrouter'], {}, { states: ['failed'] }), '--wait');
    assert.equal(failed.code, 6, failed.stdout + failed.stderr);
    assert.match(failed.error.message, /the provider rejected the prompt/);
    const expired = await run(env(t, ['openrouter'], {}, { states: ['expired'] }), '--wait');
    assert.equal(expired.code, 6);
    assert.match(expired.error.message, /ran past OpenRouter's time limit/);
  });

  test('cheapgen cancel on an OpenRouter job says OpenRouter has no way to cancel a job, and sends nothing', async (t) => {
    const e = env(t);
    const r = await e.run(['cancel', `openrouter:${JOB}`, '--json']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /OpenRouter has no way to cancel a job/);
    assert.equal(e.calls.length, 0);
  });

  test('three 5xx answers end with exit 5, one key on every attempt, a submit_unknown line with it, and no fallback', async (t) => {
    const e = env(t, ['openrouter', 'krea'], { userConfig: { prefer: ['openrouter'] } }, { submit: { status: 503, json: { error: { code: 503, message: 'unavailable' } } } });
    const r = await e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes']);
    assert.equal(r.code, 5, r.stdout + r.stderr);
    const posts = submitCalls(e.calls, 'openrouter');
    assert.equal(posts.length, 3);
    const key = posts[0].headers['idempotency-key'];
    for (const p of posts) assert.equal(p.headers['idempotency-key'], key);
    assert.ok(r.error.message.includes(key), 'the message names the idempotency key');
    assert.equal(submitCalls(e.calls, 'krea').length, 0, 'an unknown outcome never falls back');
    const line = e.spendLines().find((l) => l.event === 'submit_unknown');
    assert.equal(line.provider, 'openrouter');
    assert.equal(line.idempotencyKey, key);
  });

  test('a 400 (for example an http:// image URL) is a clear rejection: the next provider is tried', async (t) => {
    const e = env(t, ['openrouter', 'krea'], { userConfig: { prefer: ['openrouter'] } }, { submit: 'validation' });
    const r = await e.run(['run', 'seedance-2.5-flash', '--prompt', PROMPT, '--json', '--yes', '--image', 'http://img.cheapgen-test.example/in/first.png', '--aspect', '16:9']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'krea');
    assert.equal(submitCalls(e.calls, 'openrouter').length, 1, 'rejected once, never retried');
    assert.equal(submitCalls(e.calls, 'krea').length, 1);
  });

  test('a local image goes up inline as a data: URL in frame_images, with no upload request', async (t) => {
    const e = env(t);
    writeInputs(e.cwd);
    const r = await run(e, '--image', 'frame.png');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [submit] = submitCalls(e.calls, 'openrouter');
    const url = submit.body.frame_images[0].image_url.url;
    assert.match(url, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    assert.equal(url.split(',')[1], fs.readFileSync(path.join(e.cwd, 'frame.png')).toString('base64'));
    assert.ok(!('aspect_ratio' in submit.body));
    assert.deepEqual(e.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`), [`POST ${VIDEOS}`],
      'the only non-read request is the job itself');
  });

  test('quote with a key: the feed\'s rate is used and reported as live; with the feed down the bundled price stays', async (t) => {
    const e = env(t, ['openrouter'], {}, { live: { status: 200, json: { data: [{ id: 'bytedance/seedance-2.5-flash', pricing_skus: { video_tokens: '0.000005' } }] } } });
    const live = await e.run(['quote', ...FLASH_720, '--json']);
    const q = live.json.quotes.find((x) => x.provider === 'openrouter');
    assert.equal(q.source, 'live');
    approx(q.usd, 0.54);
    assert.equal(e.calls.filter((c) => c.url === OPENROUTER_FEED_URL).length, 1);
    assert.ok(!('authorization' in e.calls.find((c) => c.url === OPENROUTER_FEED_URL).headers));

    const down = await env(t).run(['quote', ...FLASH_720, '--json']);
    const d = down.json.quotes.find((x) => x.provider === 'openrouter');
    assert.equal(d.source, 'bundled');
    approx(d.usd, 0.756);
  });

  test('the balance comes from /credits: a request it can\'t cover is dropped before anything is sent', async (t) => {
    const credits = { method: 'GET', url: `${API}/credits`, status: 200, json: { data: { total_credits: 1, total_usage: 0.9 } } };
    const e = env(t, ['openrouter'], { routes: [...routesFor({ openrouter: { balance: 'none' } }), credits] });
    const r = await run(e);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls, 'openrouter').length, 0);
    const providers = await e.run(['providers', '--json']);
    approx(providers.json.providers.find((x) => x.id === 'openrouter').balance, 0.1);
  });
});
