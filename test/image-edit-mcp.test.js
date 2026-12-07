// MCP: the quote tool takes `images` (https URLs or absolute paths) for image models, keeps
// `image` for the first frame of a video, and names the right field when the wrong one is used.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { keysFor } from './helpers/harness.js';
import { routesFor, submitCalls } from './helpers/providers.js';
import { startMcp } from './helpers/mcp.js';
import { IN } from './helpers/image-edit.js';
import { writeImage, pngBytes } from './helpers/images.js';

const start = async (t, providers = ['kie']) => {
  const h = await startMcp(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor(...providers),
    routes: routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) });
  await h.useLegacy();
  return h;
};

const quoteTool = async (h) => (await h.request('tools/list')).result.tools.find((x) => x.name === 'quote');
const messageOf = (r) => r.structuredContent?.error?.message ?? r.content.map((c) => c.text ?? '').join('\n');

describe('the quote tool schema', () => {
  test('has images: a list of strings, next to the existing image', async (t) => {
    const h = await start(t);
    const { inputSchema } = await quoteTool(h);
    assert.equal(inputSchema.properties.images.type, 'array');
    assert.equal(inputSchema.properties.images.items.type, 'string');
    assert.equal(typeof inputSchema.properties.images.description, 'string');
    assert.equal(inputSchema.properties.image.type, 'string');
    assert.equal(inputSchema.additionalProperties, false);
  });
});

describe('quote with images', () => {
  test('two URLs on an image model: an image-edit quote with the count, and a quote id', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedream-5.5', images: [IN('a'), IN('b')] });
    assert.equal(q.mode, 'image-edit');
    assert.equal(q.params.inputImages, 2);
    assert.equal(q.params.aspectRatio, 'auto');
    assert.ok(q.quotes.some((x) => x.provider === 'kie' && x.chosen));
  });

  test('an absolute local path works', async (t) => {
    const h = await start(t);
    const file = writeImage(h.e.cwd, 'mine.png', pngBytes(1600, 900));
    const q = await h.quote({ model: 'seedream-5-pro', images: [file], provider: 'kie' });
    assert.equal(q.mode, 'image-edit');
    assert.equal(q.params.inputImages, 1);
  });

  test('a file that does not exist is a tool error, with nothing sent', async (t) => {
    const h = await start(t);
    const missing = `${h.e.cwd}${process.platform === 'win32' ? '\\' : '/'}gone.png`;
    await h.quote({ model: 'seedream-5.5', images: [IN('a')] });
    const before = h.e.calls.length;
    const r = await h.call('quote', { model: 'seedream-5.5', images: [missing] });
    assert.equal(r.isError, true);
    assert.equal(r.structuredContent.error.code, 'usage');
    assert.equal(h.e.calls.length, before);
  });

  test('images must be a list of strings', async (t) => {
    const h = await start(t);
    await h.quote({ model: 'seedream-5.5', images: [IN('a')] });
    for (const bad of [IN('a'), [1, 2], { url: IN('a') }]) {
      const r = await h.call('quote', { model: 'seedream-5.5', images: bad });
      assert.equal(r.isError, true, JSON.stringify(bad));
    }
  });

  test('a provider that cannot take that many inputs is listed as unavailable', async (t) => {
    const h = await start(t, ['wavespeed', 'kie']);
    const q = await h.quote({ model: 'flux-2-pro', aspect: '1:1', images: [IN('a'), IN('b'), IN('c'), IN('d')] });
    assert.deepEqual(q.unavailable.map((u) => u.provider), ['wavespeed']);
    assert.equal(q.quotes.find((x) => x.chosen).provider, 'kie');
  });
});

describe('the wrong field for the kind of model', () => {
  test('images on a video model is an error that names image', async (t) => {
    const h = await start(t);
    const r = await h.call('quote', { model: 'seedance-2.0-mini', images: [IN('a')] });
    assert.equal(r.isError, true);
    assert.match(messageOf(r), /\bimage\b/);
    assert.equal(h.e.calls.length, 0);
  });

  test('image on an image model is an error that names images', async (t) => {
    const h = await start(t);
    const r = await h.call('quote', { model: 'seedream-5.5', image: IN('a') });
    assert.equal(r.isError, true);
    assert.match(messageOf(r), /\bimages\b/);
    assert.equal(h.e.calls.length, 0);
  });

  test('image still works as the first frame of a video', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedance-2.0-mini', resolution: '480p', image: IN('frame') });
    assert.equal(q.mode, 'image-to-video');
  });
});

describe('run replays the quoted images', () => {
  test('the job is submitted with the URLs the quote was made with', async (t) => {
    const h = await start(t);
    const q = await h.quote({ model: 'seedream-5.5', prompt: 'a calm lake at dawn', images: [IN('a'), IN('b')] });
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.notEqual(r.isError, true, JSON.stringify(r));
    const [job] = submitCalls(h.e.calls, 'kie');
    assert.ok(job, 'a job was submitted');
    assert.deepEqual(job.body.input.image_urls, [IN('a'), IN('b')]);
    assert.equal(job.body.model, 'seedream/5-5-image-to-image');
  });
});
