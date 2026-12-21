// Last frame, reference images and reference audio on the Seedance models: how a request is
// described, which combinations and counts are refused before anything is sent, and which
// providers stay candidates when only reference audio is given. Everything runs through the
// CLI with the real model and price data and a fake fetch that fails on unexpected requests.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createEnvironment, PROMPT } from './helpers/harness.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import {
  envFor, quote, unavailableIds, VIDEO_MODELS, FAMILY_2_0, IMG, AUD, imgs, auds, COMMANDS, refuse, accept,
} from './helpers/video-files.js';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const ALL = ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'];
const firstLine = (r) => r.stdout.split('\n')[0];
const providersOf = (r) => r.json.quotes.map((q) => q.provider).sort();

// ---------------------------------------------------------------------------------------------
describe('a first frame with a last frame', () => {
  test('mode stays image-to-video and the parameters say there is a last frame', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0', '--image', IMG('first'), '--last-image', IMG('last'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'image-to-video');
    assert.equal(r.json.params.image, true);
    assert.equal(r.json.params.lastImage, true);
    assert.ok(r.json.quotes.length > 0);
  });

  test('the first line of the text output names both frames right after the mode', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedance-2.0', '--image', IMG('first'), '--last-image', IMG('last')]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(firstLine(r), 'seedance-2.0 · image-to-video · first + last frame · 720p · 5s · 16:9 · audio on');
  });

  test('a dry run prints the same description', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--dry-run', '--provider', 'kie',
      '--image', IMG('first'), '--last-image', IMG('last')]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes('seedance-2.0 · image-to-video · first + last frame · 720p · 5s · 16:9 · audio on'), r.stdout);
  });

  test('every video model accepts a last frame', async (t) => {
    const e = envFor(t);
    for (const model of VIDEO_MODELS) {
      const r = await quote(e, model, '--image', IMG('first'), '--last-image', IMG('last'));
      assert.equal(r.code, 0, `${model}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.params.lastImage, true, model);
    }
  });

  test('the price does not change with a last frame', async (t) => {
    const e = envFor(t);
    const plain = await quote(e, 'seedance-2.0-mini', '--res', '480p', '--duration', '4', '--image', IMG('first'));
    const both = await quote(e, 'seedance-2.0-mini', '--res', '480p', '--duration', '4', '--image', IMG('first'), '--last-image', IMG('last'));
    assert.equal(both.code, 0, both.stdout + both.stderr);
    assert.ok(both.json.quotes.length > 0);
    assert.deepEqual(both.json.quotes.map((q) => [q.provider, q.usd]), plain.json.quotes.map((q) => [q.provider, q.usd]));
  });
});

// ---------------------------------------------------------------------------------------------
describe('reference images and reference audio', () => {
  test('reference images alone: mode reference-to-video with both counts', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0', ...imgs(2));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'reference-to-video');
    assert.equal(r.json.params.refImages, 2);
    assert.equal(r.json.params.refAudio, 0);
    assert.ok(!has(r.json.params, 'lastImage'));
  });

  test('images with audio: both counts are in the parameters', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0', ...imgs(2), ...auds(1));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'reference-to-video');
    assert.equal(r.json.params.refImages, 2);
    assert.equal(r.json.params.refAudio, 1);
  });

  test('audio alone on seedance-2.5: refImages is 0 and refAudio is the count', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.5', ...auds(2));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'reference-to-video');
    assert.equal(r.json.params.refImages, 0);
    assert.equal(r.json.params.refAudio, 2);
  });

  test('every video model takes reference images', async (t) => {
    const e = envFor(t);
    for (const model of VIDEO_MODELS) {
      const r = await quote(e, model, ...imgs(1));
      assert.equal(r.code, 0, `${model}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.mode, 'reference-to-video', model);
    }
  });

  // [flags, model, the description line]
  const DESCRIPTIONS = [
    [[...imgs(2), ...auds(1)], 'seedance-2.0', 'seedance-2.0 · reference-to-video · 2 images, 1 audio · 720p · 5s · 16:9 · audio on'],
    [[...imgs(1)], 'seedance-2.0', 'seedance-2.0 · reference-to-video · 1 image · 720p · 5s · 16:9 · audio on'],
    [[...auds(2)], 'seedance-2.5', 'seedance-2.5 · reference-to-video · 2 audio · 720p · 5s · 16:9 · audio on'],
    [[...imgs(3), ...auds(2)], 'seedance-2.0-fast', 'seedance-2.0-fast · reference-to-video · 3 images, 2 audio · 720p · 5s · 16:9 · audio on'],
  ];
  for (const [flags, model, line] of DESCRIPTIONS) {
    test(`the description lists only the non-zero counts: ${line}`, async (t) => {
      const e = envFor(t);
      const r = await e.run(['quote', model, ...flags]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(firstLine(r), line);
    });
  }

  test('a dry run prints the same description', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--dry-run', '--provider', 'kie', ...imgs(2), ...auds(1)]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes('seedance-2.0 · reference-to-video · 2 images, 1 audio · 720p · 5s · 16:9 · audio on'), r.stdout);
  });

  test('the aspect, resolution and duration flags still apply in reference mode', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedance-2.0', '--res', '480p', '--duration', '8', '--aspect', '9:16', '--no-audio', ...imgs(1)]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(firstLine(r), 'seedance-2.0 · reference-to-video · 1 image · 480p · 8s · 9:16 · audio off');
  });
});

