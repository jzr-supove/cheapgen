// Input videos at the providers: what each one is sent for a reference video, a video to edit and a
// video to extend (endpoint, field names, order, what is left out, prompt names), which providers
// offer each mode, and which local files leave a provider out. Everything runs through the
// in-process CLI on the REAL data/ files with faked providers; nothing touches the network or
// spends credits. Dry runs show the request each provider would get.
//
// Choices these tests make:
// - A reference request with videos is compared, field for field, with the same provider's
//   text-to-video request for the same settings, plus the media arrays (as the reference tests for
//   images and audio do): the text-to-video fields, `duration` and `aspect_ratio` included.
// - An edit or extend request is compared as a whole: prompt, resolution, generate_audio, the video
//   field, `task` on fal, `duration` on an extend, and on Kie the entry's task type, the adaptive
//   ratio and (on an edit) duration -1. Nothing else is sent. The value of `duration` has the type
//   the provider's own text-to-video request gives it (a string on fal).
// - A provider that can't take a request is shown by `quote` in `unavailable` with a reason that
//   names the mode (it has to say "edit" or "extend"), or by exit 3 "unsupported" when pinned.
// - The size limits are tested with sizes that are over, or under, whether MB means 10^6 or 2^20
//   bytes: 105,000,000 bytes against 100 MB; 60,000,000 and 45,000,000 bytes in total against 50 MB.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT } from './helpers/harness.js';
import { placeholder, isUploadCall, quote, unavailableIds } from './helpers/image-edit.js';
import { VIDEO_MODELS, PAIRS, carriers, idOf, is25, REF_FIELDS, referenceUrl, nameForm, IMG, AUD, refImageFlags, refAudioFlags,
  dryOk, dryPrompt } from './helpers/video-inputs.js';
import { mp4Bytes, movBytes, writeVideo, writeLargeVideo } from './helpers/video-files.js';
import { realEnv, VID, refVideoFlags, REF_VIDEO_FIELD, videoName, writeClip, OFFERS, providersOf } from './helpers/video-providers.js';

const SETTINGS = {
  defaults: [],
  explicit: ['--res', '480p', '--duration', '4', '--aspect', '9:16', '--no-audio'],
};
const VIDEOS = [VID('c'), VID('a'), VID('b')];
const IMAGES = [IMG('ref-a'), IMG('ref-b')];
const AUDIOS = [AUD('voice-a')];

// ---------------------------------------------------------------------------------------------
// reference videos

