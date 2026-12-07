// MCP: the quote tool takes lastImage, refImages and refAudio for video models, reports the mode
// and the counts as the command line does, refuses them on image models with a message that
// says why, and run replays what was quoted.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { keysFor } from './helpers/harness.js';
import { routesFor, submitCalls } from './helpers/providers.js';
import { startMcp } from './helpers/mcp.js';
import { runRoutes, isUploadCall, uploadStarts } from './helpers/image-edit.js';
import { IMG, AUD, UP, writeInputs } from './helpers/video-inputs.js';

const start = async (t, providers = ['kie'], routes) => {
  const h = await startMcp(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor(...providers),
    routes: routes ?? routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) });
  await h.useLegacy();
  writeInputs(h.e.cwd);
  return h;
};

const quoteTool = async (h) => (await h.request('tools/list')).result.tools.find((x) => x.name === 'quote');
const messageOf = (r) => r.structuredContent?.error?.message ?? r.content.map((c) => c.text ?? '').join('\n');
const at = (h, name) => path.join(h.e.cwd, name);

describe('the quote tool schema', () => {
  test('lists lastImage as a string and refImages and refAudio as lists of strings, each described', async (t) => {
    const h = await start(t);
    const { inputSchema } = await quoteTool(h);
    assert.equal(inputSchema.properties.lastImage.type, 'string');
    for (const field of ['refImages', 'refAudio']) {
      assert.equal(inputSchema.properties[field].type, 'array', field);
      assert.equal(inputSchema.properties[field].items.type, 'string', field);
    }
    for (const field of ['lastImage', 'refImages', 'refAudio']) {
      const text = inputSchema.properties[field].description;
      assert.equal(typeof text, 'string', field);
      assert.ok(text.length > 20, `${field} has a real description`);
      assert.match(text, /video/i, `${field} says it is for video models`);
    }
    assert.equal(inputSchema.additionalProperties, false);
  });
});

describe('quote with a last frame and with references', () => {
  test('image and lastImage: image-to-video with lastImage true, priced as before', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedance-2.0-mini', resolution: '480p', duration: 4, image: IMG('first'), lastImage: IMG('last') });
    assert.equal(q.mode, 'image-to-video');
    assert.equal(q.params.lastImage, true);
    const kie = q.quotes.find((x) => x.provider === 'kie');
    assert.ok(Math.abs(kie.usd - 0.076) < 1e-9, `Kie quoted ${kie.usd}`);
    assert.equal(kie.chosen, true);
  });

  test('refImages and refAudio: reference-to-video with the counts', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedance-2.0-mini', resolution: '480p', duration: 4,
      refImages: [IMG('a'), IMG('b')], refAudio: [AUD('a')] });
    assert.equal(q.mode, 'reference-to-video');
    assert.equal(q.params.refImages, 2);
    assert.equal(q.params.refAudio, 1);
    assert.ok(!('lastImage' in q.params));
    assert.ok(q.quotes.some((x) => x.provider === 'kie' && x.chosen));
  });

  test('references can be audio alone where the model allows it', async (t) => {
    const h = await start(t, ['wavespeed']);
    const q = await h.quote({ model: 'seedance-2.5', refAudio: [AUD('a')] });
    assert.equal(q.mode, 'reference-to-video');
    assert.equal(q.params.refAudio, 1);
    assert.ok(!q.params.refImages, 'no reference images');
  });

  test('absolute local paths work, and nothing is uploaded to quote them', async (t) => {
    const h = await start(t, ['kie', 'fal']);
    const q = await h.quote({ model: 'seedance-2.0', refImages: [at(h, 'ref1.png'), IMG('b')], refAudio: [at(h, 'plain.wav')] });
    assert.equal(q.params.refImages, 2);
    assert.equal(q.params.refAudio, 1);
    const f = await h.quote({ model: 'seedance-2.0', image: at(h, 'frame.png'), lastImage: at(h, 'last.jpg') });
    assert.equal(f.params.lastImage, true);
    assert.equal(h.e.calls.filter(isUploadCall).length, 0);
  });

  test('a local MP3 leaves Higgsfield out, with a reason that names WAV', async (t) => {
    const h = await start(t, ['kie', 'higgsfield']);
    const q = await h.quote({ model: 'seedance-2.0', refImages: [IMG('a')], refAudio: [at(h, 'plain.mp3')] });
    const hf = q.unavailable.find((u) => u.provider === 'higgsfield');
    assert.ok(hf, 'Higgsfield is listed as unavailable');
    assert.match(hf.reason, /WAV/);
    assert.ok(!q.quotes.some((x) => x.provider === 'higgsfield'));
  });

  test('a file that does not exist is a tool error, with nothing sent', async (t) => {
    const h = await start(t);
    await h.quote({ model: 'seedance-2.0', refImages: [IMG('a')] });
    const before = h.e.calls.length;
    for (const args of [{ refImages: [at(h, 'gone.png')] }, { refAudio: [IMG('a'), at(h, 'gone.wav')], refImages: [IMG('a')] },
      { image: IMG('a'), lastImage: at(h, 'gone.png') }]) {
      const r = await h.call('quote', { model: 'seedance-2.0', ...args });
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.equal(r.structuredContent.error.code, 'usage');
    }
    assert.equal(h.e.calls.length, before);
  });

  test('the new fields must have the right types', async (t) => {
    const h = await start(t);
    await h.quote({ model: 'seedance-2.0', refImages: [IMG('a')] });
    for (const bad of [{ refImages: IMG('a') }, { refAudio: [1, 2] }, { lastImage: [IMG('a')], image: IMG('b') }, { refImages: { url: IMG('a') } }]) {
      const r = await h.call('quote', { model: 'seedance-2.0', ...bad });
      assert.equal(r.isError, true, JSON.stringify(bad));
    }
  });
});

