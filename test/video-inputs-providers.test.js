// Last frame, reference images and reference audio on the Seedance models: what each provider is
// sent (endpoint, field names, order, prompt names), what the request costs, and which providers
// can take a local MP3. Everything runs through the in-process CLI against the real data/ files
// with faked providers; nothing touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createEnvironment, keysFor, approx, leafValues } from './helpers/harness.js';
import { routesFor, higgsfieldAnswer, fixture, submitCalls } from './helpers/providers.js';
import { envFor, quote, usdBy, quoteBy, unavailableIds, placeholder, isUploadCall, uploadStarts } from './helpers/image-edit.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import {
  catalog, VIDEO_MODELS, PAIRS, carriers, idOf, is25, FRAME_FIELDS, REF_FIELDS, referenceUrl, nameForm,
  IMG, AUD, refImageFlags, refAudioFlags, writeInputs, dryOk, dryPrompt, withoutField,
} from './helpers/video-inputs.js';

const FIRST = IMG('first');
const LAST = IMG('last');
const IMAGES = [IMG('ref-a'), IMG('ref-b'), IMG('ref-c')];
const AUDIOS = [AUD('voice-a'), AUD('voice-b')];
const SETTINGS = {
  defaults: [],
  explicit: ['--res', '480p', '--duration', '4', '--aspect', '9:16', '--no-audio'],
};

