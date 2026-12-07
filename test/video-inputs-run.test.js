// Last frame, reference images and reference audio, real runs: local files are uploaded to the
// provider about to receive the job (in order, once each, with the content type read from the
// file), URLs pass through, the job gets the uploaded addresses in the order given, an upload
// failure falls back to the next provider with its own uploads, and the spend log records only
// how many inputs there were.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createEnvironment, keysFor, PROMPT } from './helpers/harness.js';
import { submitCalls, providerOfCall } from './helpers/providers.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { runRoutes, uploadStarts, isUploadCall } from './helpers/image-edit.js';
import {
  PAIRS, carriers, FRAME_FIELDS, REF_FIELDS, nameForm, IMG, AUD, UP, refImageFlags, refAudioFlags, writeInputs, captureUploads,
} from './helpers/video-inputs.js';

const ALL = ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'];
// Uploads that carry the local file name. Higgsfield's has no name, and Kie gets a generated one.
const NAMED = ['replicate', 'wavespeed', 'fal'];
const MODEL = 'seedance-2.0';

function setup(t, providers, uploads, opts = {}) {
  const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor(...providers),
    routes: runRoutes(providers, uploads, opts.failing ? { failing: opts.failing } : {}) });
  writeInputs(e.cwd);
  return e;
}

const run = (e, model, ...flags) => e.run(['run', model, '--prompt', PROMPT, '--json', '--yes', ...flags]);

const submitted = (e, provider) => {
  const [call] = submitCalls(e.calls.filter((c) => !isUploadCall(c)), provider);
  assert.ok(call, `${provider} received no job`);
  return ['kie', 'replicate'].includes(provider) ? call.body.input : call.body;
};

/** Every upload finished before the job was submitted, and nothing went to another provider. */
function assertUploadsThenSubmit(e, provider) {
  const lastUpload = Math.max(...e.calls.map((c, i) => (isUploadCall(c) ? i : -1)));
  const submit = e.calls.findIndex((c) => !isUploadCall(c) && submitCalls([c], provider).length === 1);
  assert.ok(lastUpload >= 0 && lastUpload < submit, 'every upload finished before the job was submitted');
  for (const c of e.calls.filter((x) => !isUploadCall(x))) assert.equal(providerOfCall(c), provider, `${c.url} is another provider`);
}

// Higgsfield's upload takes WAV only, so its audio files are all WAV; the rest also get an MP3.
const refSet = (provider) => ({
  images: ['ref1.png', IMG('middle'), 'ref2.jpg'],
  audio: provider === 'higgsfield' ? ['clip.mp3', AUD('given'), 'plain.wav'] : ['clip.mp3', AUD('given'), 'voice-note.wav'],
  uploadedNames: provider === 'higgsfield' ? ['ref1.png', 'ref2.jpg', 'clip.mp3', 'plain.wav'] : ['ref1.png', 'ref2.jpg', 'clip.mp3', 'voice-note.wav'],
  uploadedTypes: ['image/png', 'image/jpeg', 'audio/wav', provider === 'higgsfield' ? 'audio/wav' : 'audio/mpeg'],
});

