// Kie sells Seedance again: its provider entries, what it is sent in every mode, what it refuses and
// how local videos reach it. Specified in docs/features/kie-seedance-2-6/spec.md. Everything runs on
// the REAL data/models.json with faked providers; nothing touches the network or spends credits.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { supports } from '../src/providers/index.js';
import { createEnvironment, keysFor, PROMPT } from './helpers/harness.js';
import { submitCalls } from './helpers/providers.js';
import { runRoutes, uploadStarts, isUploadCall, placeholder, quote, unavailableIds } from './helpers/image-edit.js';
import { IMG, AUD, UP, captureUploads, refImageFlags, refAudioFlags, dryOk, dryPrompt } from './helpers/video-inputs.js';
import { mp4Bytes, movBytes, writeVideo, writeLargeVideo } from './helpers/video-files.js';
import { REAL_DATA_DIR, realCatalog, realEnv, VID, refVideoFlags, writeClip, providersOf } from './helpers/video-providers.js';
import { request } from './helpers/new-providers.js';
import { FAMILY_2_0, KIE_EDITS, KIE_MODELS, KIE_IDS } from './helpers/seedance.js';

const CREATE_TASK = 'https://api.kie.ai/api/v1/jobs/createTask';
const PIXELS = { min: 409_600, max: 927_408 };
const MODES_ALL = { 'text-to-video': '', 'image-to-video': '', 'reference-to-video': '', 'video-edit': '', 'video-extend': '' };
const REQUEST = {
  imageToVideoAspect: 'adaptive',
  referenceFields: { omni_reference_task_type: 'reference' },
  editFields: { omni_reference_task_type: 'edit', aspect_ratio: 'adaptive', duration: -1 },
  extendFields: { omni_reference_task_type: 'extend', aspect_ratio: 'adaptive' },
};
const small = { references: { maxVideoMB: 50, videoPixels: PIXELS } };
const taskBased = (references) => ({ modes: MODES_ALL, request: REQUEST, references });
const ENTRIES = {
  'seedance-2.0-mini': small,
  'seedance-2.0-fast': small,
  'seedance-2.0': small,
  'seedance-2.5-flash': taskBased({ audioAlone: true, videoPixels: PIXELS }),
  'seedance-2.5': taskBased({ videoPixels: PIXELS }),
  'seedance-2.6-flash': taskBased({ audioAlone: true }),
  'seedance-2.6': taskBased({ audioAlone: true }),
};
const is20 = (model) => FAMILY_2_0.includes(model);
const is26 = (model) => model.startsWith('seedance-2.6');
/** A second set of settings; the 2.6 models have no 480p. */
const explicit = (model) => ['--res', is26(model) ? '1080p' : '480p', '--duration', '7', '--no-audio'];

describe('data/models.json: Kie on the Seedance models', () => {
  for (const model of KIE_MODELS) {
    test(`${model}: Kie is listed first, with the entry the spec gives`, () => {
      const providers = realCatalog.models[model]?.providers;
      assert.ok(providers, `${model} is in the catalog`);
      assert.equal(Object.keys(providers)[0], 'kie');
      const draft = model === 'seedance-2.5'
        ? { draft: { days: 7, finishId: 'bytedance/seedance-2-5-draft', idField: 'draft_task_id' } } : {};
      assert.deepEqual(providers.kie, { id: KIE_IDS[model], ...ENTRIES[model], ...draft });
    });
  }
});

// ---------------------------------------------------------------------------------------------
// requests

describe('Kie text-to-video and image-to-video never carry a task type', () => {
  for (const model of KIE_MODELS) {
    test(model, async (t) => {
      const e = realEnv(t, ['kie']);
      const plain = await dryOk(e, model, 'kie');
      assert.equal(plain.method, 'POST');
      assert.equal(plain.url, CREATE_TASK);
      assert.deepEqual(plain.body, { model: KIE_IDS[model],
        input: { prompt: PROMPT, resolution: '720p', duration: 5, aspect_ratio: '16:9', generate_audio: true } });

      const frames = await dryOk(e, model, 'kie', '--image', IMG('first'), '--last-image', IMG('last'), '--aspect', '9:16');
      assert.deepEqual(frames.input, { ...plain.input, aspect_ratio: is20(model) ? '9:16' : 'adaptive',
        first_frame_url: IMG('first'), last_frame_url: IMG('last') });
    });
  }
});

