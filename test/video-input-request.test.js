// Input videos on the Seedance models (--ref-video, --edit-video, --extend-video, --input-seconds):
// the mode a request gets, which combinations and counts are refused before anything is sent, the
// checks on local MP4 / MOV files, the total length of the input videos, prompt names, and what
// the one-line description and the parameters show. Everything runs through the CLI on the real
// model catalog with the frozen price snapshot (the same data the reference tests use: the real
// models.json, so a change to modes or limits is tested, and prices that a scheduled job cannot
// change), and a fake fetch that fails on any request that was not expected.
//
// Choices these tests make:
// - Only fields the CLI prints are tested: `quote --json` prints `mode` and `params` (the same
//   values the spend log gets: refVideos, inputSeconds, sourceVideo, duration); the one-line
//   description is the first line of the text output. `run --dry-run --json` prints the provider's
//   request, not the canonical one, so it is used here for what is decided before any provider
//   is asked: usage errors (exit 2). Its success needs a provider that takes the input videos,
//   so where a dry run is meant to be accepted the test allows exit 0 or exit 3 (no provider offers
//   the request) and fails on exit 2, which is what an unknown flag or a refused request gives.
// - The order of repeated --ref-video flags can only be seen in a provider's request body,
//   so it is tested with the providers. The spend-log half of the parameters check needs a real run, which
//   needs provider routes; the same params object is checked through `quote --json`.
// - Sizes of "200 MB": a file of 201 MiB is over under either reading (decimal or binary) and one
//   of 190,000,000 bytes is under both.
// - With --input-seconds the URL videos' total length is known, so the checks on a total length
//   (references over the model's total, an edit or extend input outside its range) use it.
// - The length of the `--input-seconds` plus local files is reported with one decimal.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createEnvironment } from './helpers/harness.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { DEFAULT_DATA_DIR } from '../src/catalog.js';
import {
  envFor, quote, VIDEO_MODELS, FAMILY_2_0, IMG, imgs, auds, COMMANDS, refuse, accept,
  videoBytes, mp4Bytes, movBytes, writeVideo, writeLargeVideo, NOT_A_VIDEO,
} from './helpers/video-files.js';
import { pngBytes } from './helpers/images.js';
import { wavBytes } from './helpers/audio.js';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const ALL = ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'];
const firstLine = (r) => r.stdout.split('\n')[0];
const VID = (n) => `https://media.cheapgen-test.example/in/clip${n}.mp4`;
const refVideos = (...inputs) => inputs.flatMap((x) => ['--ref-video', x]);
const FAMILY_2_5 = ['seedance-2.5', 'seedance-2.5-flash'];
const MAX_VIDEOS = { 'seedance-2.0-mini': 3, 'seedance-2.0-fast': 3, 'seedance-2.0': 3, 'seedance-2.5': 10, 'seedance-2.5-flash': 5 };

/** Writes an MP4 into the environment's working directory and returns its name. */
const clip = (e, name, opts) => writeVideo(e.cwd, name, mp4Bytes(opts));

/** Accepted by `quote` and, on a dry run, not refused as a usage error (see the note at the top). */
async function notRefused(e, argv) {
  const r = await e.run(argv);
  assert.ok([0, 3].includes(r.code), `expected exit 0 (or 3: no provider yet), got ${r.code}: ${r.stdout}${r.stderr}`);
  return r;
}

/**
 * `okFlags` is accepted by quote; `badFlags` is refused (exit 2, nothing sent, `parts` in the
 * message) by both quote and run --dry-run.
 */
async function acceptThenRefuse(e, model, okFlags, badFlags, parts = []) {
  await accept(e, COMMANDS.quote(model, ...okFlags));
  for (const [cmdName, argv] of Object.entries(COMMANDS)) {
    await refuse(e, argv(model, ...badFlags), parts).catch((err) => {
      err.message = `${cmdName}: ${err.message}`;
      throw err;
    });
  }
}

// ---------------------------------------------------------------------------------------------
describe('the mode comes from the flags', () => {
  for (const model of VIDEO_MODELS) {
    test(`${model}: --ref-video gives reference-to-video with the video count`, async (t) => {
      const e = envFor(t);
      const r = await quote(e, model, ...refVideos(VID(1)));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, 'reference-to-video');
      assert.equal(r.json.params.refVideos, 1);
    });

    test(`${model}: --ref-video on a dry run is accepted (it is not a usage error)`, async (t) => {
      const e = envFor(t, ALL);
      await notRefused(e, COMMANDS['run --dry-run'](model, ...refVideos(VID(1))));
    });

    test(`${model}: --edit-video gives video-edit and --extend-video gives video-extend`, async (t) => {
      const e = envFor(t);
      const edit = await quote(e, model, '--edit-video', VID(1));
      assert.equal(edit.code, 0, edit.stdout + edit.stderr);
      assert.equal(edit.json.mode, 'video-edit');
      const extend = await quote(e, model, '--extend-video', VID(1));
      assert.equal(extend.code, 0, extend.stdout + extend.stderr);
      assert.equal(extend.json.mode, 'video-extend');
    });
  }

  test('--ref-video can be repeated, and counts every video given', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0', ...refVideos(VID(1), VID(2), VID(3)));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.params.refVideos, 3);
  });

  test('videos next to reference images and reference audio: one mode, every count', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.5', ...refVideos(VID(1), VID(2)), ...imgs(2), ...auds(1));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'reference-to-video');
    assert.equal(r.json.params.refVideos, 2);
    assert.equal(r.json.params.refImages, 2);
    assert.equal(r.json.params.refAudio, 1);
  });

  test('a dry run takes the same combinations, a local video included', async (t) => {
    const e = envFor(t, ALL);
    clip(e, 'local.mp4', { seconds: 6 });
    await notRefused(e, COMMANDS['run --dry-run']('seedance-2.5', ...refVideos(VID(1), 'local.mp4'), ...imgs(1)));
    await notRefused(e, COMMANDS['run --dry-run']('seedance-2.5', '--edit-video', 'local.mp4'));
    await notRefused(e, COMMANDS['run --dry-run']('seedance-2.5', '--extend-video', VID(1)));
  });

  test('text-to-video and image-to-video keep their modes beside the new ones', async (t) => {
    const e = envFor(t);
    assert.equal((await quote(e, 'seedance-2.0')).json.mode, 'text-to-video');
    assert.equal((await quote(e, 'seedance-2.0', '--image', IMG('first'))).json.mode, 'image-to-video');
    assert.equal((await quote(e, 'seedance-2.0', '--ref-video', VID(1))).json.mode, 'reference-to-video');
  });
});

