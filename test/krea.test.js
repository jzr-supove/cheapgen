// Krea (https://api.krea.ai): the adapter called directly with a fake fetch (request building,
// uploads to /files, one-attempt submit, status, cancel, balance and live price), then the CLI on
// the real data (run, wait, cancel, spend, fallback). Response shapes come from Krea's docs
// (fixtures marked _synthetic); nothing here touches the network or spends credits. The behaviour
// is specified in docs/features/openrouter-krea/spec.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS } from '../src/providers/index.js';
import { PROVIDER_IDS, ENV_VARS } from '../src/config.js';
import { SubmitRejected, SubmitUnknown } from '../src/providers/errors.js';
import { createEnvironment, keysFor, PROMPT, KEYS } from './helpers/harness.js';
import { fixture, routesFor, submitCalls, KREA_API } from './helpers/providers.js';
import { writeClip } from './helpers/video-providers.js';
import { writeInputs } from './helpers/video-inputs.js';
import {
  REAL_DATA_DIR, request, entryOf, adapterOf, adapterCtx, failureOf, MODELS, FAMILY_2_0,
} from './helpers/new-providers.js';

const KEY = KEYS.KREA_API_KEY;
const JOB = fixture('krea', 'submit-success').job_id;
const CONTENT_URL = fixture('krea', 'upload').content_url;
const IMAGE = 'https://img.cheapgen-test.example/in/first.png';
const LAST = 'https://img.cheapgen-test.example/in/last.png';
const ID = { 'seedance-2.0-mini': 'bytedance/seedance-2-mini', 'seedance-2.0-fast': 'bytedance/seedance-2-fast',
  'seedance-2.0': 'bytedance/seedance-2', 'seedance-2.5-flash': 'bytedance/seedance-2-5-flash', 'seedance-2.5': 'bytedance/seedance-2-5' };
const url = (model) => `${KREA_API}/generate/video/${ID[model]}`;

const adapter = () => adapterOf('krea');
const buildFor = (model, flags, inputs = {}, entry = entryOf(model, 'krea')) =>
  adapter().buildRequest(request(model, flags), { entry, ...inputs });
const submitFor = (model, flags, ctx, inputs = {}) =>
  adapter().submit(request(model, flags), ctx, { entry: entryOf(model, 'krea'), ...inputs });

const OK = (over = {}) => ({ status: 200, json: { ...fixture('krea', 'submit-success'), ...over } });
const submitRoute = (model, ...responses) => ({ method: 'POST', url: url(model), responses });

describe('the adapter is registered', () => {
  test('identity, billing (failed jobs are free) and the upload limit', () => {
    const a = adapter();
    assert.equal(a.id, 'krea');
    assert.equal(a.displayName, 'Krea');
    assert.equal(a.envVar, 'KREA_API_KEY');
    assert.deepEqual(a.billing, { failedJobCharged: false, validationErrorMayCharge: false, failedJobFree: true });
    assert.equal(a.maxUploadBytes, 250_000_000);
    assert.equal(a.localInputs, undefined, 'any local file can be uploaded: only OpenRouter limits the kinds');
    assert.equal(typeof a.cancel, 'function');
  });

  test('it comes last among the providers, with its key variable', () => {
    assert.equal(PROVIDER_IDS.at(-1), 'krea');
    assert.equal(Object.keys(ADAPTERS).at(-1), 'krea');
    assert.equal(ENV_VARS.krea, 'KREA_API_KEY');
  });

  test('it has no balance API and no live price, and asks for neither', async () => {
    const h = adapterCtx();
    assert.equal(await adapter().balance(h.ctx), null);
    assert.equal(await adapter().livePrice(request('seedance-2.0'), h.ctx, { entry: entryOf('seedance-2.0', 'krea') }), null);
    assert.equal(h.calls.length, 0);
  });
});