describe('reference-to-video with videos: each provider\'s own field, in the order given, next to images and audio', () => {
  for (const { model, provider } of PAIRS) {
    test(`${model} on ${provider}`, async (t) => {
      const e = realEnv(t, [provider]);
      const { images, audio } = REF_FIELDS[provider];
      const videoField = REF_VIDEO_FIELD[provider];
      let extra = {};
      if (is25(model) && provider === 'fal') extra = { task: 'reference' };
      if (is25(model) && provider === 'kie') extra = { omni_reference_task_type: 'reference' };
      for (const [name, settings] of Object.entries(SETTINGS)) {
        const plain = await dryOk(e, model, provider, ...settings);

        const all = await dryOk(e, model, provider, ...settings, ...refVideoFlags(...VIDEOS), ...refImageFlags(...IMAGES),
          ...refAudioFlags(...AUDIOS));
        assert.equal(all.method, 'POST', name);
        assert.equal(all.url, referenceUrl(model, provider, plain.url), `${name}: endpoint`);
        assert.deepEqual(all.input, { ...plain.input, [videoField]: VIDEOS, [images]: IMAGES, [audio]: AUDIOS, ...extra },
          `${name}: the text-to-video fields plus the three arrays, the videos in the order given (not sorted)`);

        const only = await dryOk(e, model, provider, ...settings, ...refVideoFlags(VIDEOS[1]));
        assert.equal(only.url, referenceUrl(model, provider, plain.url), `${name}: videos alone use the reference endpoint`);
        assert.deepEqual(only.input, { ...plain.input, [videoField]: [VIDEOS[1]], ...extra },
          `${name}: one video, no empty image or audio array`);

        const withAudio = await dryOk(e, model, provider, ...settings, ...refVideoFlags(VIDEOS[0]), ...refAudioFlags(AUDIOS[0]));
        assert.deepEqual(withAudio.input, { ...plain.input, [videoField]: [VIDEOS[0]], [audio]: AUDIOS, ...extra },
          `${name}: audio next to a video, with no image`);
      }
    });
  }

  test('a request with no video never has a video field', async (t) => {
    for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
      const e = realEnv(t, [provider]);
      const { input } = await dryOk(e, 'seedance-2.0', provider, ...refImageFlags(IMAGES[0]));
      assert.ok(!(REF_VIDEO_FIELD[provider] in input), `${provider} sends no ${REF_VIDEO_FIELD[provider]} without a video`);
    }
  });

  test('local videos show as placeholders in a dry run, URLs as given, in the order given, and nothing is uploaded', async (t) => {
    for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
      const e = realEnv(t, [provider]);
      writeClip(e.cwd, 'first.mp4', 4);
      writeClip(e.cwd, 'second.mp4', 3);
      const { input } = await dryOk(e, 'seedance-2.0', provider, ...refVideoFlags('first.mp4', VIDEOS[1], 'second.mp4'));
      assert.deepEqual(input[REF_VIDEO_FIELD[provider]], [placeholder('first.mp4'), VIDEOS[1], placeholder('second.mp4')], provider);
      assert.equal(e.calls.filter(isUploadCall).length, 0, `${provider}: nothing uploaded`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// video edit and video extend

/** [provider, models, how the request looks at that provider]. */
const TARGETS = [
  { provider: 'kie', models: ['seedance-2.5-flash', 'seedance-2.5'], field: 'reference_video_urls', wrap: (u) => [u],
    url: () => 'https://api.kie.ai/api/v1/jobs/createTask',
    extra: { 'video-edit': { omni_reference_task_type: 'edit', aspect_ratio: 'adaptive', duration: -1 },
      'video-extend': { omni_reference_task_type: 'extend', aspect_ratio: 'adaptive' } } },
  { provider: 'wavespeed', models: VIDEO_MODELS, field: 'video', wrap: (u) => u,
    url: (model, mode) => `https://api.wavespeed.ai/api/v3/${idOf(model, 'wavespeed')}/${mode}` },
  { provider: 'fal', models: ['seedance-2.5-flash', 'seedance-2.5'], field: 'video_urls', wrap: (u) => [u],
    url: (model) => `https://queue.fal.run/${model === 'seedance-2.5' ? 'bytedance/seedance-2.5' : 'bytedance/seedance-2.5/flash'}/reference-to-video`,
    task: { 'video-edit': 'editing', 'video-extend': 'extension' } },
  { provider: 'higgsfield', models: ['seedance-2.5'], field: 'video_url', wrap: (u) => u,
    url: (model, mode) => `https://api.higgsfield.ai/bytedance/seedance-2.5/${mode}` },
];
const PAIRS_OF = TARGETS.flatMap((target) => target.models.map((model) => ({ model, target })));
const SOURCE = VID('source');

describe('video-edit: the provider\'s edit endpoint, the video field, and no length or shape of its own', () => {
  for (const { model, target } of PAIRS_OF) {
    const { provider } = target;
    test(`${model} on ${provider}`, async (t) => {
      const e = realEnv(t, [provider]);
      for (const [name, settings] of Object.entries({ defaults: [], explicit: ['--res', '480p', '--no-audio'] })) {
        const plain = await dryOk(e, model, provider, ...settings);
        const edit = await dryOk(e, model, provider, ...settings, '--edit-video', SOURCE, '--input-seconds', '8');
        assert.equal(edit.r.json.provider, provider, name);
        assert.equal(edit.method, 'POST', name);
        assert.equal(edit.url, target.url(model, 'video-edit'), `${name}: endpoint`);
        assert.deepEqual(edit.input, {
          prompt: PROMPT,
          resolution: plain.input.resolution,
          generate_audio: plain.input.generate_audio,
          [target.field]: target.wrap(SOURCE),
          ...(target.task ? { task: target.task['video-edit'] } : {}),
          ...target.extra?.['video-edit'],
        }, `${name}: only the prompt, resolution, audio setting, the video and the provider's edit fields`);
        if (name === 'explicit') {
          assert.equal(edit.input.resolution, '480p');
          assert.equal(edit.input.generate_audio, false);
        }
      }
    });
  }

  test('a local video to edit shows as a placeholder in a dry run, and nothing is uploaded', async (t) => {
    for (const { model, target } of PAIRS_OF.filter((p) => p.model === 'seedance-2.5')) {
      const e = realEnv(t, [target.provider]);
      writeClip(e.cwd, 'to-edit.mp4', 8);
      const { input } = await dryOk(e, model, target.provider, '--edit-video', 'to-edit.mp4');
      assert.deepEqual(input[target.field], target.wrap(placeholder('to-edit.mp4')), target.provider);
      assert.equal(e.calls.filter(isUploadCall).length, 0, `${target.provider}: nothing uploaded`);
    }
  });

  test('the prompt is sent as it is: @video1 is not a name to rewrite in an edit', async (t) => {
    for (const { target } of PAIRS_OF.filter((p) => p.model === 'seedance-2.5')) {
      const e = realEnv(t, [target.provider]);
      const prompt = 'turn @video1 into a watercolor, keep [Video1] and @Video 1 as written';
      const { input } = await dryPrompt(e, 'seedance-2.5', target.provider, prompt, '--edit-video', SOURCE, '--input-seconds', '8');
      assert.equal(input.prompt, prompt, target.provider);
    }
  });
});

describe('video-extend: the provider\'s extend endpoint, the video field, the new length, and no aspect ratio', () => {
  for (const { model, target } of PAIRS_OF) {
    const { provider } = target;
    test(`${model} on ${provider}`, async (t) => {
      const e = realEnv(t, [provider]);
      for (const [name, settings] of Object.entries({ defaults: ['--duration', '5'], explicit: ['--res', '480p', '--no-audio', '--duration', '7'] })) {
        const plain = await dryOk(e, model, provider, ...settings);
        const extend = await dryOk(e, model, provider, ...settings, '--extend-video', SOURCE, '--input-seconds', '10');
        assert.equal(extend.r.json.provider, provider, name);
        assert.equal(extend.url, target.url(model, 'video-extend'), `${name}: endpoint`);
        assert.deepEqual(extend.input, {
          prompt: PROMPT,
          resolution: plain.input.resolution,
          duration: plain.input.duration,
          generate_audio: plain.input.generate_audio,
          [target.field]: target.wrap(SOURCE),
          ...(target.task ? { task: target.task['video-extend'] } : {}),
          ...target.extra?.['video-extend'],
        }, `${name}: the prompt, resolution, the length of the new part, audio setting, the video and the provider's extend fields`);
        assert.equal(String(extend.input.duration), name === 'defaults' ? '5' : '7', `${name}: the duration is the one given`);
      }
    });
  }

  test('a local video to extend shows as a placeholder in a dry run, and nothing is uploaded', async (t) => {
    for (const { model, target } of PAIRS_OF.filter((p) => p.model === 'seedance-2.5')) {
      const e = realEnv(t, [target.provider]);
      writeClip(e.cwd, 'to-extend.mp4', 10);
      const { input } = await dryOk(e, model, target.provider, '--extend-video', 'to-extend.mp4', '--duration', '5');
      assert.deepEqual(input[target.field], target.wrap(placeholder('to-extend.mp4')), target.provider);
      assert.equal(e.calls.filter(isUploadCall).length, 0, `${target.provider}: nothing uploaded`);
    }
  });
});

describe('who offers which mode', () => {
  for (const model of VIDEO_MODELS) {
    test(`${model}: reference video on every provider that carries it`, async (t) => {
      const e = realEnv(t);
      const r = await quote(e, model, ...refVideoFlags(VID('a')));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, 'reference-to-video');
      assert.deepEqual(providersOf(r), OFFERS['reference-to-video'][model]);
      assert.deepEqual(unavailableIds(r), [], 'no provider that carries the model is left out');
      assert.deepEqual(providersOf(r), [...carriers(model), 'krea', 'openrouter'].sort());
    });

    test(`${model}: video edit and video extend only where offered`, async (t) => {
      const e = realEnv(t);
      const edit = await quote(e, model, '--edit-video', VID('a'), '--input-seconds', '8');
      assert.equal(edit.code, 0, edit.stdout + edit.stderr);
      assert.equal(edit.json.mode, 'video-edit');
      assert.deepEqual(providersOf(edit), OFFERS.edit[model], 'edit');
      const extend = await quote(e, model, '--extend-video', VID('a'), '--input-seconds', '8', '--duration', '5');
      assert.equal(extend.code, 0, extend.stdout + extend.stderr);
      assert.equal(extend.json.mode, 'video-extend');
      assert.deepEqual(providersOf(extend), OFFERS.extend[model], 'extend');
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Replicate never edits or extends

describe('Replicate is never a candidate for edit or extend', () => {
  const REPLICATE_MODELS = VIDEO_MODELS.filter((m) => carriers(m).includes('replicate'));
  const FLAGS = {
    'video-edit': ['--edit-video', VID('a'), '--input-seconds', '8'],
    'video-extend': ['--extend-video', VID('a'), '--input-seconds', '8', '--duration', '5'],
  };

  for (const model of REPLICATE_MODELS) {
    for (const [mode, flags] of Object.entries(FLAGS)) {
      test(`${model} ${mode}: quote leaves it out and lists the reason`, async (t) => {
        const e = realEnv(t);
        const r = await quote(e, model, ...flags);
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.equal(r.json.mode, mode);
        assert.ok(!providersOf(r).includes('replicate'), 'not among the quotes');
        const why = (r.json.unavailable ?? []).find((u) => u.provider === 'replicate');
        assert.ok(why, 'replicate is listed as unavailable');
        assert.match(why.reason, mode === 'video-edit' ? /edit/i : /extend/i, 'the reason names the mode');
        assert.notEqual(r.json.chosen, 'replicate');
      });

      test(`${model} ${mode}: pinned to Replicate it is exit 3 "unsupported" and nothing is sent`, async (t) => {
        const e = realEnv(t, ['replicate']);
        const r = await e.run(['run', model, '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'replicate', ...flags]);
        assert.equal(r.code, 3, r.stdout + r.stderr);
        assert.equal(r.error?.code, 'unsupported');
        assert.equal(e.calls.length, 0);
      });
    }
  }

  test('a reference video is still a Replicate request (the exclusion is only for edit and extend)', async (t) => {
    const e = realEnv(t, ['replicate']);
    const { url } = await dryOk(e, 'seedance-2.0', 'replicate', ...refVideoFlags(VID('a')));
    assert.match(url, /^https:\/\/api\.replicate\.com\/v1\/models\/bytedance\/seedance-2\.0\/predictions$/);
  });
});

// ---------------------------------------------------------------------------------------------
// prompt names

describe('@video1 is rewritten to each provider\'s form in reference-to-video', () => {
  const NAMED = 'a drone follows @video1 past @Video 2, then [video2] turns while @image1 smiles and @AUDIO1 plays';
  const FLAGS = [...refVideoFlags(VID('a'), VID('b')), ...refImageFlags(IMAGES[0]), ...refAudioFlags(AUDIOS[0])];
  const want = (provider) => `a drone follows ${videoName(provider, 1)} past ${videoName(provider, 2)}, then ${videoName(provider, 2)} turns `
    + `while ${nameForm(provider, 'image', 1)} smiles and ${nameForm(provider, 'audio', 1)} plays`;

  for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
    test(`${provider}: ${videoName(provider, 1)}`, async (t) => {
      const e = realEnv(t, [provider]);
      const { input } = await dryPrompt(e, 'seedance-2.0', provider, NAMED, ...FLAGS);
      assert.equal(input.prompt, want(provider));
    });
  }

  test('the spellings @video 1 and [Video1] are recognised too, and text that is not a name is left alone', async (t) => {
    const e = realEnv(t, ['wavespeed', 'replicate']);
    const prompt = 'a @VIDEO 1 and a [Video1] and me@videos.example, a plain @video and [video]';
    const flags = refVideoFlags(VID('a'));
    const w = await dryPrompt(e, 'seedance-2.0', 'wavespeed', prompt, ...flags);
    assert.equal(w.input.prompt, 'a @Video 1 and a @Video 1 and me@videos.example, a plain @video and [video]');
    const r = await dryPrompt(e, 'seedance-2.0', 'replicate', prompt, ...flags);
    assert.equal(r.input.prompt, 'a [Video1] and a [Video1] and me@videos.example, a plain @video and [video]');
  });

  test('a prompt that names no video is sent as it is', async (t) => {
    for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
      const e = realEnv(t, [provider]);
      const prompt = 'two friends laugh; a [clip] and a @movie1 stay as written';
      const { input } = await dryPrompt(e, 'seedance-2.0', provider, prompt, ...refVideoFlags(VID('a')));
      assert.equal(input.prompt, prompt, provider);
    }
  });

  test('a text-to-video prompt is never rewritten, even when it contains @video1', async (t) => {
    for (const provider of ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']) {
      const e = realEnv(t, [provider]);
      const prompt = 'the @video1 and [video2] and @Video 3';
      assert.equal((await dryPrompt(e, 'seedance-2.0', provider, prompt)).input.prompt, prompt, provider);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// provider limits on local files

describe('provider limits on local videos', () => {
  const mb = (n) => n * 1_000_000;

  describe('Higgsfield takes only MP4 uploads: a local MOV leaves it out, a URL does not', () => {
    for (const [name, model, flags, others] of [
      ['reference video', 'seedance-2.0', (f) => ['--ref-video', f], ['fal', 'kie', 'replicate', 'wavespeed']],
      ['reference video', 'seedance-2.5', (f) => ['--ref-video', f], ['fal', 'kie', 'replicate', 'wavespeed']],
      ['video edit', 'seedance-2.5', (f) => ['--edit-video', f], ['fal', 'kie', 'wavespeed']],
      ['video extend', 'seedance-2.5', (f) => ['--extend-video', f, '--duration', '5'], ['fal', 'kie', 'wavespeed']],
    ]) {
      test(`${model} ${name}`, async (t) => {
        const e = realEnv(t);
        writeVideo(e.cwd, 'clip.mov', movBytes({ seconds: 6 }));
        writeVideo(e.cwd, 'clip.mp4', mp4Bytes({ seconds: 6 }));
        writeVideo(e.cwd, 'disguised.mp4', movBytes({ seconds: 6 })); // a MOV under an .mp4 name

        const mov = await quote(e, model, ...flags('clip.mov'));
        assert.equal(mov.code, 0, mov.stdout + mov.stderr);
        assert.ok(!providersOf(mov).includes('higgsfield'), 'a local MOV is not a Higgsfield candidate');
        assert.ok(unavailableIds(mov).includes('higgsfield'), 'and Higgsfield is listed with a reason');
        assert.match(mov.json.unavailable.find((u) => u.provider === 'higgsfield').reason, /mov|mp4/i);
        for (const p of others) assert.ok(providersOf(mov).includes(p), `${p} still takes it`);

        const byBytes = await quote(e, model, ...flags('disguised.mp4'));
        assert.ok(unavailableIds(byBytes).includes('higgsfield'), 'the type comes from the bytes, not the name');

        const mp4 = await quote(e, model, ...flags('clip.mp4'));
        assert.ok(providersOf(mp4).includes('higgsfield'), 'a local MP4 is fine');
        assert.ok(!unavailableIds(mp4).includes('higgsfield'));

        const url = await quote(e, model, ...flags('https://media.cheapgen-test.example/in/clip.mov'));
        assert.ok(providersOf(url).includes('higgsfield'), 'a URL is passed on as it is, whatever its ending');
      });
    }

    test('pinned to Higgsfield, a local MOV is exit 3 "unsupported" and nothing is sent', async (t) => {
      const e = realEnv(t, ['higgsfield']);
      writeVideo(e.cwd, 'clip.mov', movBytes({ seconds: 6 }));
      const r = await e.run(['run', 'seedance-2.0', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'higgsfield',
        '--ref-video', 'clip.mov']);
      assert.equal(r.code, 3, r.stdout + r.stderr);
      assert.equal(r.error?.code, 'unsupported');
      assert.equal(e.calls.length, 0);
    });
  });

  describe('a local video over 100 MB leaves WaveSpeed and Replicate out', () => {
    for (const [name, model, flags, left] of [
      ['reference video', 'seedance-2.5', (f) => ['--ref-video', f], ['fal', 'higgsfield', 'kie', 'krea']], // Krea's upload takes 250 MB; OpenRouter has none
      ['video edit', 'seedance-2.5', (f) => ['--edit-video', f], ['fal', 'higgsfield', 'kie']],
      ['video extend', 'seedance-2.5', (f) => ['--extend-video', f, '--duration', '5'], ['fal', 'higgsfield', 'kie']],
    ]) {
      test(`${model} ${name}`, async (t) => {
        const e = realEnv(t);
        writeLargeVideo(e.cwd, 'big.mp4', mb(105), { seconds: 6 });
        writeLargeVideo(e.cwd, 'fits.mp4', mb(95), { seconds: 6 });

        const big = await quote(e, model, ...flags('big.mp4'));
        assert.equal(big.code, 0, big.stdout + big.stderr);
        assert.deepEqual(providersOf(big), left, 'only the providers whose upload takes it remain');
        for (const p of ['wavespeed', 'replicate'].filter((x) => carriers(model).includes(x))) {
          const why = big.json.unavailable.find((u) => u.provider === p);
          assert.ok(why, `${p} is listed as unavailable`);
          if (p === 'wavespeed') assert.match(why.reason, /100 ?MB/i, 'the reason names the limit');
        }

        const fits = await quote(e, model, ...flags('fits.mp4'));
        assert.ok(['wavespeed', ...(name === 'reference video' ? ['replicate'] : [])].every((p) => providersOf(fits).includes(p)),
          'under 100 MB they take it');
      });
    }

    test('a URL is never refused for its size, because its size is not known', async (t) => {
      const e = realEnv(t);
      const r = await quote(e, 'seedance-2.0', '--ref-video', VID('huge'), '--input-seconds', '6');
      assert.deepEqual(unavailableIds(r), []);
    });
  });

  describe('fal, 2.0 family: local reference videos over 50 MB in total leave fal out', () => {
    const writeSet = (e, sizes) => sizes.map((size, i) => writeLargeVideo(e.cwd, `part${i}.mp4`, mb(size), { seconds: 4 }));
    const flagsOf = (names) => names.flatMap((n) => ['--ref-video', n]);

    for (const model of ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0']) {
      test(model, async (t) => {
        const e = realEnv(t);
        const over = await quote(e, model, ...flagsOf(writeSet(e, [30, 30])));
        assert.equal(over.code, 0, over.stdout + over.stderr);
        assert.ok(!providersOf(over).includes('fal'), 'two videos of 30 MB: 60 MB in total');
        assert.ok(unavailableIds(over).includes('fal'));
        assert.match(over.json.unavailable.find((u) => u.provider === 'fal').reason, /50 ?MB/i);
        assert.ok(providersOf(over).includes('wavespeed'), 'others are not affected');

        const one = await quote(e, model, ...flagsOf(writeSet(e, [60])));
        assert.ok(!providersOf(one).includes('fal'), 'one video of 60 MB');

        const under = await quote(e, model, ...flagsOf(writeSet(e, [30, 15])));
        assert.ok(providersOf(under).includes('fal'), '45 MB in total is fine');
      });
    }

    test('only local videos count: a URL video next to local ones adds nothing', async (t) => {
      const e = realEnv(t);
      const names = writeSet(e, [30, 15]);
      const r = await quote(e, 'seedance-2.0', ...flagsOf(names), '--ref-video', VID('x'), '--input-seconds', '5');
      assert.ok(providersOf(r).includes('fal'));
    });

    test('the 2.5 family has no such limit on fal', async (t) => {
      const e = realEnv(t);
      const names = writeSet(e, [30, 30]);
      for (const model of ['seedance-2.5', 'seedance-2.5-flash']) {
        const r = await quote(e, model, ...flagsOf(names));
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.ok(providersOf(r).includes('fal'), model);
      }
    });
  });
});
