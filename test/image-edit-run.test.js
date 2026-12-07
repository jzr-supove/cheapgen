// Image editing, real runs: local files are uploaded to the provider about to receive the job
// (in order, once each), URLs pass through, the job gets the uploaded addresses in the order
// given, an upload failure falls back to the next provider with its own uploads, and the spend
// log records only how many inputs there were.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createEnvironment, keysFor, PROMPT } from './helpers/harness.js';
import { submitCalls, providerOfCall } from './helpers/providers.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { runRoutes, uploadStarts, isUploadCall, imageFlags, IN } from './helpers/image-edit.js';
import { writeImage, pngBytes, jpegBytes } from './helpers/images.js';

const UP = (n) => `https://files.cheapgen-test.example/up/${n}.png`;
const FIELD = { kie: 'image_urls', replicate: 'image_input', wavespeed: 'images', fal: 'image_urls', higgsfield: 'image_urls' };
const submitted = (e, provider) => {
  const [call] = submitCalls(e.calls.filter((c) => !isUploadCall(c)), provider);
  assert.ok(call, `${provider} received no job`);
  return ['kie', 'replicate'].includes(provider) ? call.body.input : call.body;
};
const indexOfCall = (e, pred) => e.calls.findIndex(pred);

function setup(t, providers, uploads, opts = {}) {
  const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor(...providers),
    routes: runRoutes(providers, uploads, opts.failing ? { failing: opts.failing } : {}) });
  writeImage(e.cwd, 'holiday-photo-xyz.png', pngBytes(1600, 900));
  writeImage(e.cwd, 'second-shot-abc.jpg', jpegBytes(800, 600));
  return e;
}

const MIXED = ['holiday-photo-xyz.png', IN('middle'), 'second-shot-abc.jpg'];
const run = (e, model, ...flags) => e.run(['run', model, '--prompt', PROMPT, '--json', ...flags]);

describe('every provider: upload each local file in order, then submit with the uploaded addresses', () => {
  for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
    test(`${provider}: two files and a URL`, async (t) => {
      const e = setup(t, [provider], { [provider]: [UP(1), UP(2)] });
      const r = await run(e, 'seedream-5-pro', '--provider', provider, ...imageFlags(...MIXED));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.provider, provider);

      assert.equal(uploadStarts(e.calls).length, 2, 'one upload per local file, none for the URL');
      assert.deepEqual(submitted(e, provider)[FIELD[provider]], [UP(1), IN('middle'), UP(2)],
        'uploaded addresses in the order given, the URL untouched');

      const lastUpload = Math.max(...e.calls.map((c, i) => (isUploadCall(c) ? i : -1)));
      const submit = indexOfCall(e, (c) => !isUploadCall(c) && submitCalls([c], provider).length === 1);
      assert.ok(lastUpload >= 0 && lastUpload < submit, 'every upload finished before the job was submitted');
      for (const c of e.calls.filter((x) => !isUploadCall(x))) assert.equal(providerOfCall(c), provider, `${c.url} is another provider`);
    });
  }

  test('only URLs: no upload at all, and the URLs are submitted exactly as given', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1)] });
    const r = await run(e, 'seedream-5.5', '--provider', 'kie', ...imageFlags(IN('a'), IN('b')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
    assert.deepEqual(submitted(e, 'kie').image_urls, [IN('a'), IN('b')]);
  });

  test('the job carries the prompt and the follow-the-input value for the chosen provider', async (t) => {
    const e = setup(t, ['replicate'], { replicate: [UP(1), UP(2)] });
    const r = await run(e, 'seedream-5-pro', '--provider', 'replicate', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const input = submitted(e, 'replicate');
    assert.equal(input.prompt, PROMPT);
    assert.equal(input.aspect_ratio, 'match_input_image');
  });

  test('--wait still finishes an edit and downloads the result', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2)] });
    const r = await run(e, 'seedream-5-pro', '--provider', 'kie', '--wait', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls, 'kie').length, 1);
  });

  test('a dry run uploads nothing even with keys and upload routes in place', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2)] });
    const r = await run(e, 'seedream-5-pro', '--provider', 'kie', '--dry-run', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
  });

  test('a quote uploads nothing either', async (t) => {
    const e = setup(t, ['kie', 'fal'], { kie: [UP(1)], fal: [UP(1)] });
    const r = await e.run(['quote', 'seedream-5-pro', '--json', ...imageFlags(...MIXED)]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
  });
});