describe('the models and providers these tests walk through', () => {
  test('Kie, WaveSpeed and fal carry all five models, Replicate all but 2.5 flash, Higgsfield only 2.0 and 2.5', () => {
    assert.deepEqual(VIDEO_MODELS.map((m) => carriers(m)), [
      ['kie', 'replicate', 'wavespeed', 'fal'],
      ['kie', 'replicate', 'wavespeed', 'fal'],
      ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'],
      ['kie', 'wavespeed', 'fal'],
      ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// A last frame next to the first frame

describe('a last frame is added to the image-to-video request and nothing else changes', () => {
  for (const { model, provider } of PAIRS) {
    test(`${model} on ${provider}`, async (t) => {
      const e = envFor(t, [provider]);
      const [firstField, lastField] = FRAME_FIELDS[provider];
      for (const [name, settings] of Object.entries(SETTINGS)) {
        const base = await dryOk(e, model, provider, '--image', FIRST, ...settings);
        const withLast = await dryOk(e, model, provider, '--image', FIRST, '--last-image', LAST, ...settings);

        assert.equal(withLast.method, base.method, name);
        assert.equal(withLast.url, base.url, `${name}: same endpoint as image-to-video without a last frame`);
        if (['wavespeed', 'fal', 'higgsfield'].includes(provider)) assert.match(withLast.url, /\/image-to-video$/, name);
        assert.equal(withLast.input[firstField], FIRST, `${name}: first frame stays in ${firstField}`);
        assert.equal(withLast.input[lastField], LAST, `${name}: last frame in ${lastField}`);
        assert.ok(!(lastField in base.input), `${name}: the plain image-to-video request has no ${lastField}`);
        assert.deepEqual(withoutField(withLast.body, lastField), base.body,
          `${name}: equal to the request without a last frame, apart from the last-frame field (same aspect_ratio handling)`);
      }
    });
  }

  test('local first and last frames show as placeholders in a dry run, on every provider', async (t) => {
    for (const provider of carriers('seedance-2.0')) {
      const e = envFor(t, [provider]);
      writeInputs(e.cwd);
      const [firstField, lastField] = FRAME_FIELDS[provider];
      const { input } = await dryOk(e, 'seedance-2.0', provider, '--image', 'frame.png', '--last-image', 'last.jpg');
      assert.equal(input[firstField], placeholder('frame.png'), provider);
      assert.equal(input[lastField], placeholder('last.jpg'), provider);
      assert.equal(e.calls.filter(isUploadCall).length, 0, `${provider}: nothing uploaded`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Reference images and reference audio

describe('reference-to-video: the provider\'s own endpoint, field names and order', () => {
  for (const { model, provider } of PAIRS) {
    test(`${model} on ${provider}`, async (t) => {
      const e = envFor(t, [provider]);
      const { images, audio } = REF_FIELDS[provider];
      for (const [name, settings] of Object.entries(SETTINGS)) {
        const plain = await dryOk(e, model, provider, ...settings);
        assert.ok(!('omni_reference_task_type' in plain.input) && !('task' in plain.input), `${name}: text-to-video never has a task type`);

        const both = await dryOk(e, model, provider, ...settings, ...refImageFlags(...IMAGES), ...refAudioFlags(...AUDIOS));
        assert.equal(both.method, 'POST', name);
        assert.equal(both.url, referenceUrl(model, provider, plain.url), `${name}: endpoint`);
        const extra = {};
        if (is25(model) && provider === 'kie') extra.omni_reference_task_type = 'reference';
        if (is25(model) && provider === 'fal') extra.task = 'reference';
        assert.deepEqual(both.input, { ...plain.input, [images]: IMAGES, [audio]: AUDIOS, ...extra },
          `${name}: the text-to-video fields (explicit aspect_ratio included) plus the arrays in the order given`);
        if (provider === 'kie' || provider === 'replicate') {
          assert.equal(both.body.model, plain.body.model, `${name}: same model id as text-to-video`);
        }
        assert.ok(!JSON.stringify(both.body).includes('[]'), `${name}: no empty array is sent`);

        const onlyImages = await dryOk(e, model, provider, ...settings, ...refImageFlags(IMAGES[0]));
        assert.deepEqual(onlyImages.input, { ...plain.input, [images]: [IMAGES[0]], ...extra }, `${name}: images only, no audio array`);
        assert.ok(!(audio in onlyImages.input), `${name}: the audio field is absent, not empty`);

        const i2v = await dryOk(e, model, provider, ...settings, '--image', FIRST);
        assert.ok(!('omni_reference_task_type' in i2v.input) && !('task' in i2v.input), `${name}: image-to-video never has a task type`);
      }
    });
  }

  test('an explicit task type is sent on the 2.5 family only: never on the 2.0 models', async (t) => {
    for (const [provider, field] of [['kie', 'omni_reference_task_type'], ['fal', 'task']]) {
      for (const model of VIDEO_MODELS) {
        const e = envFor(t, [provider]);
        const { input } = await dryOk(e, model, provider, ...refImageFlags(IMAGES[0]));
        if (is25(model)) assert.equal(input[field], 'reference', `${provider} ${model}`);
        else assert.ok(!(field in input), `${provider} ${model} must not send ${field}`);
      }
    }
  });

  test('reference audio alone is sent where the provider takes it, with no image array', async (t) => {
    for (const [model, provider] of [['seedance-2.5', 'wavespeed'], ['seedance-2.5', 'higgsfield'],
      ['seedance-2.5-flash', 'kie'], ['seedance-2.5-flash', 'wavespeed']]) {
      const e = envFor(t, [provider]);
      const { images, audio } = REF_FIELDS[provider];
      const plain = await dryOk(e, model, provider);
      const { input, url } = await dryOk(e, model, provider, ...refAudioFlags(AUDIOS[0]));
      assert.equal(url, referenceUrl(model, provider, plain.url), `${model} ${provider}`);
      assert.deepEqual(input[audio], [AUDIOS[0]], `${model} ${provider}`);
      assert.ok(!(images in input), `${model} ${provider}: no empty image array`);
    }
  });

  test('local reference files show as placeholders in a dry run, URLs as given, in the order given', async (t) => {
    for (const provider of carriers('seedance-2.0')) {
      const e = envFor(t, [provider]);
      writeInputs(e.cwd);
      const { images, audio } = REF_FIELDS[provider];
      const { input } = await dryOk(e, 'seedance-2.0', provider,
        ...refImageFlags('ref1.png', IMAGES[1], 'ref2.jpg'), ...refAudioFlags(AUDIOS[0], 'plain.wav'));
      assert.deepEqual(input[images], [placeholder('ref1.png'), IMAGES[1], placeholder('ref2.jpg')], provider);
      assert.deepEqual(input[audio], [AUDIOS[0], placeholder('plain.wav')], provider);
      assert.equal(e.calls.filter(isUploadCall).length, 0, `${provider}: nothing uploaded`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Naming the inputs in the prompt

describe('prompt names are rewritten to the provider\'s form in reference-to-video', () => {
  const NAMED = '@image1 shakes hands with @Image 2, and [image2] smiles while @AUDIO1 plays';
  const REFS = [...refImageFlags(IMAGES[0], IMAGES[1]), ...refAudioFlags(AUDIOS[0])];
  const want = (provider) => `${nameForm(provider, 'image', 1)} shakes hands with ${nameForm(provider, 'image', 2)}, and `
    + `${nameForm(provider, 'image', 2)} smiles while ${nameForm(provider, 'audio', 1)} plays`;

  for (const provider of carriers('seedance-2.0')) {
    test(`${provider}: @image1, @Image 2, [image2] and @AUDIO1 become ${nameForm(provider, 'image', 1)} / ${nameForm(provider, 'audio', 1)}`, async (t) => {
      const e = envFor(t, [provider]);
      const { input } = await dryPrompt(e, 'seedance-2.0', provider, NAMED, ...REFS);
      assert.equal(input.prompt, want(provider));
    });
  }

  test('the spellings @image 1 and [Audio 1] are recognised too', async (t) => {
    const e = envFor(t, ['wavespeed', 'replicate']);
    const prompt = 'a @IMAGE 1 and a [Image 1] with [audio1] and @audio 1';
    const w = await dryPrompt(e, 'seedance-2.0', 'wavespeed', prompt, ...REFS);
    assert.equal(w.input.prompt, 'a @Image 1 and a @Image 1 with @Audio 1 and @Audio 1');
    const r = await dryPrompt(e, 'seedance-2.0', 'replicate', prompt, ...REFS);
    assert.equal(r.input.prompt, 'a [Image1] and a [Image1] with [Audio1] and [Audio1]');
  });

  test('a prompt that names no input is sent as it is, on every provider', async (t) => {
    for (const provider of carriers('seedance-2.0')) {
      const e = envFor(t, [provider]);
      const prompt = 'Two friends laugh in a kitchen; an [image] and a @picture1 stay as written';
      const { input } = await dryPrompt(e, 'seedance-2.0', provider, prompt, ...REFS);
      assert.equal(input.prompt, prompt, provider);
    }
  });

  test('other text is left alone: e-mail-like text and @image with no number', async (t) => {
    for (const provider of carriers('seedance-2.0')) {
      const e = envFor(t, [provider]);
      const { input } = await dryPrompt(e, 'seedance-2.0', provider,
        'mail me@imagery.com about the @image, and @audio, then show @image1 twice: @image1.', ...REFS);
      const first = nameForm(provider, 'image', 1);
      assert.equal(input.prompt, `mail me@imagery.com about the @image, and @audio, then show ${first} twice: ${first}.`, provider);
    }
  });

  test('image-to-video and text-to-video prompts are never rewritten, even when they contain @image1', async (t) => {
    for (const provider of carriers('seedance-2.0')) {
      const e = envFor(t, [provider]);
      const prompt = 'the @image1 and [audio1] and @Image 2';
      assert.equal((await dryPrompt(e, 'seedance-2.0', provider, prompt)).input.prompt, prompt, `${provider} text-to-video`);
      assert.equal((await dryPrompt(e, 'seedance-2.0', provider, prompt, '--image', FIRST)).input.prompt, prompt,
        `${provider} image-to-video`);
      assert.equal((await dryPrompt(e, 'seedance-2.0', provider, prompt, '--image', FIRST, '--last-image', LAST)).input.prompt, prompt,
        `${provider} first and last frame`);
    }
  });

  describe('a name that points past the files given is a usage error before any request', () => {
    const cases = [
      ['@image3 with two reference images', 'show @image3', REFS],
      ['@audio2 with one audio file', 'play @audio2', REFS],
      ['@audio1 with no audio file', 'play @audio1', refImageFlags(IMAGES[0])],
      ['[image 4] with three reference images', 'show [image 4]', refImageFlags(...IMAGES)],
    ];
    for (const [name, prompt, refs] of cases) {
      test(name, async (t) => {
        const e = envFor(t, ['kie', 'wavespeed']);
        const argv = (p) => ['run', 'seedance-2.0', '--prompt', p, '--json', '--dry-run', ...refs];
        const control = await e.run(argv('show @image1'));
        assert.equal(control.code, 0, `the same references with a valid name are accepted: ${control.stdout}${control.stderr}`);
        const before = e.calls.length;
        const r = await e.run(argv(prompt));
        assert.equal(r.code, 2, r.stdout + r.stderr);
        assert.equal(r.error?.code, 'usage');
        assert.match(r.error.message, /image ?[34]|audio ?[12]/i, 'the message names the input');
        assert.equal(e.calls.length, before, 'no request of any kind');
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Prices

describe('a last frame does not change the price', () => {
  test('seedance-2.0-mini at 480p for 4 s is $0.076 on Kie with a last frame, and the quote says so', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0-mini', '--res', '480p', '--duration', '4', '--image', FIRST, '--last-image', LAST);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'image-to-video');
    assert.equal(r.json.params.lastImage, true);
    approx(usdBy(r).kie, 0.076);
  });

  for (const model of VIDEO_MODELS) {
    test(`${model}: every provider's quote equals its image-to-video quote at every resolution and a short and a long duration`, async (t) => {
      const e = envFor(t);
      for (const res of catalog.models[model].resolutions) {
        for (const duration of ['4', '9']) {
          const flags = ['--res', res, '--duration', duration, '--image', FIRST];
          const plain = await quote(e, model, ...flags);
          const withLast = await quote(e, model, ...flags, '--last-image', LAST);
          assert.equal(withLast.code, 0, `${res} ${duration}s: ${withLast.stdout}${withLast.stderr}`);
          assert.ok(plain.json.quotes.length >= carriers(model).length - 1, 'the control quote lists the providers');
          assert.deepEqual(usdBy(withLast), usdBy(plain), `${model} ${res} ${duration}s`);
        }
      }
    });
  }
});

describe('reference images and audio do not change the price', () => {
  test('seedance-2.0-mini at 480p for 4 s: Kie 0.076, Replicate 0.16, WaveSpeed 0.192', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0-mini', '--res', '480p', '--duration', '4', ...refImageFlags(IMAGES[0]), ...refAudioFlags(AUDIOS[0]));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'reference-to-video');
    assert.equal(r.json.params.refImages, 1);
    assert.equal(r.json.params.refAudio, 1);
    approx(usdBy(r).kie, 0.076);
    approx(usdBy(r).replicate, 0.16);
    approx(usdBy(r).wavespeed, 0.192);
  });

  const many = (n) => Array.from({ length: n }, (_, i) => IMG(`many-${i}`));
  for (const model of VIDEO_MODELS) {
    test(`${model}: Kie, Replicate, WaveSpeed and fal quote the text-to-video price for 1, 5 and 9 images with 0 or 3 audio files`, async (t) => {
      const e = envFor(t);
      for (const res of catalog.models[model].resolutions) {
        const base = ['--res', res, '--duration', '6'];
        const text = usdBy(await quote(e, model, ...base));
        for (const images of [1, 5, 9]) {
          for (const audio of [0, 3]) {
            const r = await quote(e, model, ...base, ...refImageFlags(...many(images)), ...refAudioFlags(...AUDIOS, AUD('c')).slice(0, audio * 2));
            assert.equal(r.code, 0, `${res}, ${images} images, ${audio} audio: ${r.stdout}${r.stderr}`);
            assert.equal(r.json.mode, 'reference-to-video');
            for (const provider of ['kie', 'replicate', 'wavespeed', 'fal'].filter((p) => carriers(model).includes(p))) {
              assert.equal(usdBy(r)[provider], text[provider], `${model} ${provider} ${res}, ${images} images, ${audio} audio`);
            }
          }
        }
      }
    });
  }
});

describe('Higgsfield\'s reference-to-video price', () => {
  for (const model of ['seedance-2.0', 'seedance-2.5']) {
    test(`${model}: with no live answer it is quoted at the bundled text-to-video rate, and sorts by that price`, async (t) => {
      const e = envFor(t, ['kie', 'higgsfield']);
      const plain = await quote(e, model, '--res', '720p', '--duration', '5');
      assert.equal(typeof quoteBy(plain).higgsfield.usd, 'number', 'its text-to-video price is known and unchanged');

      const r = await quote(e, model, '--res', '720p', '--duration', '5', ...refImageFlags(IMAGES[0]));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, 'reference-to-video');
      const hf = quoteBy(r).higgsfield;
      assert.ok(hf, 'Higgsfield is listed');
      assert.equal(hf.source, 'bundled');
      approx(hf.usd, quoteBy(plain).higgsfield.usd);
      if (model === 'seedance-2.0') approx(hf.usd, 0.1735 * 5);
      const prices = r.json.quotes.map((q) => q.usd);
      assert.ok(prices.every((u) => typeof u === 'number'), 'every row has a price');
      assert.deepEqual(prices, [...prices].sort((x, y) => x - y), 'rows are sorted by price');
      // Rows of providers with no key are listed too; the run goes to the cheapest connected one.
      assert.equal(r.json.chosen, r.json.quotes.find((q) => q.connected).provider);
    });
  }

  const liveEnv = (t, fixtureName) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
    routes: routesFor({ higgsfield: { live: higgsfieldAnswer(fixtureName) } }) });
  const estimateCalls = (e) => e.calls.filter((c) => c.url.startsWith('https://api.higgsfield.ai/estimate/'));

  test('seedance-2.0: the estimate for the reference endpoint is the price, rate x duration, live', async (t) => {
    const e = liveEnv(t, 'estimate-description-seedance-2.0');
    const r = await quote(e, 'seedance-2.0', '--res', '720p', '--duration', '5', ...refImageFlags(IMAGES[0]), ...refAudioFlags(AUDIOS[0]));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const hf = quoteBy(r).higgsfield;
    approx(hf.usd, 0.1735 * 5);
    assert.equal(hf.source, 'live');
    assert.deepEqual(estimateCalls(e).map((c) => c.url), ['https://api.higgsfield.ai/estimate/bytedance/seedance-2.0/reference-to-video']);
  });

  test('seedance-2.5 is asked about its own reference endpoint', async (t) => {
    const e = liveEnv(t, 'estimate-description-seedance-2.5');
    const r = await quote(e, 'seedance-2.5', '--res', '720p', '--duration', '10', ...refImageFlags(IMAGES[0]));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(quoteBy(r).higgsfield.usd, 2.647);
    assert.equal(quoteBy(r).higgsfield.source, 'live');
    assert.deepEqual(estimateCalls(e).map((c) => c.url), ['https://api.higgsfield.ai/estimate/bytedance/seedance-2.5/reference-to-video']);
  });

  test('local files are stood in for by https addresses in the estimate request: no path goes out', async (t) => {
    const e = liveEnv(t, 'estimate-description-seedance-2.0');
    writeInputs(e.cwd);
    const r = await quote(e, 'seedance-2.0', '--res', '720p', '--duration', '5',
      ...refImageFlags('ref1.png', IMAGES[0]), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(quoteBy(r).higgsfield.usd, 0.1735 * 5);
    const [ask] = estimateCalls(e);
    assert.ok(ask, 'the estimate endpoint was asked');
    for (const v of leafValues(ask.body)) {
      assert.ok(!v.includes(e.cwd), `a local path went out: ${v}`);
      assert.ok(!/ref1\.png|plain\.wav/.test(v), `a file name went out: ${v}`);
    }
    for (const field of ['image_urls', 'audio_urls']) {
      for (const v of ask.body[field] ?? []) assert.match(v, /^https:\/\//, `${field} holds only https addresses`);
    }
    assert.equal(e.calls.filter(isUploadCall).length, 0, 'nothing is uploaded to ask a price');
  });

  test('a first and last frame request is estimated as text-to-video, like image-to-video', async (t) => {
    const e = liveEnv(t, 'estimate-description-seedance-2.0');
    const r = await quote(e, 'seedance-2.0', '--res', '720p', '--duration', '5', '--image', FIRST, '--last-image', LAST);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(quoteBy(r).higgsfield.usd, 0.1735 * 5);
    assert.deepEqual(estimateCalls(e).map((c) => c.url), ['https://api.higgsfield.ai/estimate/bytedance/seedance-2.0/text-to-video']);
  });
});

describe('live prices are asked about the request that will be sent', () => {
  test('WaveSpeed: the reference endpoint, with no reference files in the question', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('wavespeed'),
      routes: routesFor({ wavespeed: { live: { status: 200, json: fixture('wavespeed', 'price-live') } } }) });
    writeInputs(e.cwd);
    const r = await quote(e, 'seedance-2.0-mini', ...refImageFlags('ref1.png', IMAGES[0]), ...refAudioFlags('plain.wav'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const ask = e.calls.find((c) => c.url === 'https://api.wavespeed.ai/api/v3/model/price');
    assert.ok(ask, 'the price API was asked');
    assert.equal(ask.body.model_id, 'bytedance/seedance-2.0-mini/reference-to-video');
    assert.ok(!('reference_images' in ask.body.input) && !('reference_audios' in ask.body.input), 'no media fields');
    assert.ok(!JSON.stringify(ask.body).includes(e.cwd), 'no local path is sent');
    assert.equal(e.calls.filter(isUploadCall).length, 0);
  });

  test('WaveSpeed: with a last frame, the image-to-video endpoint and no frames in the question', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('wavespeed'),
      routes: routesFor({ wavespeed: { live: { status: 200, json: fixture('wavespeed', 'price-live') } } }) });
    const r = await quote(e, 'seedance-2.0-mini', '--image', FIRST, '--last-image', LAST);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const ask = e.calls.find((c) => c.url === 'https://api.wavespeed.ai/api/v3/model/price');
    assert.ok(ask, 'the price API was asked');
    assert.equal(ask.body.model_id, 'bytedance/seedance-2.0-mini/image-to-video');
    assert.ok(!('last_image' in ask.body.input), 'the last frame is not in the question');
  });

  test('fal: the unit price of the text-to-video endpoint is read for reference-to-video', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('fal'),
      routes: routesFor({ fal: { live: { status: 200, json: { prices: [], next_cursor: null, has_more: false } } } }) });
    const r = await quote(e, 'seedance-2.0-mini', ...refImageFlags(IMAGES[0]), ...refAudioFlags(AUDIOS[0]));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const asked = e.calls.filter((c) => c.url.startsWith('https://api.fal.ai/v1/models/pricing'))
      .flatMap((c) => new URL(c.url).searchParams.getAll('endpoint_id'));
    const id = idOf('seedance-2.0-mini', 'fal');
    assert.ok(asked.includes(`${id}/text-to-video`), `asked for ${asked.join(', ')}`);
    assert.ok(!asked.includes(`${id}/reference-to-video`));
  });
});

// ---------------------------------------------------------------------------------------------
// Choosing the provider, the cost limit, and variants

describe('run picks the lowest price and the cost limit applies', () => {
  const connected = ['kie', 'replicate', 'wavespeed'];
  const argv = (...flags) => ['run', 'seedance-2.0-mini', '--prompt', 'a calm lake at dawn', '--json', '--res', '480p', '--duration', '4',
    ...refImageFlags(IMAGES[0], IMAGES[1]), ...refAudioFlags(AUDIOS[0]), ...flags];

  test('a dry run chooses Kie at $0.076 and lists the others, dearest last', async (t) => {
    const e = envFor(t, connected);
    const r = await e.run(argv('--dry-run'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'kie');
    approx(r.json.estimateUsd, 0.076);
    assert.deepEqual(r.json.fallbacks.map((f) => f.provider), ['replicate', 'wavespeed']);
    approx(r.json.fallbacks[0].estimateUsd, 0.16);
    approx(r.json.fallbacks[1].estimateUsd, 0.192);
    assert.deepEqual(r.json.request.body.input.reference_image_urls, [IMAGES[0], IMAGES[1]]);
  });

  test('a limit below the price stops the run before anything is sent; at the price it goes through', async (t) => {
    const e = envFor(t, connected);
    const refused = await e.run(argv('--max-cost', '0.05'));
    assert.equal(refused.code, 4, refused.stdout + refused.stderr);
    assert.equal(refused.error.code, 'over_limit');
    assert.equal(submitCalls(e.calls).length, 0);
    assert.equal(e.calls.filter(isUploadCall).length, 0);

    const r = await e.run(argv('--max-cost', '0.076'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'kie');
    assert.equal(submitCalls(e.calls, 'kie').length, 1);
  });

  test('a first and last frame run is priced and limited the same way', async (t) => {
    const e = envFor(t, connected);
    const flags = ['run', 'seedance-2.0-mini', '--prompt', 'a calm lake at dawn', '--json', '--res', '480p', '--duration', '4',
      '--image', FIRST, '--last-image', LAST];
    const refused = await e.run([...flags, '--max-cost', '0.05']);
    assert.equal(refused.code, 4, refused.stdout + refused.stderr);
    assert.equal(submitCalls(e.calls).length, 0);
    const r = await e.run([...flags, '--max-cost', '0.08']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(r.json.estimateUsd, 0.076);
    assert.equal(submitCalls(e.calls, 'kie')[0].body.input.last_frame_url, LAST);
  });
});

describe('provider variants in these modes', () => {
  const allowed = (t) => createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, userConfig: { allowVariants: true } });

  for (const [name, flags] of [
    ['reference-to-video', refImageFlags(IMAGES[0], IMAGES[1])],
    ['first and last frame', ['--image', FIRST, '--last-image', LAST]],
  ]) {
    test(`allowVariants on: seedance-2.0-mini at 1080p in ${name} is one WaveSpeed quote with the variant mark`, async (t) => {
      const e = allowed(t);
      const r = await quote(e, 'seedance-2.0-mini', '--res', '1080p', '--duration', '5', ...flags);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.quotes.length, 1);
      assert.equal(r.json.quotes[0].provider, 'wavespeed');
      assert.equal(r.json.quotes[0].variant, 'wavespeed-upscaled');
      assert.ok(r.json.warnings.some((w) => /upscaled|variant/i.test(w)), 'the variant warning is shown');
    });

    test(`allowVariants off: 1080p in ${name} is refused as before`, async (t) => {
      const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
      const r = await quote(e, 'seedance-2.0-mini', '--res', '1080p', ...flags);
      assert.equal(r.code, 2);
      assert.match(r.stderr + r.stdout, /allowVariants/);
    });
  }

  test('a dry run goes to WaveSpeed\'s reference endpoint at 1080p', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, userConfig: { allowVariants: true }, env: keysFor('wavespeed', 'kie'),
      routes: routesFor({ wavespeed: {}, kie: {} }) });
    const r = await e.run(['run', 'seedance-2.0-mini', '--prompt', 'a calm lake at dawn', '--json', '--dry-run', '--res', '1080p',
      ...refImageFlags(IMAGES[0])]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'wavespeed');
    assert.equal(r.json.variant, 'wavespeed-upscaled');
    assert.equal(r.json.request.url, 'https://api.wavespeed.ai/api/v3/bytedance/seedance-2.0-mini/reference-to-video');
    assert.equal(r.json.request.body.resolution, '1080p');
  });
});

// ---------------------------------------------------------------------------------------------
// Higgsfield and local MP3 files

describe('a local MP3 leaves Higgsfield out, because its upload takes WAV only', () => {
  for (const model of ['seedance-2.0', 'seedance-2.5']) {
    test(`${model}: a local MP3 is listed as unavailable with a reason that names WAV`, async (t) => {
      const e = envFor(t);
      writeInputs(e.cwd);
      const r = await quote(e, model, ...refImageFlags(IMAGES[0]), ...refAudioFlags('plain.mp3'));
      assert.deepEqual(unavailableIds(r), ['higgsfield']);
      assert.match(r.json.unavailable.find((u) => u.provider === 'higgsfield').reason, /WAV/);
      assert.ok(!r.json.quotes.some((q) => q.provider === 'higgsfield'), 'no Higgsfield quote');
      assert.ok(r.json.quotes.length >= 3, 'the other providers are still quoted');
    });

    test(`${model}: the same MP3 given as an https address, or a local WAV, keeps Higgsfield in`, async (t) => {
      const e = envFor(t);
      writeInputs(e.cwd);
      for (const audio of [AUD('song').replace('.wav', '.mp3'), 'plain.wav']) {
        const r = await quote(e, model, ...refImageFlags(IMAGES[0]), ...refAudioFlags(audio));
        assert.ok(!unavailableIds(r).includes('higgsfield'), audio);
        assert.ok(r.json.quotes.some((q) => q.provider === 'higgsfield'), `${audio}: Higgsfield is quoted`);
      }
    });
  }

  test('the type is read from the bytes: MP3 bytes named .wav are out, WAV bytes named .mp3 are in', async (t) => {
    const e = envFor(t);
    writeInputs(e.cwd);
    const mp3 = await quote(e, 'seedance-2.0', ...refImageFlags(IMAGES[0]), ...refAudioFlags('voice-note.wav'));
    assert.deepEqual(unavailableIds(mp3), ['higgsfield']);
    const wav = await quote(e, 'seedance-2.0', ...refImageFlags(IMAGES[0]), ...refAudioFlags('clip.mp3'));
    assert.ok(!unavailableIds(wav).includes('higgsfield'));
  });

  test('one MP3 among several files is enough, and the other providers do not mind it', async (t) => {
    const e = envFor(t);
    writeInputs(e.cwd);
    const r = await quote(e, 'seedance-2.0', ...refImageFlags(IMAGES[0]), ...refAudioFlags('plain.wav', 'plain.mp3'));
    assert.deepEqual(unavailableIds(r), ['higgsfield']);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'kie', 'replicate', 'wavespeed']);
  });

  test('run pinned to Higgsfield with a local MP3 exits 3 and submits and uploads nothing', async (t) => {
    const e = envFor(t, ['higgsfield']);
    writeInputs(e.cwd);
    const argv = (audio, ...more) => ['run', 'seedance-2.0', '--prompt', 'a calm lake at dawn', '--json', '--provider', 'higgsfield',
      ...refImageFlags(IMAGES[0]), ...refAudioFlags(audio), ...more];
    const control = await e.run(argv('plain.wav', '--dry-run'));
    assert.equal(control.code, 0, `with a WAV the pin works: ${control.stdout}${control.stderr}`);

    const before = e.calls.length;
    const r = await e.run(argv('plain.mp3', '--yes'));
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /WAV/);
    const after = e.calls.slice(before);
    assert.equal(submitCalls(after, 'higgsfield').length, 0, 'nothing submitted');
    assert.equal(after.filter(isUploadCall).length, 0, 'nothing uploaded');
    assert.equal(uploadStarts(e.calls).length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// Every provider that carries a model is a candidate when the inputs are URLs

describe('with URL inputs every provider that carries the model is quoted', () => {
  for (const model of VIDEO_MODELS) {
    test(`${model}: reference-to-video and a last frame list the same providers as text-to-video`, async (t) => {
      const e = envFor(t);
      const plain = await quote(e, model);
      for (const flags of [refImageFlags(IMAGES[0]), ['--image', FIRST, '--last-image', LAST]]) {
        const r = await quote(e, model, ...flags);
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), plain.json.quotes.map((q) => q.provider).sort(), flags.join(' '));
      }
    });
  }
});