describe('reference-to-video: upload each local file once, in order, then submit with the uploaded addresses', () => {
  for (const provider of ALL) {
    test(`${provider}: images in order, then audio, with content types read from the bytes`, async (t) => {
      const ups = [UP(1), UP(2), UP(3, 'wav'), UP(4, 'mp3')];
      const e = setup(t, [provider], { [provider]: ups });
      const seen = captureUploads(e);
      const set = refSet(provider);
      const r = await run(e, MODEL, '--provider', provider, ...refImageFlags(...set.images), ...refAudioFlags(...set.audio));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.provider, provider);

      assert.equal(uploadStarts(e.calls).length, 4, 'one upload per local file, none for the two URLs');
      assert.deepEqual(seen.map((u) => u.type), set.uploadedTypes, 'content types: images first, then audio, from the bytes not the names');
      if (NAMED.includes(provider)) assert.deepEqual(seen.map((u) => u.name), set.uploadedNames, 'the files went up in the order given');
      if (provider === 'replicate') assert.deepEqual(seen.map((u) => u.blobType), set.uploadedTypes, 'the file part carries the type too');

      const { images, audio } = REF_FIELDS[provider];
      const input = submitted(e, provider);
      assert.deepEqual(input[images], [ups[0], IMG('middle'), ups[1]], 'uploaded addresses in the order given, the URL untouched');
      assert.deepEqual(input[audio], [ups[2], AUD('given'), ups[3]]);
      assertUploadsThenSubmit(e, provider);
    });
  }

  test('only URLs: no upload at all, and the URLs are submitted exactly as given', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1)] });
    const r = await run(e, MODEL, '--provider', 'kie', ...refImageFlags(IMG('a'), IMG('b')), ...refAudioFlags(AUD('a')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
    assert.deepEqual(submitted(e, 'kie').reference_image_urls, [IMG('a'), IMG('b')]);
    assert.deepEqual(submitted(e, 'kie').reference_audio_urls, [AUD('a')]);
  });

  test('a WAV and an MP3 keep their own types even when the names say otherwise', async (t) => {
    const e = setup(t, ['fal'], { fal: [UP(1), UP(2)] });
    const seen = captureUploads(e);
    const r = await run(e, MODEL, '--provider', 'fal', ...refImageFlags(IMG('a')), ...refAudioFlags('voice-note.wav', 'clip.mp3'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(seen.map((u) => [u.name, u.type]), [['voice-note.wav', 'audio/mpeg'], ['clip.mp3', 'audio/wav']]);
  });

  test('the job carries the prompt with the names rewritten to the chosen provider\'s form', async (t) => {
    for (const provider of carriers(MODEL)) {
      const e = setup(t, [provider], {});
      const r = await e.run(['run', MODEL, '--prompt', 'a dog from @image1 hears @Audio 1', '--json', '--yes', '--provider', provider,
        ...refImageFlags(IMG('a')), ...refAudioFlags(AUD('a'))]);
      assert.equal(r.code, 0, `${provider}: ${r.stdout}${r.stderr}`);
      assert.equal(submitted(e, provider).prompt, `a dog from ${nameForm(provider, 'image', 1)} hears ${nameForm(provider, 'audio', 1)}`, provider);
    }
  });

  test('--wait still finishes a reference run and downloads the result', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2)] });
    const r = await run(e, 'seedance-2.0-mini', '--provider', 'kie', '--wait', ...refImageFlags('ref1.png'), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls, 'kie').length, 1);
    assert.equal(uploadStarts(e.calls).length, 2);
  });
});

describe('first and last frame: both local files are uploaded, first then last', () => {
  for (const provider of ALL) {
    test(`${provider}: two local frames`, async (t) => {
      const ups = [UP(1), UP(2)];
      const e = setup(t, [provider], { [provider]: ups });
      const seen = captureUploads(e);
      const r = await run(e, MODEL, '--provider', provider, '--image', 'frame.png', '--last-image', 'last.jpg');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(uploadStarts(e.calls).length, 2);
      assert.deepEqual(seen.map((u) => u.type), ['image/png', 'image/jpeg']);
      if (NAMED.includes(provider)) assert.deepEqual(seen.map((u) => u.name), ['frame.png', 'last.jpg']);
      const [firstField, lastField] = FRAME_FIELDS[provider];
      const input = submitted(e, provider);
      assert.equal(input[firstField], ups[0]);
      assert.equal(input[lastField], ups[1]);
      assertUploadsThenSubmit(e, provider);
    });
  }

  test('a URL first frame with a local last frame uploads one file, and the other way round', async (t) => {
    const e = setup(t, ['wavespeed'], { wavespeed: [UP(1)] });
    const seen = captureUploads(e);
    const a = await run(e, MODEL, '--provider', 'wavespeed', '--image', IMG('first'), '--last-image', 'last.jpg');
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.deepEqual(seen.map((u) => u.name), ['last.jpg']);
    assert.deepEqual([submitted(e, 'wavespeed').image, submitted(e, 'wavespeed').last_image], [IMG('first'), UP(1)]);

    const e2 = setup(t, ['wavespeed'], { wavespeed: [UP(2)] });
    const seen2 = captureUploads(e2);
    const b = await run(e2, MODEL, '--provider', 'wavespeed', '--image', 'frame.png', '--last-image', IMG('last'));
    assert.equal(b.code, 0, b.stdout + b.stderr);
    assert.deepEqual(seen2.map((u) => u.name), ['frame.png']);
    assert.deepEqual([submitted(e2, 'wavespeed').image, submitted(e2, 'wavespeed').last_image], [UP(2), IMG('last')]);
  });

  test('URLs only: nothing is uploaded', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1)] });
    const r = await run(e, MODEL, '--provider', 'kie', '--image', IMG('first'), '--last-image', IMG('last'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter(isUploadCall).length, 0);
    assert.deepEqual([submitted(e, 'kie').first_frame_url, submitted(e, 'kie').last_frame_url], [IMG('first'), IMG('last')]);
  });
});