describe('buildRequest', () => {
  const BASE = { prompt: PROMPT, resolution: '720p', duration: 5, aspect_ratio: '16:9' };

  test('seedance-2.0-mini: the four fields and generate_audio is never sent; no enhance_prompt (the endpoint refuses unknown fields)', () => {
    const built = buildFor('seedance-2.0-mini', {});
    assert.equal(built.method, 'POST');
    assert.equal(built.url, url('seedance-2.0-mini'));
    assert.deepEqual(built.body, BASE);
  });

  for (const model of ['seedance-2.0-fast', 'seedance-2.0']) {
    test(`${model}: no generate_audio (the endpoint is audioAlways), enhance_prompt false`, () => {
      const built = buildFor(model, {});
      assert.equal(built.url, url(model));
      assert.deepEqual(built.body, { ...BASE, enhance_prompt: false });
    });
  }

  for (const model of ['seedance-2.5-flash', 'seedance-2.5']) {
    test(`${model}: generate_audio is sent, and enhance_prompt false`, () => {
      const built = buildFor(model, {});
      assert.equal(built.url, url(model));
      assert.deepEqual(built.body, { ...BASE, generate_audio: true, enhance_prompt: false });
      assert.equal(buildFor(model, { 'no-audio': true }).body.generate_audio, false);
    });
  }

  test('the ids in the URL are the five Krea paths under /generate/video/', () => {
    for (const model of MODELS) assert.equal(buildFor(model, {}).url, url(model), model);
  });

  test('--no-audio on an audioAlways model sends no audio field at all (supports() refuses it before)', () => {
    for (const model of FAMILY_2_0) assert.ok(!('generate_audio' in buildFor(model, { 'no-audio': true }).body), model);
  });

  test('resolution, duration and aspect ratio come as the request has them, duration a number, 4k as 4k', () => {
    const { body } = buildFor('seedance-2.0', { res: '4k', duration: '9', aspect: '9:16' });
    assert.equal(body.resolution, '4k');
    assert.equal(body.duration, 9);
    assert.equal(body.aspect_ratio, '9:16');
  });

  test('--seed is sent as seed, and only then', () => {
    assert.equal(buildFor('seedance-2.5', { seed: '7' }).body.seed, 7);
    assert.ok(!('seed' in buildFor('seedance-2.5', {}).body));
  });

  test('image-to-video: start_image, and the aspect ratio is still sent (Krea has no "follow the image")', () => {
    for (const aspect of ['16:9', '9:16']) {
      const { body, url: where } = buildFor('seedance-2.5', { image: IMAGE, aspect }, { imageUrl: IMAGE });
      assert.equal(where, url('seedance-2.5'));
      assert.deepEqual(body, { ...BASE, aspect_ratio: aspect, generate_audio: true, enhance_prompt: false, start_image: IMAGE }, aspect);
    }
  });

  test('image-to-video with a last frame adds end_image', () => {
    const { body } = buildFor('seedance-2.0-mini', { image: IMAGE, 'last-image': LAST }, { imageUrl: IMAGE, lastImageUrl: LAST });
    assert.deepEqual(body, { ...BASE, start_image: IMAGE, end_image: LAST });
  });

  test('reference-to-video: reference_images, reference_videos and reference_audios in the order given', () => {
    const imgs = ['https://m.test/a.png', 'https://m.test/b.png'];
    const vids = ['https://m.test/a.mp4'];
    const auds = ['https://m.test/a.mp3', 'https://m.test/b.mp3'];
    const { body, url: where } = buildFor('seedance-2.5', { 'ref-image': imgs, 'ref-video': vids, 'ref-audio': auds, 'input-seconds': '4' },
      { refImageUrls: imgs, refVideoUrls: vids, refAudioUrls: auds });
    assert.equal(where, url('seedance-2.5'));
    assert.deepEqual(body, { ...BASE, generate_audio: true, enhance_prompt: false,
      reference_images: imgs, reference_videos: vids, reference_audios: auds });
  });

  test('an empty reference list is left out', () => {
    const imgs = ['https://m.test/a.png'];
    const { body } = buildFor('seedance-2.0-fast', { 'ref-image': imgs }, { refImageUrls: imgs, refVideoUrls: [], refAudioUrls: [] });
    assert.deepEqual(Object.keys(body).filter((k) => k.startsWith('reference_')), ['reference_images']);
  });

  test('inputs are named in the prompt in the plain form: @Image1, @Video1, @Audio1', () => {
    const { body } = buildFor('seedance-2.0', { prompt: '@image1 meets @video1 and @audio1', 'ref-image': ['https://m.test/a.png'],
      'ref-video': ['https://m.test/a.mp4'], 'ref-audio': ['https://m.test/a.mp3'], 'input-seconds': '4' },
    { refImageUrls: ['https://m.test/a.png'], refVideoUrls: ['https://m.test/a.mp4'], refAudioUrls: ['https://m.test/a.mp3'] });
    assert.equal(body.prompt, '@Image1 meets @Video1 and @Audio1');
  });

  test('the entry decides: audioAlways drops generate_audio, and request.fixedFields are merged in last, over anything else', () => {
    const base = entryOf('seedance-2.5', 'krea');
    const silent = buildFor('seedance-2.5', {}, {}, { ...base, audioAlways: true });
    assert.ok(!('generate_audio' in silent.body));
    const sends = buildFor('seedance-2.0', {}, {}, { ...entryOf('seedance-2.0', 'krea'), audioAlways: undefined });
    assert.equal(sends.body.generate_audio, true);
    const fixed = buildFor('seedance-2.5', {}, {}, { ...base, request: { fixedFields: { enhance_prompt: true, duration: 99, extra: 'x' } } });
    assert.equal(fixed.body.enhance_prompt, true);
    assert.equal(fixed.body.duration, 99, 'fixed fields win');
    assert.equal(fixed.body.extra, 'x');
  });
});