// ---------------------------------------------------------------------------------------------
describe('models --json', () => {
  const LIMITS = {
    'seedance-2.0-mini': { maxImages: 9, maxAudio: 3, audioAlone: false },
    'seedance-2.0-fast': { maxImages: 9, maxAudio: 3, audioAlone: false },
    'seedance-2.0': { maxImages: 9, maxAudio: 3, audioAlone: false },
    'seedance-2.5': { maxImages: 30, maxAudio: 10, audioAlone: true },
    'seedance-2.5-flash': { maxImages: 10, maxAudio: 5, audioAlone: true },
  };

  test('each video model lists reference-to-video and its reference limits', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const byId = Object.fromEntries(r.json.models.map((m) => [m.id, m]));
    for (const [id, limits] of Object.entries(LIMITS)) {
      assert.ok(byId[id].modes.includes('reference-to-video'), `${id} lists reference-to-video`);
      // The video limits and audio seconds, added with input videos, have their own test
      // (video-input-request.test.js).
      const { maxVideos, minVideoSeconds, maxVideoSeconds, maxAudioSeconds, ...imagesAndAudio } = byId[id].references;
      assert.deepEqual(imagesAndAudio, limits, id);
    }
  });

  test('the video models keep their other modes', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    for (const m of r.json.models.filter((x) => VIDEO_MODELS.includes(x.id))) {
      assert.ok(m.modes.includes('text-to-video') && m.modes.includes('image-to-video'), m.id);
    }
  });

  test('image models have no references entry and no reference mode', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    const images = r.json.models.filter((m) => !VIDEO_MODELS.includes(m.id));
    assert.ok(images.length > 0);
    for (const m of images) {
      assert.ok(!has(m, 'references'), m.id);
      assert.ok(!m.modes.includes('reference-to-video'), m.id);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('combinations that are refused before any request (exit 2)', () => {
  // [name, flags, parts of the message, a valid variant of the same request]
  const CASES = [
    ['--last-image without --image', ['--last-image', IMG('last')], ['--last-image', '--image'], ['--image', IMG('first'), '--last-image', IMG('last')]],
    ['--last-image given twice', ['--image', IMG('first'), '--last-image', IMG('a'), '--last-image', IMG('b')], ['--last-image'],
      ['--image', IMG('first'), '--last-image', IMG('a')]],
    ['--image with --ref-image', ['--image', IMG('first'), ...imgs(1)], ["can't be combined"], [...imgs(1)]],
    ['--image with --ref-audio', ['--image', IMG('first'), ...imgs(1), ...auds(1)], ["can't be combined"], [...imgs(1), ...auds(1)]],
    ['--last-image (with --image) and --ref-image', ['--image', IMG('first'), '--last-image', IMG('last'), ...imgs(1)], ["can't be combined"],
      ['--image', IMG('first'), '--last-image', IMG('last')]],
    ['--last-image (with --image) and --ref-audio', ['--image', IMG('first'), '--last-image', IMG('last'), ...imgs(1), ...auds(1)],
      ["can't be combined"], [...imgs(1), ...auds(1)]],
    ['reference audio with no reference image on seedance-2.0', [...auds(1)], ['reference audio', 'reference image'], [...imgs(1), ...auds(1)]],
  ];
  for (const [cmdName, argv] of Object.entries(COMMANDS)) {
    for (const [name, flags, parts, valid] of CASES) {
      test(`${cmdName}: ${name}`, async (t) => {
        const e = envFor(t, ALL);
        await accept(e, argv('seedance-2.0', ...valid));
        await refuse(e, argv('seedance-2.0', ...flags), parts);
      });
    }
  }

  for (const model of FAMILY_2_0) {
    test(`reference audio alone is refused on ${model} too`, async (t) => {
      const e = envFor(t);
      await refuse(e, COMMANDS.quote(model, ...auds(2)), ['reference audio', 'reference image']);
    });
  }

  test('--last-image with --ref-image and no --image is still refused', async (t) => {
    const e = envFor(t);
    await accept(e, COMMANDS.quote('seedance-2.0', ...imgs(1)));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--last-image', IMG('last'), ...imgs(1)));
  });

  test('--last-image alone with --ref-audio is still refused', async (t) => {
    const e = envFor(t);
    await accept(e, COMMANDS.quote('seedance-2.5', ...auds(1)));
    await refuse(e, COMMANDS.quote('seedance-2.5', '--last-image', IMG('last'), ...auds(1)), ['--last-image']);
  });
});

describe('the new flags on an image model are refused', () => {
  const FLAGS = [
    ['--last-image', ['--last-image', IMG('last')]],
    ['--ref-image', ['--ref-image', IMG('ref')]],
    ['--ref-audio', ['--ref-audio', AUD('ref')]],
  ];
  for (const [cmdName, argv] of Object.entries(COMMANDS)) {
    for (const [flag, flags] of FLAGS) {
      test(`${cmdName}: ${flag} on seedream-5.5`, async (t) => {
        const e = envFor(t, ALL);
        await accept(e, argv('seedream-5.5'));
        await refuse(e, argv('seedream-5.5', ...flags), [flag, 'video models']);
      });
    }
  }

  test('--last-image together with --image on an image model is refused for the last frame', async (t) => {
    const e = envFor(t);
    await refuse(e, COMMANDS.quote('seedream-5.5', '--image', IMG('a'), '--last-image', IMG('b')), ['--last-image', 'video models']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('how many references a model takes', () => {
  const LIMITS = [
    ...FAMILY_2_0.map((model) => ({ model, images: 9, audio: 3 })),
    { model: 'seedance-2.5', images: 30, audio: 10 },
    { model: 'seedance-2.5-flash', images: 10, audio: 5 },
  ];
  for (const { model, images, audio } of LIMITS) {
    test(`${model}: ${images} reference images pass and ${images + 1} are refused`, async (t) => {
      const e = envFor(t);
      const ok = await quote(e, model, ...imgs(images));
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      assert.equal(ok.json.params.refImages, images);
      assert.ok(ok.json.quotes.length > 0);
      for (const [cmdName, argv] of Object.entries(COMMANDS)) {
        await refuse(e, argv(model, ...imgs(images + 1)), [`at most ${images} reference images`]).catch((err) => {
          err.message = `${cmdName}: ${err.message}`;
          throw err;
        });
      }
    });

    test(`${model}: ${audio} reference audio files pass and ${audio + 1} are refused`, async (t) => {
      const e = envFor(t);
      const ok = await quote(e, model, ...imgs(1), ...auds(audio));
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      assert.equal(ok.json.params.refAudio, audio);
      for (const [cmdName, argv] of Object.entries(COMMANDS)) {
        await refuse(e, argv(model, ...imgs(1), ...auds(audio + 1)), [`at most ${audio} reference audio`]).catch((err) => {
          err.message = `${cmdName}: ${err.message}`;
          throw err;
        });
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('reference audio alone on the 2.5 family', () => {
  // The providers whose documentation says they take audio with no image.
  const TAKES_AUDIO_ALONE = { 'seedance-2.5': ['higgsfield', 'wavespeed'], 'seedance-2.5-flash': ['kie', 'wavespeed'] };

  for (const [model, allowed] of Object.entries(TAKES_AUDIO_ALONE)) {
    test(`${model}: only ${allowed.join(' and ')} are quoted; every other provider that carries it is unavailable and says why`, async (t) => {
      const e = envFor(t);
      const plain = await quote(e, model);
      const carriers = providersOf(plain);
      assert.ok(allowed.every((p) => carriers.includes(p)), `${allowed} carry ${model}`);
      assert.ok(carriers.length > allowed.length, 'at least one provider is left out');

      const r = await quote(e, model, ...auds(1));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(providersOf(r), allowed);
      assert.deepEqual(unavailableIds(r), carriers.filter((p) => !allowed.includes(p)).sort());
      for (const u of r.json.unavailable) assert.match(u.reason, /audio alone/, u.provider);
    });

    test(`${model}: adding a reference image brings every provider back`, async (t) => {
      const e = envFor(t);
      const carriers = providersOf(await quote(e, model));
      const r = await quote(e, model, ...imgs(1), ...auds(1));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(providersOf(r), carriers);
      assert.deepEqual(unavailableIds(r), []);
    });
  }

  test('the specific providers named by the documentation: kie, replicate and fal leave seedance-2.5; replicate and fal leave flash', async (t) => {
    const e = envFor(t);
    assert.deepEqual(unavailableIds(await quote(e, 'seedance-2.5', ...auds(1))), ['fal', 'kie', 'replicate']);
    assert.deepEqual(unavailableIds(await quote(e, 'seedance-2.5-flash', ...auds(1))), ['fal']);
  });

  test('the text output says why a provider is left out', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedance-2.5', ...auds(1)]);
    assert.equal(r.code, 0, r.stderr);
    const line = r.stdout.split('\n').find((l) => /\bkie\b/.test(l));
    assert.ok(line, r.stdout);
    assert.match(line, /audio alone/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('a prompt may only name inputs that were given', () => {
  const run = (e, prompt, ...flags) => e.run(['run', 'seedance-2.0', '--prompt', prompt, '--json', '--dry-run', '--provider', 'kie', ...flags]);

  test('@image3 with two reference images is refused and nothing is sent', async (t) => {
    const e = envFor(t, ['kie']);
    const ok = await run(e, '@image2 walks', ...imgs(2));
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const before = e.calls.length;
    const r = await run(e, '@image3 walks', ...imgs(2));
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.ok((r.error?.message ?? '').includes('@image3'), r.stdout + r.stderr);
    assert.equal(e.calls.length, before);
  });

  test('@audio2 with one audio file is refused', async (t) => {
    const e = envFor(t, ['kie']);
    const ok = await run(e, '@audio1 plays', ...imgs(1), ...auds(1));
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const before = e.calls.length;
    const r = await run(e, '@audio2 plays', ...imgs(1), ...auds(1));
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.ok((r.error?.message ?? '').includes('@audio2'), r.stdout + r.stderr);
    assert.equal(e.calls.length, before);
  });

  test('the other spellings count too: "@Image 3" and "[image3]" with two images', async (t) => {
    const e = envFor(t, ['kie']);
    for (const prompt of ['@Image 2 walks', '[image2] walks']) {
      assert.equal((await run(e, prompt, ...imgs(2))).code, 0, `${prompt} is fine with two images`);
    }
    for (const prompt of ['@Image 3 walks', '[image3] walks']) {
      const before = e.calls.length;
      const r = await run(e, prompt, ...imgs(2));
      assert.equal(r.code, 2, `${prompt}: ${r.stdout}${r.stderr}`);
      assert.equal(e.calls.length, before, prompt);
    }
  });

  test('an image name with no reference images at all is refused in reference mode (audio only given)', async (t) => {
    const e = envFor(t, ['kie']);
    const ok = await e.run(['run', 'seedance-2.5-flash', '--prompt', '@audio1 plays', '--json', '--dry-run', '--provider', 'kie', ...auds(1)]);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const r = await e.run(['run', 'seedance-2.5-flash', '--prompt', '@image1 walks', '--json', '--dry-run', '--provider', 'kie', ...auds(1)]);
    assert.equal(r.code, 2, r.stdout + r.stderr);
  });
});

// ---------------------------------------------------------------------------------------------
describe('requests without the new flags are described exactly as before', () => {
  test('text-to-video: its mode and none of the new parameters', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'text-to-video');
    for (const key of ['lastImage', 'refImages', 'refAudio', 'image']) assert.ok(!has(r.json.params, key), key);
    assert.deepEqual(r.json.unavailable ?? [], []);
    const text = await e.run(['quote', 'seedance-2.0']);
    assert.equal(firstLine(text), 'seedance-2.0 · text-to-video · 720p · 5s · 16:9 · audio on');
  });

  test('image-to-video with a first frame as a URL: no last frame, no reference counts', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0', '--image', IMG('first'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'image-to-video');
    assert.equal(r.json.params.image, true);
    for (const key of ['lastImage', 'refImages', 'refAudio']) assert.ok(!has(r.json.params, key), key);
    const text = await e.run(['quote', 'seedance-2.0', '--image', IMG('first')]);
    assert.equal(firstLine(text), 'seedance-2.0 · image-to-video · 720p · 5s · 16:9 · audio on');
  });

  test('a second --image on a video model is still refused', async (t) => {
    const e = envFor(t);
    await accept(e, COMMANDS.quote('seedance-2.0', '--image', IMG('a')));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--image', IMG('a'), '--image', IMG('b')));
  });
});