describe('an upload failure falls back to the next provider, which uploads for itself', () => {
  test('Kie cannot take the first file: Replicate gets both files and the job', async (t) => {
    const e = setup(t, ['kie', 'replicate'], { kie: [UP(1)], replicate: [UP(8), UP(9)] }, { failing: ['kie'] });
    const r = await run(e, 'seedream-5-pro', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'replicate');
    assert.equal(submitCalls(e.calls, 'kie').length, 0, 'Kie never got a job');
    const replicateUploads = uploadStarts(e.calls).filter((c) => providerOfCall(c) === 'replicate');
    assert.equal(replicateUploads.length, 2, 'the fallback uploads both files itself');
    assert.deepEqual(submitted(e, 'replicate').image_input, [UP(8), IN('middle'), UP(9)]);
  });

  test('Kie takes the first file and refuses the second: nothing uploaded to Kie is passed on', async (t) => {
    const e = setup(t, ['kie', 'replicate'], { replicate: [UP(8), UP(9)] });
    const kieUploads = { method: 'POST', url: 'https://kieai.redpandaai.co/api/file-stream-upload',
      responses: [{ status: 200, json: { success: true, code: 200, msg: 'ok', data: { downloadUrl: UP(1) } } },
        { status: 403, json: { error: 'forbidden' } }] };
    e.setRoutes([...runRoutes(['kie', 'replicate'], { replicate: [UP(8), UP(9)] }), kieUploads]);
    const r = await run(e, 'seedream-5-pro', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'replicate');
    const body = JSON.stringify(submitted(e, 'replicate'));
    assert.ok(!body.includes(UP(1)), 'an address from the first provider is never sent to the second');
    assert.deepEqual(submitted(e, 'replicate').image_input, [UP(8), IN('middle'), UP(9)]);
  });

  test('a pinned provider whose upload fails is an error and no other provider is tried', async (t) => {
    const e = setup(t, ['kie', 'replicate'], { kie: [UP(1)], replicate: [UP(8)] }, { failing: ['kie'] });
    const r = await run(e, 'seedream-5-pro', '--provider', 'kie', ...imageFlags(...MIXED));
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(r.error.code, 'rejected');
    assert.equal(submitCalls(e.calls).length, 0);
    assert.equal(uploadStarts(e.calls).filter((c) => providerOfCall(c) === 'replicate').length, 0);
  });
});

describe('the spend log records how many inputs, never which', () => {
  test('inputImages is logged and no file name, path or address of an input appears anywhere in the log', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2)] });
    const r = await run(e, 'seedream-5-pro', '--provider', 'kie', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const lines = e.spendLines();
    assert.ok(lines.length >= 1);
    assert.equal(lines[0].params.inputImages, 3);
    assert.equal(lines[0].mode, 'image-edit');

    const log = e.spendText();
    for (const secret of ['holiday-photo-xyz', 'second-shot-abc', path.basename(e.cwd), 'img.cheapgen-test.example',
      '/middle', 'files.cheapgen-test.example', PROMPT]) {
      assert.ok(!log.includes(secret), `the spend log mentions ${secret}`);
    }
  });

  test('the same for URL-only inputs on every provider that logs extra details', async (t) => {
    for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
      const e = setup(t, [provider], {});
      const r = await run(e, 'seedream-5-pro', '--provider', provider, '--aspect', '1:1', ...imageFlags(IN('secret-a'), IN('secret-b')));
      assert.equal(r.code, 0, `${provider}: ${r.stdout}${r.stderr}`);
      assert.equal(e.spendLines()[0].params.inputImages, 2, provider);
      assert.ok(!e.spendText().includes('secret-a'), provider);
      assert.ok(!e.spendText().includes('img.cheapgen-test.example'), provider);
    }
  });

  test('a dry run writes no spend line', async (t) => {
    const e = setup(t, ['kie'], {});
    const r = await run(e, 'seedream-5-pro', '--provider', 'kie', '--dry-run', ...imageFlags(...MIXED));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.spendLines().length, 0);
  });
});