describe('upload', () => {
  const file = (t, name, bytes) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-krea-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const p = path.join(dir, name);
    fs.writeFileSync(p, bytes);
    return p;
  };
  /** The context with its fetch wrapped, so the multipart form (which the fake fetch records only as a marker) can be read. */
  function withForms(routes) {
    const h = adapterCtx(routes, { key: KEY });
    const forms = [];
    h.ctx.fetch = async (u, init) => { forms.push(init?.body); return h.fake.fetch(u, init); };
    return { ...h, forms };
  }
  const route = (over = {}) => ({ method: 'POST', url: `${KREA_API}/files`, status: 200, json: fixture('krea', 'upload'), ...over });

  test('posts the file as multipart (fields file and name) to /files with the key, and returns content_url', async (t) => {
    const h = withForms([route()]);
    const result = await adapter().upload(file(t, 'first-frame.png', 'PNG-BYTES-123'), h.ctx);
    assert.equal(result, CONTENT_URL);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].method, 'POST');
    assert.equal(h.calls[0].url, `${KREA_API}/files`);
    assert.equal(h.calls[0].headers.authorization, `Bearer ${KEY}`);
    const form = h.forms[0];
    assert.ok(form instanceof FormData, 'the body is multipart');
    const part = form.get('file');
    assert.equal(part.type, 'image/png');
    assert.equal(Buffer.from(await part.arrayBuffer()).toString(), 'PNG-BYTES-123');
    assert.equal(typeof form.get('name'), 'string');
    assert.ok(form.get('name').length > 0, 'the name field is filled');
  });

  test('a local file of any kind is uploaded, with the content type it was given', async (t) => {
    for (const [name, type] of [['clip.mp4', 'video/mp4'], ['voice.wav', 'audio/wav'], ['voice.mp3', 'audio/mpeg'], ['ref.webp', 'image/webp']]) {
      const h = withForms([route()]);
      assert.equal(await adapter().upload(file(t, name, 'BYTES'), h.ctx, type), CONTENT_URL, name);
      assert.equal(h.forms[0].get('file').type, type, name);
    }
  });

  for (const [label, over] of [
    ['a 403 answer', { status: 403, json: { error: { code: 'forbidden', message: 'API access is not enabled' } } }],
    ['a 500 answer', { status: 500, json: {} }],
    ['an answer without content_url', { status: 200, json: { id: 'f1' } }],
    ['a content_url that is not a URL', { status: 200, json: { content_url: 'nope' } }],
    ['a network error', { error: new TypeError('fetch failed') }],
  ]) {
    test(`${label} is SubmitRejected: no job exists yet`, async (t) => {
      const h = withForms([route(over)]);
      const err = await failureOf(adapter().upload(file(t, 'a.png', 'x'), h.ctx));
      assert.ok(err instanceof SubmitRejected, String(err));
      assert.match(err.message, /upload/i);
    });
  }
});

