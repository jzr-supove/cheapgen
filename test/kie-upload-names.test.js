// Kie stores an upload under the name it is sent, and the address is built from that name, so
// two different local files that share a base name would get the same address. Every upload
// therefore gets its own generated name: unique, with the right extension for the file's type,
// and nothing of the local name in it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS } from '../src/providers/index.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { createEnvironment, keysFor, PROMPT } from './helpers/harness.js';
import { routesFor } from './helpers/providers.js';
import { pngBytes, jpegBytes, webpLossyBytes } from './helpers/images.js';
import { wavBytes, mp3Bytes } from './helpers/audio.js';
import { mp4Bytes, movBytes } from './helpers/video-files.js';

const UPLOAD_URL = 'https://kieai.redpandaai.co/api/file-stream-upload';
const ADDRESS = (fileName) => `https://tempfile.redpandaai.co/kieai/0000000/images/${fileName}`;
const GENERATED = (ext) => new RegExp(`^[a-z0-9-]{16,}\\.${ext}$`);

/**
 * A fetch that answers Kie uploads the way Kie does: the address is built from the `fileName` it
 * was sent. `uploads` collects every form it received.
 */
function kieFetch(next) {
  const uploads = [];
  const fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (String(init.method ?? 'GET').toUpperCase() === 'POST' && url.split('?')[0] === UPLOAD_URL) {
      const form = init.body;
      assert.ok(form instanceof FormData, 'the upload is multipart form data');
      uploads.push(form);
      const fileName = String(form.get('fileName'));
      return new Response(JSON.stringify({
        success: true, code: 200, msg: 'File uploaded successfully',
        data: { fileName, filePath: `kieai/0000000/images/${fileName}`, downloadUrl: ADDRESS(fileName),
          fileSize: 8, mimeType: 'application/octet-stream', uploadedAt: '2026-11-21T12:00:00.000Z' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (next) return next(input, init);
    throw new Error(`unexpected request ${url}`);
  };
  return { fetch, uploads };
}

const ctxWith = (fetch) => ({ key: 'test-key-ZZZZ9999', fetch, now: () => new Date('2026-11-21T12:00:00Z'), sleep: async () => {} });

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-upnames-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(dir, rel, bytes) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}

const upload = (file, fetch, type) => ADAPTERS.kie.upload(file, ctxWith(fetch), type);

describe('Kie upload names, adapter level', () => {
  test('two different files with the same base name from two folders get different names and addresses', async (t) => {
    const dir = tempDir(t);
    const a = put(dir, 'a/photo.png', pngBytes(640, 480));
    const b = put(dir, 'b/photo.png', pngBytes(800, 600));
    const kie = kieFetch();
    const urlA = await upload(a, kie.fetch, 'image/png');
    const urlB = await upload(b, kie.fetch, 'image/png');
    assert.equal(kie.uploads.length, 2);
    assert.notEqual(kie.uploads[0].get('fileName'), kie.uploads[1].get('fileName'));
    assert.notEqual(urlA, urlB, 'each file has its own address');
  });

  test('uploading the same file twice sends two different names', async (t) => {
    const dir = tempDir(t);
    const a = put(dir, 'photo.png', pngBytes(640, 480));
    const kie = kieFetch();
    const first = await upload(a, kie.fetch, 'image/png');
    const second = await upload(a, kie.fetch, 'image/png');
    assert.notEqual(kie.uploads[0].get('fileName'), kie.uploads[1].get('fileName'));
    assert.notEqual(first, second);
  });

  test('many uploads never repeat a name', async (t) => {
    const dir = tempDir(t);
    const a = put(dir, 'photo.png', pngBytes(64, 64));
    const kie = kieFetch();
    for (let i = 0; i < 50; i += 1) await upload(a, kie.fetch, 'image/png');
    const names = kie.uploads.map((f) => String(f.get('fileName')));
    assert.equal(new Set(names).size, 50);
  });

  const TYPES = [
    { type: 'image/png', ext: 'png', make: () => pngBytes(64, 64) },
    { type: 'image/jpeg', ext: 'jpe?g', make: () => jpegBytes(64, 64) },
    { type: 'image/webp', ext: 'webp', make: () => webpLossyBytes(64, 64) },
    { type: 'audio/wav', ext: 'wav', make: () => wavBytes(1) },
    { type: 'audio/mpeg', ext: 'mp3', make: () => mp3Bytes(1) },
    { type: 'video/mp4', ext: 'mp4', make: () => mp4Bytes() },
    { type: 'video/quicktime', ext: 'mov', make: () => movBytes() },
  ];
  for (const { type, ext, make } of TYPES) {
    for (const local of ['picture.dat', 'picture', 'picture.PNG.txt']) {
      test(`${type} saved as "${local}" gets a generated name ending in the right extension`, async (t) => {
        const dir = tempDir(t);
        const file = put(dir, local, make());
        const kie = kieFetch();
        await upload(file, kie.fetch, type);
        const [form] = kie.uploads;
        assert.match(String(form.get('fileName')), GENERATED(ext));
        assert.match(form.get('file').name, GENERATED(ext), 'the file part carries the same kind of name');
      });
    }
  }

  test('a file whose local extension disagrees with its type still gets the extension of the type', async (t) => {
    const dir = tempDir(t);
    const file = put(dir, 'clip.mp3', wavBytes(1)); // WAV bytes under an .mp3 name
    const kie = kieFetch();
    await upload(file, kie.fetch, 'audio/wav');
    assert.match(String(kie.uploads[0].get('fileName')), GENERATED('wav'));
  });

  test('a MOV under an .mp4 name is uploaded as .mov', async (t) => {
    const dir = tempDir(t);
    const file = put(dir, 'clip.mp4', movBytes());
    const kie = kieFetch();
    await upload(file, kie.fetch, 'video/quicktime');
    assert.match(String(kie.uploads[0].get('fileName')), GENERATED('mov'));
  });

  test('the local base name appears nowhere in the form', async (t) => {
    const dir = tempDir(t);
    const file = put(dir, 'private-folder/holiday-snapshot.png', pngBytes(64, 64));
    const kie = kieFetch();
    await upload(file, kie.fetch, 'image/png');
    const form = kie.uploads[0];
    for (const needle of ['holiday-snapshot', 'holiday', 'snapshot', 'private-folder']) {
      assert.ok(!String(form.get('fileName')).includes(needle), `fileName contains ${needle}`);
      assert.ok(!form.get('file').name.includes(needle), `the file part's name contains ${needle}`);
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') assert.ok(!value.includes(needle), `field ${key} contains ${needle}`);
      }
    }
  });

  test('the folder stays "images" and the file part is a Blob with the bytes and the content type', async (t) => {
    const dir = tempDir(t);
    const bytes = jpegBytes(64, 48);
    const file = put(dir, 'x/shot.jpg', bytes);
    const kie = kieFetch();
    await upload(file, kie.fetch, 'image/jpeg');
    const form = kie.uploads[0];
    assert.equal(form.get('uploadPath'), 'images');
    const part = form.get('file');
    assert.ok(part instanceof Blob);
    assert.equal(part.type, 'image/jpeg');
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes);
  });

  test('the generated name is long and unguessable: 16 or more of a-z, 0-9 and "-" before the extension', async (t) => {
    const dir = tempDir(t);
    const file = put(dir, 'a.png', pngBytes(64, 64));
    const kie = kieFetch();
    await upload(file, kie.fetch, 'image/png');
    assert.match(String(kie.uploads[0].get('fileName')), GENERATED('png'));
  });

  test('the returned address is the one Kie built from the generated name', async (t) => {
    const dir = tempDir(t);
    const file = put(dir, 'a.png', pngBytes(64, 64));
    const kie = kieFetch();
    const url = await upload(file, kie.fetch, 'image/png');
    assert.equal(url, ADDRESS(String(kie.uploads[0].get('fileName'))));
  });
});

describe('Kie upload names, through the CLI', () => {
  function setup(t) {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('kie'), routes: routesFor('kie') });
    const kie = kieFetch(e.fake.fetch);
    e.fake.fetch = kie.fetch;
    return { e, kie };
  }
  const submitBody = (e) => {
    const call = e.calls.find((c) => c.method === 'POST' && c.url === 'https://api.kie.ai/api/v1/jobs/createTask');
    assert.ok(call, 'Kie received no job');
    return call.body.input;
  };
  const addressesSent = (kie) => kie.uploads.map((f) => ADDRESS(String(f.get('fileName'))));

  test('an image edit with two same-named files from two folders sends two different addresses, in order', async (t) => {
    const { e, kie } = setup(t);
    put(e.cwd, 'a/photo.png', pngBytes(1600, 900));
    put(e.cwd, 'b/photo.png', pngBytes(1200, 800));
    const r = await e.run(['run', 'seedream-5-pro', '--prompt', PROMPT, '--json', '--provider', 'kie',
      '--image', 'a/photo.png', '--image', 'b/photo.png']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(kie.uploads.length, 2);
    const urls = submitBody(e).image_urls;
    assert.equal(urls.length, 2);
    assert.notEqual(urls[0], urls[1], 'the two files must not share an address');
    assert.deepEqual(urls, addressesSent(kie), 'the addresses are those of the uploads, in the order given');
  });

  test('reference images with the same base name get different addresses, in order', async (t) => {
    const { e, kie } = setup(t);
    put(e.cwd, 'a/ref.png', pngBytes(1280, 720));
    put(e.cwd, 'b/ref.png', pngBytes(1024, 768));
    const r = await e.run(['run', 'seedance-2.0-mini', '--prompt', PROMPT, '--json', '--yes', '--provider', 'kie',
      '--ref-image', 'a/ref.png', '--ref-image', 'b/ref.png']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(kie.uploads.length, 2);
    const urls = submitBody(e).reference_image_urls;
    assert.equal(urls.length, 2);
    assert.notEqual(urls[0], urls[1]);
    assert.deepEqual(urls, addressesSent(kie));
  });

  test('a first frame and a last frame with the same base name get different addresses', async (t) => {
    const { e, kie } = setup(t);
    put(e.cwd, 'a/frame.png', pngBytes(1280, 720));
    put(e.cwd, 'b/frame.png', pngBytes(1024, 768));
    const r = await e.run(['run', 'seedance-2.0-mini', '--prompt', PROMPT, '--json', '--yes', '--provider', 'kie',
      '--image', 'a/frame.png', '--last-image', 'b/frame.png']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(kie.uploads.length, 2);
    const input = submitBody(e);
    assert.notEqual(input.first_frame_url, input.last_frame_url);
    assert.deepEqual([input.first_frame_url, input.last_frame_url], addressesSent(kie));
  });

  test('every upload through the CLI has a generated name with the right extension and none of the local name', async (t) => {
    const { e, kie } = setup(t);
    put(e.cwd, 'a/photo.png', pngBytes(1600, 900));
    put(e.cwd, 'b/photo.dat', jpegBytes(1200, 800)); // a JPEG under a wrong extension
    const r = await e.run(['run', 'seedream-5-pro', '--prompt', PROMPT, '--json', '--provider', 'kie',
      '--image', 'a/photo.png', '--image', 'b/photo.dat']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const names = kie.uploads.map((f) => String(f.get('fileName')));
    assert.match(names[0], GENERATED('png'));
    assert.match(names[1], GENERATED('jpe?g'));
    for (const f of kie.uploads) {
      assert.ok(!f.get('file').name.includes('photo'));
      assert.equal(f.get('uploadPath'), 'images');
    }
  });
});