// ---------------------------------------------------------------------------------------------
describe('how many reference videos a model takes', () => {
  for (const [model, max] of Object.entries(MAX_VIDEOS)) {
    test(`${model}: ${max} pass and ${max + 1} are refused, with the limit in the message`, async (t) => {
      const e = envFor(t, ALL);
      const urls = (n) => Array.from({ length: n }, (_, i) => VID(i + 1));
      const ok = await quote(e, model, ...refVideos(...urls(max)));
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      assert.equal(ok.json.params.refVideos, max);
      for (const [cmdName, argv] of Object.entries(COMMANDS)) {
        const r = await refuse(e, argv(model, ...refVideos(...urls(max + 1))), ['reference video']).catch((err) => {
          err.message = `${cmdName}: ${err.message}`;
          throw err;
        });
        assert.match(r.error?.message ?? '', new RegExp(`\\b${max}\\b`), `${cmdName}: the message names the limit ${max}`);
      }
    });
  }

  test('the limit counts local and URL videos together', async (t) => {
    const e = envFor(t);
    clip(e, 'a.mp4', { seconds: 3 });
    clip(e, 'b.mp4', { seconds: 3 });
    await acceptThenRefuse(e, 'seedance-2.0', refVideos('a.mp4', 'b.mp4', VID(1)), refVideos('a.mp4', 'b.mp4', VID(1), VID(2)), ['reference video']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('combinations that are refused before any request (exit 2)', () => {
  const FIRST = IMG('first');
  const LAST = IMG('last');

  // [name, flags that are refused, a valid variant of the same request]
  const WITH_REF_VIDEO = [
    ['--ref-video with --image', [...refVideos(VID(1)), '--image', FIRST], refVideos(VID(1))],
    ['--ref-video with --image and --last-image', [...refVideos(VID(1)), '--image', FIRST, '--last-image', LAST], refVideos(VID(1))],
    ['--ref-video with --last-image and no --image', [...refVideos(VID(1)), '--last-image', LAST], refVideos(VID(1))],
    ['--ref-video, --ref-image and --image', [...refVideos(VID(1)), ...imgs(1), '--image', FIRST], [...refVideos(VID(1)), ...imgs(1)]],
    ['--ref-video, --ref-audio and --image', [...refVideos(VID(1)), ...auds(1), '--image', FIRST], [...refVideos(VID(1)), ...auds(1)]],
  ];
  for (const [name, bad, ok] of WITH_REF_VIDEO) {
    test(name, async (t) => {
      const e = envFor(t, ALL);
      await acceptThenRefuse(e, 'seedance-2.0', ok, bad);
    });
  }

  for (const flag of ['--edit-video', '--extend-video']) {
    const CASES = [
      [`${flag} with --image`, [flag, VID(1), '--image', FIRST]],
      [`${flag} with --image and --last-image`, [flag, VID(1), '--image', FIRST, '--last-image', LAST]],
      [`${flag} with --last-image and no --image`, [flag, VID(1), '--last-image', LAST]],
      [`${flag} with --ref-image`, [flag, VID(1), ...imgs(1)]],
      [`${flag} with --ref-audio`, [flag, VID(1), ...auds(1)]],
      [`${flag} with --ref-video`, [flag, VID(1), ...refVideos(VID(2))]],
      [`${flag} given twice`, [flag, VID(1), flag, VID(2)]],
    ];
    for (const [name, bad] of CASES) {
      test(name, async (t) => {
        const e = envFor(t, ALL);
        await acceptThenRefuse(e, 'seedance-2.0', [flag, VID(1)], bad);
      });
    }
  }

  test('--edit-video with --extend-video', async (t) => {
    const e = envFor(t, ALL);
    await acceptThenRefuse(e, 'seedance-2.0', ['--edit-video', VID(1)], ['--edit-video', VID(1), '--extend-video', VID(2)]);
    await refuse(e, COMMANDS.quote('seedance-2.0', '--extend-video', VID(2), '--edit-video', VID(1)));
  });

  test('the refusals hold on every video model', async (t) => {
    const e = envFor(t);
    for (const model of VIDEO_MODELS) {
      await acceptThenRefuse(e, model, ['--edit-video', VID(1)], ['--edit-video', VID(1), '--extend-video', VID(2)]);
      await acceptThenRefuse(e, model, refVideos(VID(1)), [...refVideos(VID(1)), '--image', IMG('first')]);
    }
  });
});

describe('the video flags on an image model are refused', () => {
  const FLAGS = [
    ['--ref-video', ['--ref-video', VID(1)]],
    ['--edit-video', ['--edit-video', VID(1)]],
    ['--extend-video', ['--extend-video', VID(1)]],
    ['--input-seconds', ['--input-seconds', '5']],
  ];
  for (const [flag, flags] of FLAGS) {
    test(`${flag} on seedream-5.5`, async (t) => {
      const e = envFor(t, ALL);
      await acceptThenRefuse(e, 'seedream-5.5', [], flags, [flag.split(' ')[0], 'video models']);
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('--duration and --aspect with an edit or an extension', () => {
  test('--duration with --edit-video is refused, with a number or auto', async (t) => {
    const e = envFor(t, ALL);
    await acceptThenRefuse(e, 'seedance-2.0', ['--edit-video', VID(1)], ['--edit-video', VID(1), '--duration', '5'], ['--duration']);
    await acceptThenRefuse(e, 'seedance-2.0', ['--edit-video', VID(1)], ['--edit-video', VID(1), '--duration', 'auto', '--allow-auto-duration'], ['--duration']);
  });

  test('--duration auto with --extend-video is refused, even with --allow-auto-duration', async (t) => {
    const e = envFor(t, ALL);
    const ok = ['--extend-video', VID(1), '--duration', '5'];
    await acceptThenRefuse(e, 'seedance-2.0', ok, ['--extend-video', VID(1), '--duration', 'auto', '--allow-auto-duration'], ['auto']);
    await acceptThenRefuse(e, 'seedance-2.0', ok, ['--extend-video', VID(1), '--duration', '-1', '--allow-auto-duration']);
  });

  for (const flag of ['--edit-video', '--extend-video']) {
    for (const aspect of ['16:9', '9:16']) {
      test(`--aspect ${aspect} with ${flag} is refused (even the default value)`, async (t) => {
        const e = envFor(t, ALL);
        await acceptThenRefuse(e, 'seedance-2.5', [flag, VID(1)], [flag, VID(1), '--aspect', aspect], ['--aspect']);
      });
    }
  }

  test('--aspect and --duration still work with reference videos, as in text-to-video', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedance-2.0', '--res', '480p', '--duration', '8', '--aspect', '9:16', ...refVideos(VID(1))]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(firstLine(r).split(' · ').slice(1, 2)[0], 'reference-to-video');
    assert.match(firstLine(r), / · 480p · 8s · 9:16 · audio on$/);
  });

  test('--res and --no-audio work with an edit and an extension', async (t) => {
    const e = envFor(t);
    const edit = await e.run(['quote', 'seedance-2.5', '--edit-video', VID(1), '--res', '480p', '--no-audio']);
    assert.equal(edit.code, 0, edit.stdout + edit.stderr);
    assert.match(firstLine(edit), /^seedance-2\.5 · video-edit · .* · 480p · audio off$/);
    const extend = await e.run(['quote', 'seedance-2.5', '--extend-video', VID(1), '--res', '1080p', '--no-audio']);
    assert.equal(extend.code, 0, extend.stdout + extend.stderr);
    assert.match(firstLine(extend), /^seedance-2\.5 · video-extend · .* · 1080p · .*audio off$/);
  });
});

describe('--duration with --extend-video is the length of the new part', () => {
  for (const duration of [4, 5, 9, 15]) {
    test(`--duration ${duration} is carried as duration ${duration}`, async (t) => {
      const e = envFor(t);
      const r = await quote(e, 'seedance-2.0', '--extend-video', VID(1), '--duration', String(duration));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, 'video-extend');
      assert.equal(r.json.params.duration, duration);
    });
  }

  // The model's durations: 4 to 15 on the 2.0 family, 4 to 30 on the 2.5 family.
  const RANGES = [
    ...FAMILY_2_0.map((model) => ({ model, below: 3, above: 16, top: 15 })),
    ...FAMILY_2_5.map((model) => ({ model, below: 3, above: 31, top: 30 })),
  ];
  for (const { model, below, above, top } of RANGES) {
    test(`${model}: ${top} s is accepted, ${below} s and ${above} s are refused`, async (t) => {
      const e = envFor(t, ALL);
      const ok = ['--extend-video', VID(1), '--duration', String(top)];
      assert.equal((await accept(e, COMMANDS.quote(model, ...ok))).json.params.duration, top);
      for (const bad of [below, above]) {
        await acceptThenRefuse(e, model, ok, ['--extend-video', VID(1), '--duration', String(bad)], [String(bad)]);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('local video files: what is a readable MP4 or MOV', () => {
  const USES = [['--ref-video', 'a reference video'], ['--edit-video', 'an edit input'], ['--extend-video', 'an extend input']];

  // [name, how to write the file (returns its name; null: leave it missing)]
  const UNREADABLE = [
    ['a file that does not exist', () => 'missing.mp4'],
    ['text named .mp4', (e) => writeVideo(e.cwd, 'notes.mp4', NOT_A_VIDEO)],
    ['a PNG named .mp4', (e) => writeVideo(e.cwd, 'pic.mp4', pngBytes(1280, 720))],
    ['a WAV named .mov', (e) => writeVideo(e.cwd, 'sound.mov', wavBytes(5))],
    ['an empty file named .mp4', (e) => writeVideo(e.cwd, 'empty.mp4', Buffer.alloc(0))],
    ['an MP4 with only an audio track', (e) => writeVideo(e.cwd, 'audio.mp4', videoBytes({ video: false, audioTrack: 'first' }))],
    ['an MP4 cut off before its moov box', (e) => writeVideo(e.cwd, 'cut.mp4', mp4Bytes({ mdat: 'none' }).subarray(0, 28))],
  ];
  const READABLE = [
    ['an MP4', (e) => writeVideo(e.cwd, 'a.mp4', mp4Bytes())],
    ['a MOV', (e) => writeVideo(e.cwd, 'a.mov', movBytes())],
    ['a MOV named .mp4 (the type comes from the bytes)', (e) => writeVideo(e.cwd, 'is-a-mov.mp4', movBytes())],
    ['an MP4 named .bin', (e) => writeVideo(e.cwd, 'clip.bin', mp4Bytes())],
    ['an MP4 with an audio track before the video track', (e) => writeVideo(e.cwd, 'a.mp4', mp4Bytes({ audioTrack: 'first' }))],
    ['an MP4 whose moov box comes after the media data', (e) => writeVideo(e.cwd, 'a.mp4', mp4Bytes({ mdat: 'before' }))],
  ];

  for (const [flag, use] of USES) {
    describe(`${flag}`, () => {
      for (const [name, make] of UNREADABLE) {
        test(`refused: ${name}`, async (t) => {
          const e = envFor(t, ALL);
          clip(e, 'control.mp4');
          const file = make(e);
          await acceptThenRefuse(e, 'seedance-2.0', [flag, 'control.mp4'], [flag, file], [flag]);
        });
      }
      for (const [name, make] of READABLE) {
        test(`accepted: ${name}`, async (t) => {
          const e = envFor(t);
          const file = make(e);
          const r = await accept(e, COMMANDS.quote('seedance-2.0', flag, file));
          assert.notEqual(r.json.mode, 'text-to-video');
        });
      }

      test(`refused: a side under 300 pixels, wide or tall, and over 6000 pixels`, async (t) => {
        const e = envFor(t, ALL);
        clip(e, 'ok.mp4', { width: 1280, height: 720 });
        const narrow = clip(e, 'narrow.mp4', { width: 1280, height: 299 });
        const thin = clip(e, 'thin.mp4', { width: 299, height: 720 });
        const wide = clip(e, 'wide.mp4', { width: 6001, height: 3000 });
        const tall = clip(e, 'tall.mp4', { width: 1280, height: 6001 });
        for (const file of [narrow, thin]) await acceptThenRefuse(e, 'seedance-2.0', [flag, 'ok.mp4'], [flag, file], [flag, '300']);
        for (const file of [wide, tall]) await acceptThenRefuse(e, 'seedance-2.0', [flag, 'ok.mp4'], [flag, file], [flag, '6000']);
      });

      test(`accepted: the smallest and largest sides allowed, and a portrait video`, async (t) => {
        const e = envFor(t);
        for (const [name, width, height] of [['min.mp4', 300, 300], ['max.mp4', 6000, 3000], ['portrait.mp4', 720, 1280]]) {
          clip(e, name, { width, height });
          await accept(e, COMMANDS.quote('seedance-2.0', flag, name));
        }
      });

      test(`a file over 200 MB is refused (a 201 MiB file with a valid header), one of 190,000,000 bytes is not`, async (t) => {
        const e = envFor(t, ALL);
        writeLargeVideo(e.cwd, 'under.mp4', 190_000_000, { seconds: 6 });
        writeLargeVideo(e.cwd, 'over.mp4', 201 * 1024 * 1024, { seconds: 6 });
        await acceptThenRefuse(e, 'seedance-2.0', [flag, 'under.mp4'], [flag, 'over.mp4'], [flag, '200']);
      });

      test(`a URL is never fetched or measured: ${use} can be any https address`, async (t) => {
        const e = envFor(t);
        await accept(e, COMMANDS.quote('seedance-2.0', flag, 'https://example.com/no-extension'));
        assert.equal(e.calls.length, 0, 'nothing is fetched');
      });
    });
  }

  test('a bad video after good ones still refuses the whole request', async (t) => {
    const e = envFor(t);
    clip(e, 'good.mp4');
    writeVideo(e.cwd, 'bad.mp4', NOT_A_VIDEO);
    await acceptThenRefuse(e, 'seedance-2.0', refVideos('good.mp4', VID(1)), refVideos('good.mp4', VID(1), 'bad.mp4'), ['--ref-video']);
  });

  test('an absolute path works like a relative one', async (t) => {
    const e = envFor(t);
    clip(e, 'abs.mp4', { width: 299, height: 720 });
    const abs = `${e.cwd}/abs.mp4`;
    await refuse(e, COMMANDS.quote('seedance-2.0', '--ref-video', abs), ['--ref-video', '300']);
  });

  test('the checks apply to every video model', async (t) => {
    const e = envFor(t);
    clip(e, 'ok.mp4');
    clip(e, 'thin.mp4', { width: 299, height: 720 });
    writeVideo(e.cwd, 'notes.mp4', NOT_A_VIDEO);
    for (const model of VIDEO_MODELS) {
      await accept(e, COMMANDS.quote(model, '--ref-video', 'ok.mp4'));
      await refuse(e, COMMANDS.quote(model, '--ref-video', 'thin.mp4'), ['300']);
      await refuse(e, COMMANDS.quote(model, '--ref-video', 'notes.mp4'));
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('local video files: length', () => {
  // Seconds each video may last, per use and family. The files are 0.5 s short of the
  // minimum, at the minimum, at the maximum and 1 s over, so a boundary that is off by one fails.
  const LIMITS = [
    ...FAMILY_2_0.map((model) => ({ model, use: '--ref-video', min: 2, max: 15 })),
    ...FAMILY_2_0.map((model) => ({ model, use: '--edit-video', min: 2, max: 15 })),
    ...FAMILY_2_0.map((model) => ({ model, use: '--extend-video', min: 2, max: 15 })),
    ...FAMILY_2_5.map((model) => ({ model, use: '--ref-video', min: 2, max: 30 })),
    ...FAMILY_2_5.map((model) => ({ model, use: '--edit-video', min: 4, max: 30 })),
    ...FAMILY_2_5.map((model) => ({ model, use: '--extend-video', min: 2, max: 30 })),
  ];
  for (const { model, use, min, max } of LIMITS) {
    test(`${model} ${use}: ${min} to ${max} seconds each`, async (t) => {
      const e = envFor(t, ALL);
      clip(e, 'min.mp4', { seconds: min });
      clip(e, 'max.mp4', { seconds: max });
      clip(e, 'short.mp4', { seconds: min - 0.5 });
      clip(e, 'long.mp4', { seconds: max + 1 });
      await accept(e, COMMANDS.quote(model, use, 'min.mp4'));
      await accept(e, COMMANDS.quote(model, use, 'max.mp4'));
      await acceptThenRefuse(e, model, [use, 'min.mp4'], [use, 'short.mp4'], [use]);
      await acceptThenRefuse(e, model, [use, 'max.mp4'], [use, 'long.mp4'], [use]);
    });
  }

  test('the same clip passes as an extend input and fails as an edit input on the 2.5 models (3 s)', async (t) => {
    const e = envFor(t);
    clip(e, 'three.mp4', { seconds: 3 });
    for (const model of FAMILY_2_5) {
      await accept(e, COMMANDS.quote(model, '--extend-video', 'three.mp4'));
      await accept(e, COMMANDS.quote(model, '--ref-video', 'three.mp4'));
      await refuse(e, COMMANDS.quote(model, '--edit-video', 'three.mp4'), ['--edit-video']);
    }
    await accept(e, COMMANDS.quote('seedance-2.0', '--edit-video', 'three.mp4'));
  });

  test('the length is read from the header whatever its clock: 600 ticks per second and 90000', async (t) => {
    const e = envFor(t);
    writeVideo(e.cwd, 'ok.mov', movBytes({ timescale: 600, duration: 3600 })); // 6 s
    writeVideo(e.cwd, 'over.mp4', mp4Bytes({ timescale: 90000, duration: 16 * 90000 })); // 16 s
    await accept(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'ok.mov'));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'over.mp4'), ['--ref-video']);
  });

  test('0.2 seconds of slack at both ends, as for audio', async (t) => {
    const e = envFor(t);
    clip(e, 'a.mp4', { seconds: 15.1 });
    clip(e, 'b.mp4', { seconds: 1.9 });
    clip(e, 'c.mp4', { seconds: 15.5 });
    clip(e, 'd.mp4', { seconds: 1.5 });
    await accept(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'a.mp4'));
    await accept(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'b.mp4'));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'c.mp4'));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--ref-video', 'd.mp4'));
  });

  // Reference videos together: 15 s on the 2.0 family, 30 s on the 2.5 family.
  const TOTALS = [
    ...FAMILY_2_0.map((model) => ({ model, ok: [7, 7], bad: [8.5, 8.5], total: 15 })),
    ...FAMILY_2_5.map((model) => ({ model, ok: [14, 14], bad: [16, 16], total: 30 })),
  ];
  for (const { model, ok, bad, total } of TOTALS) {
    test(`${model}: two reference videos of ${ok.join(' and ')} s pass, two of ${bad.join(' and ')} s (over ${total} s in total) are refused`, async (t) => {
      const e = envFor(t, ALL);
      ok.forEach((seconds, i) => clip(e, `ok${i}.mp4`, { seconds }));
      bad.forEach((seconds, i) => clip(e, `bad${i}.mp4`, { seconds }));
      await acceptThenRefuse(e, model, refVideos('ok0.mp4', 'ok1.mp4'), refVideos('bad0.mp4', 'bad1.mp4'), ['--ref-video']);
    });
  }

  test('the total counts only reference videos: an edit or extend input has its own range', async (t) => {
    const e = envFor(t);
    clip(e, 'long.mp4', { seconds: 14 });
    await accept(e, COMMANDS.quote('seedance-2.0', '--edit-video', 'long.mp4'));
    await accept(e, COMMANDS.quote('seedance-2.0', '--extend-video', 'long.mp4'));
  });
});

// ---------------------------------------------------------------------------------------------
describe('--input-seconds and the total length of the input videos', () => {
  const IN_SECONDS = (r) => r.json.params.inputSeconds;

  test('--input-seconds with no video is refused, and so is it beside only a first frame or only references of another kind', async (t) => {
    const e = envFor(t, ALL);
    await accept(e, COMMANDS.quote('seedance-2.0', ...refVideos(VID(1)), '--input-seconds', '5'));
    await acceptThenRefuse(e, 'seedance-2.0', [], ['--input-seconds', '5'], ['--input-seconds']);
    await acceptThenRefuse(e, 'seedance-2.0', ['--image', IMG('first')], ['--image', IMG('first'), '--input-seconds', '5'], ['--input-seconds']);
    await acceptThenRefuse(e, 'seedance-2.0', imgs(1), [...imgs(1), '--input-seconds', '5'], ['--input-seconds']);
  });

  test('--input-seconds with only local videos is refused (it is for videos given as URLs)', async (t) => {
    const e = envFor(t, ALL);
    clip(e, 'a.mp4', { seconds: 6 });
    await acceptThenRefuse(e, 'seedance-2.0', ['--ref-video', 'a.mp4'], ['--ref-video', 'a.mp4', '--input-seconds', '5'], ['--input-seconds']);
    await refuse(e, COMMANDS.quote('seedance-2.5', '--edit-video', 'a.mp4', '--input-seconds', '5'), ['--input-seconds']);
  });

  for (const bad of ['0', '-3', 'abc', '', 'NaN']) {
    test(`--input-seconds=${JSON.stringify(bad)} is refused even with a URL video`, async (t) => {
      const e = envFor(t, ALL);
      await acceptThenRefuse(e, 'seedance-2.0', [...refVideos(VID(1)), '--input-seconds', '5'], [...refVideos(VID(1)), `--input-seconds=${bad}`], ['--input-seconds']);
    });
  }

  test('with a URL video, inputSeconds is the number given (decimals allowed)', async (t) => {
    const e = envFor(t);
    for (const [given, expected] of [['5', 5], ['2.5', 2.5], ['12', 12]]) {
      const r = await quote(e, 'seedance-2.0', ...refVideos(VID(1)), '--input-seconds', given);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(IN_SECONDS(r), expected, `--input-seconds ${given}`);
    }
  });

  test('--input-seconds adds to the measured length of the local videos', async (t) => {
    const e = envFor(t);
    clip(e, 'six.mp4', { seconds: 6 });
    const r = await quote(e, 'seedance-2.5', ...refVideos(VID(1), 'six.mp4'), '--input-seconds', '3.5');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(IN_SECONDS(r), 9.5);
    const other = await quote(e, 'seedance-2.5', ...refVideos(VID(1), 'six.mp4'), '--input-seconds', '10');
    assert.equal(IN_SECONDS(other), 16);
  });

  test('local videos alone: inputSeconds is their measured total, in every mode', async (t) => {
    const e = envFor(t);
    clip(e, 'six.mp4', { seconds: 6 });
    clip(e, 'four.mp4', { seconds: 4.5 });
    assert.equal(IN_SECONDS(await quote(e, 'seedance-2.5', ...refVideos('six.mp4', 'four.mp4'))), 10.5);
    assert.equal(IN_SECONDS(await quote(e, 'seedance-2.5', '--edit-video', 'six.mp4')), 6);
    assert.equal(IN_SECONDS(await quote(e, 'seedance-2.5', '--extend-video', 'four.mp4')), 4.5);
  });

  test('a URL video without --input-seconds: inputSeconds is null and nothing about its length is checked', async (t) => {
    const e = envFor(t);
    for (const flags of [refVideos(VID(1)), refVideos(VID(1), VID(2), VID(3)), ['--edit-video', VID(1)], ['--extend-video', VID(1)]]) {
      const r = await quote(e, 'seedance-2.0', ...flags);
      assert.equal(r.code, 0, `${flags.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.equal(IN_SECONDS(r), null, flags.join(' '));
    }
  });

  test('a URL video beside local ones with no --input-seconds: the total is unknown (null), and the local ones are still checked', async (t) => {
    const e = envFor(t);
    clip(e, 'six.mp4', { seconds: 6 });
    clip(e, 'tiny.mp4', { seconds: 1 });
    const r = await quote(e, 'seedance-2.0', ...refVideos(VID(1), 'six.mp4'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(IN_SECONDS(r), null);
    await refuse(e, COMMANDS.quote('seedance-2.0', ...refVideos(VID(1), 'tiny.mp4')), ['--ref-video']);
  });

  test('the length given with --input-seconds is held to the model\'s total, 15 s on the 2.0 family and 30 s on the 2.5 family', async (t) => {
    const e = envFor(t, ALL);
    clip(e, 'six.mp4', { seconds: 6 });
    await acceptThenRefuse(e, 'seedance-2.0', [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '8'],
      [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '10'], ['--ref-video']);
    await acceptThenRefuse(e, 'seedance-2.5', [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '24'],
      [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '25'], ['--ref-video']);
  });

  test('the length given with --input-seconds for an edit or extend URL is held to that mode\'s range', async (t) => {
    const e = envFor(t, ALL);
    // edit: 4 to 30 s on the 2.5 family, 2 to 15 s on the 2.0 family; extend: 2 to 30 s and 2 to 15 s
    await acceptThenRefuse(e, 'seedance-2.5', ['--edit-video', VID(1), '--input-seconds', '4'], ['--edit-video', VID(1), '--input-seconds', '3'], ['--edit-video']);
    await accept(e, COMMANDS.quote('seedance-2.0', '--edit-video', VID(1), '--input-seconds', '3'));
    await acceptThenRefuse(e, 'seedance-2.0', ['--extend-video', VID(1), '--input-seconds', '15'], ['--extend-video', VID(1), '--input-seconds', '40'], ['--extend-video']);
    await acceptThenRefuse(e, 'seedance-2.5', ['--extend-video', VID(1), '--input-seconds', '30'], ['--extend-video', VID(1), '--input-seconds', '40'], ['--extend-video']);
  });

  test('an edit takes its duration from the input: its length rounded up to whole seconds, null when unknown', async (t) => {
    const e = envFor(t);
    clip(e, 'eight.mp4', { seconds: 8 });
    clip(e, 'fraction.mp4', { seconds: 8.2 });
    const exact = await quote(e, 'seedance-2.5', '--edit-video', 'eight.mp4');
    assert.equal(exact.json.params.duration, 8);
    const fraction = await quote(e, 'seedance-2.5', '--edit-video', 'fraction.mp4');
    assert.equal(fraction.json.params.duration, 9);
    const given = await quote(e, 'seedance-2.5', '--edit-video', VID(1), '--input-seconds', '6.5');
    assert.equal(given.json.params.duration, 7);
    const unknown = await quote(e, 'seedance-2.5', '--edit-video', VID(1));
    assert.equal(unknown.code, 0, unknown.stdout + unknown.stderr);
    assert.equal(unknown.json.params.duration, null);
  });

  test('an edit input a little over the model\'s longest video (within the slack) gives the longest video, not one more second', async (t) => {
    const e = envFor(t);
    clip(e, 'over.mp4', { seconds: 15.1 });
    const local = await quote(e, 'seedance-2.0', '--edit-video', 'over.mp4');
    assert.equal(local.code, 0, local.stdout + local.stderr);
    assert.equal(local.json.params.duration, 15);
    const given = await quote(e, 'seedance-2.0', '--edit-video', VID(1), '--input-seconds', '15.1');
    assert.equal(given.code, 0, given.stdout + given.stderr);
    assert.equal(given.json.params.duration, 15);
  });

  test('--input-seconds for URL reference videos is held to the shortest reference video (2 s) for each URL', async (t) => {
    const e = envFor(t, ALL);
    clip(e, 'six.mp4', { seconds: 6 });
    // one URL: at least 2 s
    await acceptThenRefuse(e, 'seedance-2.0', [...refVideos(VID(1)), '--input-seconds', '2'],
      [...refVideos(VID(1)), '--input-seconds', '0.5'], ['--input-seconds']);
    // two URLs: at least 4 s between them
    await acceptThenRefuse(e, 'seedance-2.5', [...refVideos(VID(1), VID(2)), '--input-seconds', '4'],
      [...refVideos(VID(1), VID(2)), '--input-seconds', '3'], ['--input-seconds']);
    // a local file's measured length doesn't count towards the URLs' minimum
    await acceptThenRefuse(e, 'seedance-2.5', [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '2'],
      [...refVideos(VID(1), 'six.mp4'), '--input-seconds', '1'], ['--input-seconds']);
  });
});

describe('models --json shows the input-video limits', () => {
  test('reference video and audio lengths, and the edit and extend ranges', async (t) => {
    const e = createEnvironment(t, { dataDir: DEFAULT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const byId = Object.fromEntries(r.json.models.map((m) => [m.id, m]));
    const s20 = byId['seedance-2.0'];
    assert.equal(s20.references.maxVideos, 3);
    assert.equal(s20.references.minVideoSeconds, 2);
    assert.equal(s20.references.maxVideoSeconds, 15);
    assert.equal(s20.references.maxAudioSeconds, 15);
    assert.deepEqual(s20.videoInput, { editSeconds: { min: 2, max: 15 }, extendSeconds: { min: 2, max: 15 } });
    assert.deepEqual(byId['seedance-2.5'].videoInput.editSeconds, { min: 4, max: 30 });
    assert.equal(has(byId['flux-2-pro'], 'videoInput'), false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('reference audio next to a reference video', () => {
  for (const model of FAMILY_2_0) {
    test(`${model}: reference audio with only a reference video (no image) is accepted`, async (t) => {
      const e = envFor(t);
      const r = await quote(e, model, ...refVideos(VID(1)), ...auds(1));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, 'reference-to-video');
      assert.equal(r.json.params.refImages, 0);
      assert.equal(r.json.params.refAudio, 1);
      assert.equal(r.json.params.refVideos, 1);
    });

    test(`${model}: reference audio alone is still refused, and a dry run accepts it with a video`, async (t) => {
      const e = envFor(t, ALL);
      await refuse(e, COMMANDS.quote(model, ...auds(1)), ['reference audio']);
      await notRefused(e, COMMANDS['run --dry-run'](model, ...refVideos(VID(1)), ...auds(1)));
    });
  }

  test('the limit on audio files holds beside a video: 3 pass and 4 are refused on the 2.0 family', async (t) => {
    const e = envFor(t);
    await acceptThenRefuse(e, 'seedance-2.0', [...refVideos(VID(1)), ...auds(3)], [...refVideos(VID(1)), ...auds(4)], ['reference audio']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('naming a video in the prompt', () => {
  const quoteWith = (e, prompt, ...flags) => e.run(['quote', 'seedance-2.5', '--prompt', prompt, '--json', ...flags]);
  const runWith = (e, prompt, ...flags) => e.run(['run', 'seedance-2.5', '--prompt', prompt, '--json', '--dry-run', ...flags]);

  for (const spelling of ['@video2', '@Video 2', '[video2]', '@VIDEO2']) {
    test(`${spelling} with one reference video is refused on quote and on a dry run`, async (t) => {
      const e = envFor(t, ALL);
      const ok = await quoteWith(e, '@video1 walks', ...refVideos(VID(1)));
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      for (const go of [quoteWith, runWith]) {
        const before = e.calls.length;
        const r = await go(e, `${spelling} walks`, ...refVideos(VID(1)));
        assert.equal(r.code, 2, `${spelling}: ${r.stdout}${r.stderr}`);
        assert.ok((r.error?.message ?? '').includes('video'), r.stdout + r.stderr);
        assert.equal(e.calls.length, before, 'nothing was sent');
      }
    });
  }

  test('the other spellings of video 1 and 2 are fine with two videos', async (t) => {
    const e = envFor(t);
    for (const prompt of ['@video1 and @video2', '@Video 1 and [Video2]']) {
      const r = await quoteWith(e, prompt, ...refVideos(VID(1), VID(2)));
      assert.equal(r.code, 0, `${prompt}: ${r.stdout}${r.stderr}`);
    }
  });

  test('@video1 with reference images but no reference video is refused', async (t) => {
    const e = envFor(t);
    assert.equal((await quoteWith(e, '@image1 walks', ...imgs(1))).code, 0);
    const r = await quoteWith(e, '@video1 walks', ...imgs(1));
    assert.equal(r.code, 2, r.stdout + r.stderr);
  });

  test('a name for a video that exists, beside names for images and audio, is fine', async (t) => {
    const e = envFor(t);
    const r = await quoteWith(e, '@image2 and @video1 and @audio1', ...refVideos(VID(1)), ...imgs(2), ...auds(1));
    assert.equal(r.code, 0, r.stdout + r.stderr);
  });

  for (const flag of ['--edit-video', '--extend-video']) {
    test(`${flag}: the prompt is sent as it is, so @video2 is not checked`, async (t) => {
      const e = envFor(t);
      const r = await quoteWith(e, 'change @video2 and @video1 and @image9', flag, VID(1));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.mode, flag === '--edit-video' ? 'video-edit' : 'video-extend');
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe('the description line and the parameters', () => {
  test('reference-to-video: the images and the videos with their total length', async (t) => {
    const e = envFor(t);
    clip(e, 'a.mp4', { seconds: 6 });
    clip(e, 'b.mp4', { seconds: 6 });
    const r = await e.run(['quote', 'seedance-2.5', ...imgs(1), ...refVideos('a.mp4', 'b.mp4')]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(firstLine(r), 'seedance-2.5 · reference-to-video · 1 image, 2 videos (12.0s) · 720p · 5s · 16:9 · audio on');
  });

  test('video-edit: the input length and no duration or aspect ratio', async (t) => {
    const e = envFor(t);
    clip(e, 'eight.mp4', { seconds: 8 });
    const r = await e.run(['quote', 'seedance-2.5', '--edit-video', 'eight.mp4']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(firstLine(r), 'seedance-2.5 · video-edit · 8.0s input · 720p · audio on');
  });

  test('video-extend: the input length and the new part\'s length', async (t) => {
    const e = envFor(t);
    clip(e, 'six.mp4', { seconds: 6 });
    const r = await e.run(['quote', 'seedance-2.5', '--extend-video', 'six.mp4']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(firstLine(r), 'seedance-2.5 · video-extend · 6.0s input · 720p · +5s · audio on');
    const longer = await e.run(['quote', 'seedance-2.5', '--extend-video', 'six.mp4', '--duration', '8']);
    assert.equal(firstLine(longer), 'seedance-2.5 · video-extend · 6.0s input · 720p · +8s · audio on');
  });

  test('an unknown length reads "length unknown" in each mode', async (t) => {
    const e = envFor(t);
    for (const flags of [[...imgs(1), ...refVideos(VID(1), VID(2))], ['--edit-video', VID(1)], ['--extend-video', VID(1)]]) {
      const r = await e.run(['quote', 'seedance-2.5', ...flags]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.match(firstLine(r), /length unknown/, flags.join(' '));
    }
    const known = await e.run(['quote', 'seedance-2.5', '--edit-video', VID(1), '--input-seconds', '8']);
    assert.ok(!/length unknown/.test(firstLine(known)), firstLine(known));
    assert.match(firstLine(known), /8\.0s input/);
  });

  test('the parameters: refVideos for references, sourceVideo for an edit or an extension', async (t) => {
    const e = envFor(t);
    clip(e, 'six.mp4', { seconds: 6 });
    const refs = await quote(e, 'seedance-2.5', ...refVideos('six.mp4', VID(1)), '--input-seconds', '4');
    assert.equal(refs.json.params.refVideos, 2);
    assert.equal(refs.json.params.inputSeconds, 10);
    assert.ok(!has(refs.json.params, 'sourceVideo'));
    for (const [flag, mode] of [['--edit-video', 'video-edit'], ['--extend-video', 'video-extend']]) {
      const r = await quote(e, 'seedance-2.5', flag, 'six.mp4');
      assert.equal(r.json.mode, mode);
      assert.equal(r.json.params.sourceVideo, true, flag);
      assert.equal(r.json.params.inputSeconds, 6, flag);
      assert.ok(!has(r.json.params, 'refVideos'), flag);
    }
  });

  test('the parameters hold no file name, path or URL', async (t) => {
    const e = envFor(t);
    clip(e, 'my-private-footage.mp4', { seconds: 6 });
    for (const flags of [refVideos('my-private-footage.mp4', VID(7)), ['--edit-video', 'my-private-footage.mp4'], ['--extend-video', VID(7)]]) {
      const r = await quote(e, 'seedance-2.5', ...flags, ...(flags.includes(VID(7)) ? ['--input-seconds', '5'] : []));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const text = JSON.stringify(r.json.params);
      assert.ok(text.includes('inputSeconds'), 'the parameters are the ones that are logged');
      for (const secret of ['my-private-footage', 'cheapgen-test.example', 'clip7', '.mp4', e.cwd.replaceAll('\\', '\\\\')]) {
        assert.ok(!text.includes(secret), `${secret} is in ${text}`);
      }
    }
  });

  test('requests with no video keep their description and parameters', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedance-2.5', ...imgs(1)]);
    assert.equal(firstLine(r), 'seedance-2.5 · reference-to-video · 1 image · 720p · 5s · 16:9 · audio on');
    const t2v = await quote(e, 'seedance-2.5');
    for (const key of ['refVideos', 'sourceVideo']) assert.ok(!has(t2v.json.params, key), key);
  });
});

// ---------------------------------------------------------------------------------------------
describe('models --json', () => {
  test('each video model lists references.maxVideos', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const byId = Object.fromEntries(r.json.models.map((m) => [m.id, m]));
    for (const [id, maxVideos] of Object.entries(MAX_VIDEOS)) {
      assert.equal(byId[id].references.maxVideos, maxVideos, id);
    }
  });

  test('the limits for images and audio are still listed beside it', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    const byId = Object.fromEntries(r.json.models.map((m) => [m.id, m]));
    assert.equal(byId['seedance-2.5'].references.maxImages, 30);
    assert.equal(byId['seedance-2.5'].references.maxAudio, 10);
    assert.equal(byId['seedance-2.0'].references.audioAlone, false);
  });

  test('image models still have no references entry', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR });
    const r = await e.run(['models', '--json']);
    const images = r.json.models.filter((m) => !VIDEO_MODELS.includes(m.id));
    assert.ok(images.length > 0);
    for (const m of images) assert.ok(!has(m, 'references'), m.id);
  });
});