describe('submit (one attempt, through postJob)', () => {
  test('posts the built request with the key and returns the job_id', async () => {
    const h = adapterCtx([submitRoute('seedance-2.5-flash', OK())], { key: KEY });
    const accepted = await submitFor('seedance-2.5-flash', { res: '480p' }, h.ctx);
    assert.equal(accepted.nativeId, JOB);
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, url('seedance-2.5-flash'));
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(call.body, buildFor('seedance-2.5-flash', { res: '480p' }).body);
  });

  test('a 2xx answer without a job_id is an unknown outcome', async () => {
    const h = adapterCtx([submitRoute('seedance-2.0', { status: 200, json: { status: 'queued' } })]);
    const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
    assert.ok(err instanceof SubmitUnknown, String(err));
  });

  for (const status of [500, 502, 503]) {
    test(`HTTP ${status} is an unknown outcome, sent once and never retried`, async () => {
      const h = adapterCtx([submitRoute('seedance-2.0', { status, json: { error: { code: 'internal', message: `server said ${status}` } }, headers: {} }, OK())]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(err.status, status);
      assert.equal(h.calls.length, 1);
      assert.deepEqual(h.sleeps, []);
    });
  }

  for (const [name, answer] of [['a network error', { error: new TypeError('fetch failed') }], ['a timeout', { timeout: true }]]) {
    test(`${name} is an unknown outcome, sent once`, async () => {
      const h = adapterCtx([submitRoute('seedance-2.0', answer, OK())]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitUnknown, String(err));
      assert.equal(h.calls.length, 1);
    });
  }

  for (const [status, why] of [[400, 'a bad value'], [401, 'a bad key'], [402, 'the API balance is empty'], [403, 'API access not enabled'],
    [404, 'no such model'], [422, 'an unknown field'], [429, 'rate limited']]) {
    test(`HTTP ${status} (${why}) is a clear rejection carrying the status and Krea's message`, async () => {
      const h = adapterCtx([submitRoute('seedance-2.0', { status, json: { error: { code: 'x', message: `krea said ${status}` } } }, OK())]);
      const err = await failureOf(submitFor('seedance-2.0', {}, h.ctx));
      assert.ok(err instanceof SubmitRejected, String(err));
      assert.equal(err.status, status);
      assert.match(err.message, new RegExp(`krea said ${status}`));
      assert.equal(h.calls.length, 1);
    });
  }
});