describe('the wrong fields for an image model', () => {
  for (const [field, value] of [['lastImage', IMG('a')], ['refImages', [IMG('a')]], ['refAudio', [AUD('a')]]]) {
    test(`${field} on an image model is an error that names it and says it is for video models`, async (t) => {
      const h = await start(t);
      const control = await h.quote({ model: 'seedream-5.5', aspect: '1:1' });
      assert.equal(control.mode, 'text-to-image');
      const before = h.e.calls.length;
      const r = await h.call('quote', { model: 'seedream-5.5', [field]: value });
      assert.equal(r.isError, true);
      assert.equal(r.structuredContent.error.code, 'usage');
      assert.match(messageOf(r), new RegExp(`\\b${field}\\b`));
      assert.match(messageOf(r), /video models?/i);
      assert.equal(h.e.calls.length, before, 'nothing was sent');
    });
  }
});

describe('run replays what was quoted', () => {
  test('reference URLs are submitted in the fields Kie documents, in the order quoted', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn, @image2 then @image1',
      refImages: [IMG('a'), IMG('b')], refAudio: [AUD('a')] });
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.notEqual(r.isError, true, JSON.stringify(r));
    const [job] = submitCalls(h.e.calls, 'kie');
    assert.ok(job, 'a job was submitted');
    assert.deepEqual(job.body.input.reference_image_urls, [IMG('a'), IMG('b')]);
    assert.deepEqual(job.body.input.reference_audio_urls, [AUD('a')]);
    assert.equal(job.body.input.prompt, 'a calm lake at dawn, @Image2 then @Image1');
  });

  test('a first and last frame is submitted with both addresses', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn', image: IMG('first'), lastImage: IMG('last') });
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.notEqual(r.isError, true, JSON.stringify(r));
    const [job] = submitCalls(h.e.calls, 'kie');
    assert.equal(job.body.input.first_frame_url, IMG('first'));
    assert.equal(job.body.input.last_frame_url, IMG('last'));
  });

  test('local files are uploaded when the quote is run, once each', async (t) => {
    const routes = runRoutes(['kie'], { kie: [UP(1), UP(2, 'wav')] });
    const h = await start(t, ['kie'], routes);
    const q = await h.quote({ model: 'seedance-2.0-mini', prompt: 'a calm lake at dawn', refImages: [at(h, 'ref1.png')], refAudio: [at(h, 'plain.wav')] });
    assert.equal(uploadStarts(h.e.calls).length, 0, 'the quote uploaded nothing');
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.notEqual(r.isError, true, JSON.stringify(r));
    assert.equal(uploadStarts(h.e.calls).length, 2);
    const [job] = submitCalls(h.e.calls.filter((c) => !isUploadCall(c)), 'kie');
    assert.deepEqual(job.body.input.reference_image_urls, [UP(1)]);
    assert.deepEqual(job.body.input.reference_audio_urls, [UP(2, 'wav')]);
  });
});