describe('a quote and a dry run upload nothing', () => {
  const flagSets = {
    references: [...refImageFlags('ref1.png', IMG('a')), ...refAudioFlags('plain.wav')],
    'first and last frame': ['--image', 'frame.png', '--last-image', 'last.jpg'],
  };
  for (const [name, flags] of Object.entries(flagSets)) {
    test(`${name}: a dry run, with keys and upload routes in place`, async (t) => {
      const e = setup(t, ['kie', 'fal'], { kie: [UP(1)], fal: [UP(1)] });
      const r = await run(e, MODEL, '--dry-run', ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(e.calls.filter(isUploadCall).length, 0);
      assert.equal(submitCalls(e.calls).length, 0);
    });

    test(`${name}: a quote`, async (t) => {
      const e = setup(t, ['kie', 'fal'], { kie: [UP(1)], fal: [UP(1)] });
      const r = await e.run(['quote', MODEL, '--json', ...flags]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(e.calls.filter(isUploadCall).length, 0);
    });
  }
});

describe('an upload failure falls back to the next provider, which uploads for itself', () => {
  const MINI = 'seedance-2.0-mini'; // Kie is the cheapest, Replicate the next

  test('references: Kie cannot take the first file, Replicate gets every local file and the job', async (t) => {
    const e = setup(t, ['kie', 'replicate'], { kie: [UP(1)], replicate: [UP(8), UP(9), UP(10, 'wav')] }, { failing: ['kie'] });
    const r = await run(e, MINI, ...refImageFlags('ref1.png', IMG('middle'), 'ref2.jpg'), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'replicate');
    assert.equal(submitCalls(e.calls, 'kie').length, 0, 'Kie never got a job');
    assert.equal(uploadStarts(e.calls).filter((c) => providerOfCall(c) === 'replicate').length, 3, 'the fallback uploads all three files itself');
    const input = submitted(e, 'replicate');
    assert.deepEqual(input.reference_images, [UP(8), IMG('middle'), UP(9)]);
    assert.deepEqual(input.reference_audios, [UP(10, 'wav')]);
  });

  test('references: Kie takes two files and refuses the audio, and nothing from Kie is passed on', async (t) => {
    const e = setup(t, ['kie', 'replicate'], {});
    e.setRoutes([
      { method: 'POST', url: 'https://kieai.redpandaai.co/api/file-stream-upload',
        responses: [{ status: 200, json: { success: true, code: 200, msg: 'ok', data: { downloadUrl: UP(1) } } },
          { status: 200, json: { success: true, code: 200, msg: 'ok', data: { downloadUrl: UP(2) } } },
          { status: 403, json: { error: 'forbidden' } }] },
      ...runRoutes(['kie', 'replicate'], { replicate: [UP(8), UP(9), UP(10, 'wav')] }),
    ]);
    const r = await run(e, MINI, ...refImageFlags('ref1.png', 'ref2.jpg'), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'replicate');
    const input = submitted(e, 'replicate');
    assert.ok(!JSON.stringify(input).includes(UP(1)) && !JSON.stringify(input).includes(UP(2)), 'an address from Kie is never sent to Replicate');
    assert.deepEqual(input.reference_images, [UP(8), UP(9)]);
    assert.deepEqual(input.reference_audios, [UP(10, 'wav')]);
  });

  test('first and last frame: Kie takes the first frame and refuses the last, Replicate uploads both', async (t) => {
    const e = setup(t, ['kie', 'replicate'], {});
    e.setRoutes([
      { method: 'POST', url: 'https://kieai.redpandaai.co/api/file-stream-upload',
        responses: [{ status: 200, json: { success: true, code: 200, msg: 'ok', data: { downloadUrl: UP(1) } } },
          { status: 403, json: { error: 'forbidden' } }] },
      ...runRoutes(['kie', 'replicate'], { replicate: [UP(8), UP(9)] }),
    ]);
    const r = await run(e, MINI, '--image', 'frame.png', '--last-image', 'last.jpg');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'replicate');
    assert.equal(uploadStarts(e.calls).filter((c) => providerOfCall(c) === 'replicate').length, 2);
    const input = submitted(e, 'replicate');
    assert.equal(input.image, UP(8));
    assert.equal(input.last_frame_image, UP(9));
  });

  test('a pinned provider whose upload fails is an error and no other provider is tried', async (t) => {
    const e = setup(t, ['kie', 'replicate'], { kie: [UP(1)], replicate: [UP(8)] }, { failing: ['kie'] });
    const r = await run(e, MINI, '--provider', 'kie', ...refImageFlags('ref1.png'), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(r.error.code, 'rejected');
    assert.equal(submitCalls(e.calls).length, 0);
    assert.equal(uploadStarts(e.calls).filter((c) => providerOfCall(c) === 'replicate').length, 0);
  });
});

describe('the spend log records how many inputs, never which', () => {
  const SECRETS = ['ref1', 'ref2', 'frame.png', 'last.jpg', 'plain.wav', 'clip', 'voice-note', 'img.cheapgen-test.example',
    'audio.cheapgen-test.example', 'files.cheapgen-test.example', '/in/', PROMPT];
  const assertNoInputsIn = (e, extra = []) => {
    const log = e.spendText();
    for (const secret of [...SECRETS, path.basename(e.cwd), ...extra]) assert.ok(!log.includes(secret), `the spend log mentions ${secret}`);
  };

  test('references: refImages and refAudio are the counts, and no name, path or address appears in the log', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2), UP(3, 'wav')] });
    const r = await run(e, 'seedance-2.0-mini', '--provider', 'kie',
      ...refImageFlags('ref1.png', IMG('middle'), 'ref2.jpg'), ...refAudioFlags('plain.wav', AUD('given')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [line] = e.spendLines();
    assert.equal(line.event, 'submitted');
    assert.equal(line.mode, 'reference-to-video');
    assert.equal(line.params.refImages, 3);
    assert.equal(line.params.refAudio, 2);
    assertNoInputsIn(e);
  });

  test('references with images only: the audio count is 0 or absent', async (t) => {
    const e = setup(t, ['kie'], {});
    const r = await run(e, 'seedance-2.0-mini', '--provider', 'kie', ...refImageFlags(IMG('a'), IMG('b')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [line] = e.spendLines();
    assert.equal(line.params.refImages, 2);
    assert.ok([undefined, 0].includes(line.params.refAudio));
  });

  test('a last frame: lastImage is true, and no file name or address appears', async (t) => {
    const e = setup(t, ['kie'], { kie: [UP(1), UP(2)] });
    const r = await run(e, 'seedance-2.0-mini', '--provider', 'kie', '--image', 'frame.png', '--last-image', 'last.jpg');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [line] = e.spendLines();
    assert.equal(line.mode, 'image-to-video');
    assert.equal(line.params.lastImage, true);
    assertNoInputsIn(e);
  });

  test('the same on every provider that logs extra details, with URL inputs', async (t) => {
    for (const { model, provider } of PAIRS.filter((p) => p.model === MODEL)) {
      const e = setup(t, [provider], {});
      const refs = await run(e, model, '--provider', provider, ...refImageFlags(IMG('secret-a'), IMG('secret-b')), ...refAudioFlags(AUD('secret-c')));
      assert.equal(refs.code, 0, `${provider}: ${refs.stdout}${refs.stderr}`);
      assert.equal(e.spendLines()[0].params.refImages, 2, provider);
      assert.equal(e.spendLines()[0].params.refAudio, 1, provider);
      const last = await run(e, model, '--provider', provider, '--image', IMG('secret-d'), '--last-image', IMG('secret-e'));
      assert.equal(last.code, 0, `${provider}: ${last.stdout}${last.stderr}`);
      assert.equal(e.spendLines().at(-1).params.lastImage, true, provider);
      for (const secret of ['secret-a', 'secret-b', 'secret-c', 'secret-d', 'secret-e', 'cheapgen-test.example']) {
        assert.ok(!e.spendText().includes(secret), `${provider}: the log mentions ${secret}`);
      }
    }
  });

  test('a dry run writes no spend line', async (t) => {
    const e = setup(t, ['kie'], {});
    const r = await run(e, MODEL, '--provider', 'kie', '--dry-run', ...refImageFlags('ref1.png'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.spendLines().length, 0);
  });
});