describe('Kie reference-to-video with videos: reference_video_urls in order, next to images and audio', () => {
  const VIDEOS = [VID('c'), VID('a'), VID('b')];
  for (const model of KIE_MODELS) {
    test(model, async (t) => {
      const e = realEnv(t, ['kie']);
      const task = is20(model) ? {} : { omni_reference_task_type: 'reference' };
      for (const settings of [[], explicit(model)]) {
        const plain = await dryOk(e, model, 'kie', ...settings);
        const all = await dryOk(e, model, 'kie', ...settings, ...refVideoFlags(...VIDEOS), ...refImageFlags(IMG('ref')),
          ...refAudioFlags(AUD('voice')));
        assert.equal(all.url, CREATE_TASK);
        assert.equal(all.body.model, KIE_IDS[model]);
        assert.deepEqual(all.input, { ...plain.input, reference_video_urls: VIDEOS, reference_image_urls: [IMG('ref')],
          reference_audio_urls: [AUD('voice')], ...task });

        const only = await dryOk(e, model, 'kie', ...settings, ...refVideoFlags(VIDEOS[1]));
        assert.deepEqual(only.input, { ...plain.input, reference_video_urls: [VIDEOS[1]], ...task }, 'no empty list is sent');
      }
    });
  }

  test('a video named in the prompt is written the plain way, "@Video1"', async (t) => {
    const e = realEnv(t, ['kie']);
    const { input } = await dryPrompt(e, 'seedance-2.6', 'kie', 'she dances like [video1]', ...refVideoFlags(VID('a')));
    assert.equal(input.prompt, 'she dances like @Video1');
  });
});