describe('status', () => {
  const statusOf = (body) => {
    const h = adapterCtx([{ method: 'GET', url: `${KREA_API}/jobs/${JOB}`, status: 200, json: { job_id: JOB, ...body } }], { key: KEY });
    return adapter().status(JOB, h.ctx).then((s) => ({ s, ...h }));
  };

  for (const [state, expected] of [['backlogged', 'queued'], ['queued', 'queued'], ['scheduled', 'queued'], ['processing', 'running'],
    ['sampling', 'running'], ['intermediate-complete', 'running'], ['finalizing', 'running'], ['completed', 'succeeded'], ['failed', 'failed'],
    ['cancelled', 'cancelled'], ['something_new', 'running']]) {
    test(`${state} is ${expected}`, async () => {
      const { s } = await statusOf({ status: state, result: { urls: ['https://cdn.cheapgen-test.example/out/a.mp4'] } });
      assert.equal(s.state, expected);
      if (expected !== 'succeeded') assert.deepEqual(s.outputs, [], 'only a completed job has outputs');
    });
  }

  test('reads GET /jobs/<id> with the key', async () => {
    const { calls } = await statusOf({ status: 'queued' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `${KREA_API}/jobs/${JOB}`);
    assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  test('the outputs of a completed job are result.urls, keeping only the strings, in order', async () => {
    const urls = ['https://cdn.cheapgen-test.example/out/a.mp4', 'https://cdn.cheapgen-test.example/out/b.mp4'];
    assert.deepEqual((await statusOf({ status: 'completed', result: { urls } })).s.outputs, urls);
    assert.deepEqual((await statusOf({ status: 'completed', result: { urls: [urls[0], 5, null, urls[1], { url: 'x' }] } })).s.outputs, urls);
    assert.deepEqual((await statusOf({ status: 'completed' })).s.outputs, []);
  });

  test('a completed job reports no charge: Krea says nothing about it', async () => {
    assert.ok(!('actualUsd' in (await statusOf({ status: 'completed', result: { urls: ['https://x.test/a.mp4'] } })).s));
  });

  describe('failures', () => {
    for (const code of ['internal', 'provider_error', 'timeout', 'model_unavailable']) {
      test(`error code ${code} is the provider's fault`, async () => {
        const { s } = await statusOf({ status: 'failed', error: { code, message: `it broke: ${code}` } });
        assert.equal(s.state, 'failed');
        assert.deepEqual(s.error, { code, message: `it broke: ${code}`, providerFault: true });
        assert.deepEqual(s.outputs, []);
      });
    }

    for (const code of ['invalid_request', 'content_policy', 'insufficient_credits', 'unknown_code']) {
      test(`error code ${code} is not the provider's fault`, async () => {
        const { s } = await statusOf({ status: 'failed', error: { code, message: 'nope' } });
        assert.equal(s.error.code, code);
        assert.equal(s.error.providerFault, false);
      });
    }

    test('without a message the code is the message, and without either it is "the job failed"', async () => {
      assert.deepEqual((await statusOf({ status: 'failed', error: { code: 'content_policy' } })).s.error,
        { code: 'content_policy', message: 'content_policy', providerFault: false });
      assert.deepEqual((await statusOf({ status: 'failed', error: {} })).s.error, { code: null, message: 'the job failed', providerFault: false });
      assert.deepEqual((await statusOf({ status: 'failed' })).s.error, { code: null, message: 'the job failed', providerFault: false });
    });

    test('a message without a code keeps a null code', async () => {
      assert.deepEqual((await statusOf({ status: 'failed', error: { message: 'out of memory' } })).s.error,
        { code: null, message: 'out of memory', providerFault: false });
    });
  });

  for (const status of [401, 404, 500]) {
    test(`a ${status} answer throws with the status on the error`, async () => {
      const h = adapterCtx([{ method: 'GET', url: `${KREA_API}/jobs/${JOB}`, status, json: { error: { code: 'x', message: `no way ${status}` } } }]);
      const err = await failureOf(adapter().status(JOB, h.ctx));
      assert.equal(err.status, status);
      assert.match(err.message, new RegExp(`no way ${status}`));
    });
  }
});

describe('cancel', () => {
  const routes = (read, del = { status: 200, json: {} }) => [
    { method: 'DELETE', url: `${KREA_API}/jobs/${JOB}`, ...del },
    { method: 'GET', url: `${KREA_API}/jobs/${JOB}`, status: 200, json: { job_id: JOB, ...read } },
  ];

  test('a job the read shows cancelled is cancelled: DELETE, then one read of the job; cancelled jobs aren\'t billed', async () => {
    const h = adapterCtx(routes({ status: 'cancelled' }), { key: KEY });
    const c = await adapter().cancel(JOB, h.ctx);
    assert.deepEqual(c, { outcome: 'cancelled', message: 'Krea cancelled the job; cancelled jobs aren\'t billed.' });
    assert.deepEqual(h.calls.map((x) => `${x.method} ${x.url}`), [`DELETE ${KREA_API}/jobs/${JOB}`, `GET ${KREA_API}/jobs/${JOB}`]);
    assert.equal(h.calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  test('a job still going after the DELETE (the cancel hasn\'t landed, or it was finalizing) is only requested', async () => {
    for (const status of ['queued', 'processing', 'finalizing', 'something_new']) {
      const h = adapterCtx(routes({ status }));
      assert.deepEqual(await adapter().cancel(JOB, h.ctx), { outcome: 'requested',
        message: 'Krea is cancelling the job. It isn\'t billed unless it finishes first.' }, status);
    }
  });

  test('a cancel whose follow-up read fails is still requested, not an error', async () => {
    const h = adapterCtx([routes({})[0], { method: 'GET', url: `${KREA_API}/jobs/${JOB}`, status: 500, json: {} }]);
    assert.deepEqual(await adapter().cancel(JOB, h.ctx), { outcome: 'requested',
      message: 'Krea is cancelling the job. It isn\'t billed unless it finishes first.' });
  });

  test('a job that had already failed is too late, and not billed', async () => {
    const h = adapterCtx(routes({ status: 'failed', error: { code: 'internal', message: 'x' } }));
    assert.deepEqual(await adapter().cancel(JOB, h.ctx), { outcome: 'too_late',
      message: 'The job had already failed; failed jobs aren\'t billed.' });
  });

  test('a job that had already completed is too late', async () => {
    const h = adapterCtx(routes({ status: 'completed', result: { urls: ['https://x.test/a.mp4'] } }));
    assert.deepEqual(await adapter().cancel(JOB, h.ctx), { outcome: 'too_late', message: 'The job had already finished.' });
    assert.equal(h.calls.length, 2);
  });

  test('any 2xx answer to the DELETE counts, an empty 202 included', async () => {
    const h = adapterCtx(routes({ status: 'cancelled' }, { status: 202, body: '' }));
    assert.equal((await adapter().cancel(JOB, h.ctx)).outcome, 'cancelled');
  });

  test('a 404 throws "Krea has no job <id> for this key", and reads nothing', async () => {
    const h = adapterCtx(routes({ status: 'queued' }, { status: 404, json: { error: { code: 'not_found' } } }));
    const err = await failureOf(adapter().cancel(JOB, h.ctx));
    assert.equal(err.message, `Krea has no job ${JOB} for this key`);
    assert.equal(h.calls.length, 1);
  });

  for (const status of [401, 403, 409, 500]) {
    test(`any other answer (${status}) throws with the status on the error`, async () => {
      const h = adapterCtx(routes({ status: 'queued' }, { status, json: { error: { code: 'x', message: `cancel said ${status}` } } }));
      const err = await failureOf(adapter().cancel(JOB, h.ctx));
      assert.equal(err.status, status);
      assert.match(err.message, new RegExp(`cancel said ${status}`));
      assert.equal(h.calls.filter((c) => c.method === 'GET').length, 0, 'the job is not read after a failed cancel');
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI on the real data

describe('the CLI with a Krea key', () => {
  const env = (t, providers = ['krea'], opts = {}, routeOpts = {}) => createEnvironment(t, {
    dataDir: REAL_DATA_DIR, env: keysFor(...providers),
    routes: routesFor(Object.fromEntries(providers.map((p) => [p, p === 'krea' ? routeOpts : {}]))), ...opts });
  const FLASH_720 = ['seedance-2.5-flash', '--res', '720p', '--duration', '5'];
  const run = (e, ...flags) => e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes', '--provider', 'krea', ...flags]);

  test('run --wait: submits to the model path, polls /jobs/<id>, saves the file; no charge is reported', async (t) => {
    const e = env(t);
    const r = await run(e, '--wait');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.job, `krea:${JOB}`);
    assert.equal(r.json.provider, 'krea');
    assert.ok(Math.abs(r.json.estimateUsd - 0.756) < 1e-6);
    assert.ok(!('actualUsd' in r.json));
    const [submit] = submitCalls(e.calls, 'krea');
    assert.equal(submit.url, url('seedance-2.5-flash'));
    assert.equal(submit.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(submit.body, { prompt: PROMPT, resolution: '720p', duration: 5, aspect_ratio: '16:9', generate_audio: true, enhance_prompt: false });
    assert.equal(r.json.files.length, 1);
    assert.equal(e.calls.filter((c) => c.method === 'GET' && c.url === `${KREA_API}/jobs/${JOB}`).length, 1);
  });

  test('--no-audio on a Krea 2.0 model is refused: pinned it is exit 3 "unsupported" and nothing is sent', async (t) => {
    const e = env(t);
    const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--yes', '--provider', 'krea', '--no-audio']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(r.error.code, 'unsupported');
    assert.match(r.error.message, /krea always adds audio to seedance-2\.0 \(it can't make a silent video\)/);
    assert.equal(e.calls.length, 0);
  });

  test('cheapgen cancel: cancelled, and too_late for a job that already completed', async (t) => {
    const del = { method: 'DELETE', url: `${KREA_API}/jobs/${JOB}`, status: 200, json: {} };
    const job = (state) => ({ method: 'GET', url: `${KREA_API}/jobs/${JOB}`, status: 200, json: fixture('krea', `status-${state}`) });
    const a = await env(t, ['krea'], { routes: [del, job('cancelled')] }).run(['cancel', `krea:${JOB}`, '--json']);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.deepEqual([a.json.job, a.json.provider, a.json.outcome], [`krea:${JOB}`, 'krea', 'cancelled']);
    assert.match(a.json.message, /aren't billed/);
    const b = await env(t, ['krea'], { routes: [del, job('completed')] }).run(['cancel', `krea:${JOB}`, '--json']);
    assert.equal(b.code, 0, b.stdout + b.stderr);
    assert.equal(b.json.outcome, 'too_late');
    assert.equal(b.json.message, 'The job had already finished.');
  });

  test('cancel of an unknown job is exit 1 with Krea\'s message', async (t) => {
    const e = env(t, ['krea'], { routes: [{ method: 'DELETE', url: `${KREA_API}/jobs/${JOB}`, status: 404, json: {} }] });
    const r = await e.run(['cancel', `krea:${JOB}`, '--json']);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.error.message, new RegExp(`Krea has no job ${JOB} for this key`));
  });

  test('a failed job is not billed: exit 6, and the spend log and `spend` show $0 charged', async (t) => {
    const e = env(t, ['krea'], {}, { states: ['failed'] });
    const r = await run(e, '--wait');
    assert.equal(r.code, 6, r.stdout + r.stderr);
    assert.match(r.error.message, /the model crashed/);
    const spend = await e.run(['spend', '--json']);
    const job = spend.json.jobs.find((j) => j.job === `krea:${JOB}`);
    assert.equal(job.state, 'failed');
    assert.equal(job.actualUsd, 0);
    assert.equal(spend.json.totalUsd, 0);
  });

  test('with retryFailedJobs a failure that is Krea\'s fault is retried on the next provider, since Krea doesn\'t charge for it', async (t) => {
    const e = env(t, ['krea', 'openrouter'], { userConfig: { prefer: ['krea'], retryFailedJobs: true } }, { states: ['failed'] });
    const r = await e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes', '--wait']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'openrouter');
    assert.equal(submitCalls(e.calls, 'krea').length, 1);
    assert.equal(submitCalls(e.calls, 'openrouter').length, 1);
  });

  test('an empty API balance (402) is a clear rejection: the next provider is tried; pinned, it is exit 3', async (t) => {
    const e = env(t, ['krea', 'openrouter'], { userConfig: { prefer: ['krea'] } }, { submit: 'insufficient' });
    const r = await e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'openrouter');
    assert.equal(submitCalls(e.calls, 'krea').length, 1);

    const pinned = env(t, ['krea'], {}, { submit: 'insufficient' });
    const p = await run(pinned);
    assert.equal(p.code, 3, p.stdout + p.stderr);
    assert.equal(p.error.code, 'rejected');
  });

  test('a 5xx is an unknown outcome: exit 5 after one attempt, and no other provider is tried', async (t) => {
    const e = env(t, ['krea', 'openrouter'], { userConfig: { prefer: ['krea'] } }, { submit: 'server-error' });
    const r = await e.run(['run', ...FLASH_720, '--prompt', PROMPT, '--json', '--yes']);
    assert.equal(r.code, 5, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls, 'krea').length, 1);
    assert.equal(submitCalls(e.calls, 'openrouter').length, 0);
  });

  test('local reference files of every kind are uploaded to /files in order (images, videos, audio) and the returned URLs are submitted', async (t) => {
    const urls = [1, 2, 3].map((n) => `https://files.cheapgen-test.example/krea/up-${n}`);
    const upload = { method: 'POST', url: `${KREA_API}/files`, responses: urls.map((u) => ({ status: 200, json: { content_url: u } })) };
    const e = env(t, ['krea'], { routes: [upload, ...routesFor({ krea: {} })] });
    writeInputs(e.cwd);
    writeClip(e.cwd, 'clip.mp4', 5);
    const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--yes', '--provider', 'krea', '--ref-image', 'ref1.png',
      '--ref-video', 'clip.mp4', '--ref-audio', 'plain.wav']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const uploads = e.calls.filter((c) => c.url === `${KREA_API}/files`);
    assert.equal(uploads.length, 3);
    for (const u of uploads) assert.equal(u.headers.authorization, `Bearer ${KEY}`);
    const [submit] = submitCalls(e.calls, 'krea');
    assert.deepEqual([submit.body.reference_images, submit.body.reference_videos, submit.body.reference_audios], [[urls[0]], [urls[1]], [urls[2]]]);
    const lastUpload = Math.max(...e.calls.map((c, i) => (c.url === `${KREA_API}/files` ? i : -1)));
    assert.ok(lastUpload < e.calls.indexOf(submit), 'every upload finished before the job was submitted');
  });

  test('an upload failure is a clear rejection: nothing was submitted to Krea and the next provider takes the job', async (t) => {
    const e = env(t, ['krea', 'openrouter'], { userConfig: { prefer: ['krea'] },
      routes: [{ method: 'POST', url: `${KREA_API}/files`, status: 403, json: { error: { code: 'forbidden', message: 'no access' } } },
        ...routesFor({ krea: {}, openrouter: {} })] });
    writeInputs(e.cwd);
    const r = await e.run(['run', 'seedance-2.5-flash', '--prompt', PROMPT, '--json', '--yes', '--image', 'frame.png', '--aspect', '16:9']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'openrouter');
    assert.equal(e.calls.filter((c) => c.url === `${KREA_API}/files`).length, 1, 'the upload to Krea was tried');
    assert.equal(submitCalls(e.calls, 'krea').length, 0);
  });
});