describe('Kie edit and extend: the video as a one-item list, with the entry\'s task fields', () => {
  for (const model of KIE_EDITS) {
    test(model, async (t) => {
      const e = realEnv(t, ['kie']);
      const res = is26(model) ? '1080p' : '480p';
      for (const [settings, resolution, audio, seconds] of [[[], '720p', true, 5], [['--res', res, '--no-audio'], res, false, 7]]) {
        const base = { prompt: PROMPT, resolution, generate_audio: audio, reference_video_urls: [VID('source')] };

        const edit = await dryOk(e, model, 'kie', ...settings, '--edit-video', VID('source'), '--input-seconds', '8');
        assert.equal(edit.url, CREATE_TASK);
        assert.equal(edit.body.model, KIE_IDS[model]);
        assert.deepEqual(edit.input, { ...base, omni_reference_task_type: 'edit', aspect_ratio: 'adaptive', duration: -1 });

        const extend = await dryOk(e, model, 'kie', ...settings, '--duration', String(seconds),
          '--extend-video', VID('source'), '--input-seconds', '8');
        assert.equal(extend.body.model, KIE_IDS[model]);
        assert.deepEqual(extend.input, { ...base, omni_reference_task_type: 'extend', aspect_ratio: 'adaptive', duration: seconds });
      }
    });
  }

  test('a local video to edit or extend shows as a placeholder in a dry run, and nothing is uploaded', async (t) => {
    const e = realEnv(t, ['kie']);
    writeClip(e.cwd, 'src.mp4', 8);
    for (const flags of [['--edit-video', 'src.mp4'], ['--extend-video', 'src.mp4']]) {
      const { input } = await dryOk(e, 'seedance-2.5', 'kie', ...flags);
      assert.deepEqual(input.reference_video_urls, [placeholder('src.mp4')], flags[0]);
    }
    assert.equal(e.calls.filter(isUploadCall).length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// refusals

/** run --dry-run pinned to Kie, expected to be exit 3 "unsupported" with nothing sent. */
async function refusedByKie(e, model, flags, reason) {
  const before = e.calls.length;
  const r = await e.run(['run', model, '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'kie', ...flags]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.equal(r.error?.code, 'unsupported');
  assert.match(r.error.message, reason);
  assert.equal(e.calls.length, before, 'no request of any kind');
}

const reasonFor = (r, provider) => (r.json.unavailable ?? []).find((u) => u.provider === provider)?.reason;

describe('Kie does not edit or extend on the 2.0 models', () => {
  for (const model of FAMILY_2_0) {
    for (const [mode, flags] of [['video-edit', ['--edit-video', VID('a'), '--input-seconds', '8']],
      ['video-extend', ['--extend-video', VID('a'), '--input-seconds', '8', '--duration', '5']]]) {
      test(`${model} ${mode}`, async (t) => {
        const e = realEnv(t, ['kie']);
        const r = await quote(e, model, ...flags);
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.ok(!providersOf(r).includes('kie'));
        assert.match(reasonFor(r, 'kie') ?? '', new RegExp(mode), 'Kie is listed, with a reason that names the mode');
        await refusedByKie(e, model, flags, new RegExp(mode));
      });
    }
  }
});

describe('Kie takes no seed on any Seedance model', () => {
  for (const model of KIE_MODELS) {
    test(model, async (t) => {
      const e = realEnv(t, ['kie']);
      assert.equal(supports(realCatalog, 'kie', request(model)).ok, true, 'the same request without a seed is taken');
      const s = supports(realCatalog, 'kie', request(model, { seed: '7' }));
      assert.equal(s.ok, false);
      assert.match(s.reason, /^kie doesn't take --seed/);
      await refusedByKie(e, model, ['--seed', '7'], /--seed/);
    });
  }
});

describe('local input videos Kie can\'t take', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-kie-limits-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clip = (width, height) => writeVideo(dir, `${width}x${height}.mp4`, mp4Bytes({ seconds: 6, width, height }));
  const big = (bytes) => writeLargeVideo(dir, `${bytes}.mp4`, bytes, { seconds: 6 });
  const ref = (...files) => ({ 'ref-video': files });
  const SOURCE_FLAGS = {
    'video-edit': (file) => ({ 'edit-video': file, res: '720p', duration: undefined, aspect: undefined }),
    'video-extend': (file) => ({ 'extend-video': file, aspect: undefined }),
  };
  const check = (model, flags) => supports(realCatalog, 'kie', request(model, flags, dir));
  const accepts = (model, flags) => {
    const s = check(model, flags);
    assert.equal(s.ok, true, `${model} ${JSON.stringify(flags)}: ${s.reason}`);
  };
  const refuses = (model, flags, reason) => {
    const s = check(model, flags);
    assert.equal(s.ok, false, `${model} ${JSON.stringify(flags)}`);
    assert.equal(s.reason, reason);
  };

  describe('over 50 MB on the 2.0 models (1 MB = 1,000,000 bytes)', () => {
    for (const model of FAMILY_2_0) {
      test(model, () => {
        const reason = `kie takes input videos up to 50 MB each for ${model}`;
        accepts(model, ref(big(50_000_000)));
        refuses(model, ref(big(50_000_001)), reason);
        refuses(model, ref(clip(1280, 720), big(50_000_001)), reason);
      });
    }

    test('the limit is per video, not in total', () => {
      const a = big(30_000_000);
      const b = writeLargeVideo(dir, 'second.mp4', 30_000_000, { seconds: 6 });
      accepts('seedance-2.0', ref(a, b));
    });

    test('the 2.5 and 2.6 models have no such limit', () => {
      for (const model of KIE_EDITS) accepts(model, ref(big(60_000_000)));
    });
  });

  describe('outside 480p to 720p size on the 2.0 and 2.5 models', () => {
    const reason = (model, size) => `kie takes input videos of about 480p to 720p for ${model} (this one is ${size})`;
    for (const model of KIE_MODELS.filter((m) => !is26(m))) {
      test(`${model}: reference videos, both ends included`, () => {
        for (const [w, h] of [[640, 640], [854, 480], [1280, 720], [834, 1112]]) accepts(model, ref(clip(w, h)));
        for (const [w, h] of [[640, 639], [835, 1112], [1920, 1080]]) {
          refuses(model, ref(clip(w, h)), reason(model, `${w}×${h}`));
        }
        refuses(model, ref(clip(1280, 720), clip(1920, 1080)), reason(model, '1920×1080'));
      });
    }

    for (const model of ['seedance-2.5-flash', 'seedance-2.5']) {
      for (const [mode, flags] of Object.entries(SOURCE_FLAGS)) {
        test(`${model} ${mode}`, () => {
          accepts(model, flags(clip(1280, 720)));
          refuses(model, flags(clip(1920, 1080)), reason(model, '1920×1080'));
          refuses(model, flags(clip(640, 639)), reason(model, '640×639'));
        });
      }
    }

    for (const model of ['seedance-2.6', 'seedance-2.6-flash']) {
      test(`${model} takes the same files, for references, edits and extends`, () => {
        for (const file of [clip(1920, 1080), clip(640, 639), big(60_000_000)]) {
          accepts(model, ref(file));
          for (const flags of Object.values(SOURCE_FLAGS)) accepts(model, flags(file));
        }
      });
    }
  });

  test('a quote leaves Kie out with the reason, others keep it, and a pinned run sends nothing', async (t) => {
    const e = realEnv(t, ['kie']);
    writeClip(e.cwd, 'full-hd.mp4', 6, { width: 1920, height: 1080 });
    const flags = ['--edit-video', 'full-hd.mp4'];
    const r = await quote(e, 'seedance-2.5', ...flags);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(unavailableIds(r).filter((p) => p === 'kie'), ['kie']);
    // `unavailable` lists the provider beside its reason, so the reason doesn't repeat the name.
    assert.equal(reasonFor(r, 'kie'), 'takes input videos of about 480p to 720p for seedance-2.5 (this one is 1920×1080)');
    assert.ok(providersOf(r).includes('wavespeed'));
    await refusedByKie(e, 'seedance-2.5', flags, /480p to 720p/);
  });

  test('a URL is not fetched, so it is taken by every model in every mode Kie offers', async (t) => {
    const e = realEnv(t);
    for (const model of KIE_MODELS) {
      const modes = [refVideoFlags(VID('a')), ...(KIE_EDITS.includes(model)
        ? [['--edit-video', VID('a')], ['--extend-video', VID('a'), '--duration', '5']] : [])];
      for (const flags of modes) {
        const r = await quote(e, model, ...flags, '--input-seconds', '8');
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.ok(providersOf(r).includes('kie'), `${model} ${flags[0]}: ${reasonFor(r, 'kie')}`);
      }
    }
    assert.equal(e.calls.length, 0);
  });
});

describe('reference audio alone', () => {
  const alone = (model) => supports(realCatalog, 'kie', request(model, { 'ref-audio': [AUD('voice')] }));

  test('Kie takes it on seedance-2.5-flash and the 2.6 models', () => {
    for (const model of ['seedance-2.5-flash', 'seedance-2.6-flash', 'seedance-2.6']) assert.equal(alone(model).ok, true, `${model}: ${alone(model).reason}`);
  });

  test('not on seedance-2.5', () => {
    const s = alone('seedance-2.5');
    assert.equal(s.ok, false);
    assert.match(s.reason, /^kie .*reference audio alone/);
  });
});

// ---------------------------------------------------------------------------------------------
// uploads

describe('a run on Kie uploads local videos under .mp4 and .mov names and sends the uploaded addresses', () => {
  function setup(t, ups) {
    const e = createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor('kie'), routes: runRoutes(['kie'], { kie: ups }) });
    writeVideo(e.cwd, 'clip.mp4', mp4Bytes({ seconds: 6 }));
    writeVideo(e.cwd, 'clip.mov', movBytes({ seconds: 6 }));
    return e;
  }
  const submitted = (e) => {
    const calls = submitCalls(e.calls.filter((c) => !isUploadCall(c)), 'kie');
    assert.equal(calls.length, 1, 'Kie received one job');
    return calls[0].body;
  };
  const run = (e, model, ...flags) => e.run(['run', model, '--prompt', PROMPT, '--json', '--yes', '--provider', 'kie', ...flags]);
  const NAME = (ext) => new RegExp(`^[a-z0-9-]{16,}\\.${ext}$`);

  test('reference videos: a local MP4, a URL and a local MOV, in order', async (t) => {
    const ups = [UP(1, 'mp4'), UP(2, 'mov')];
    const e = setup(t, ups);
    const seen = captureUploads(e);
    const r = await run(e, 'seedance-2.0', ...refVideoFlags('clip.mp4', VID('given'), 'clip.mov'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(uploadStarts(e.calls).length, 2, 'the URL is not uploaded');
    assert.deepEqual(seen.map((u) => u.type), ['video/mp4', 'video/quicktime']);
    assert.match(seen[0].name, NAME('mp4'));
    assert.match(seen[1].name, NAME('mov'));
    assert.deepEqual(submitted(e).input.reference_video_urls, [ups[0], VID('given'), ups[1]]);
  });

  for (const flag of ['--edit-video', '--extend-video']) {
    for (const [file, ext] of [['clip.mp4', 'mp4'], ['clip.mov', 'mov']]) {
      test(`${flag} ${file}`, async (t) => {
        const up = UP(3, ext);
        const e = setup(t, [up]);
        const seen = captureUploads(e);
        const r = await run(e, 'seedance-2.6', flag, file);
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.equal(seen.length, 1);
        assert.match(seen[0].name, NAME(ext));
        const body = submitted(e);
        assert.equal(body.model, 'bytedance/seedance-2-6');
        assert.deepEqual(body.input.reference_video_urls, [up]);
      });
    }
  }
});
