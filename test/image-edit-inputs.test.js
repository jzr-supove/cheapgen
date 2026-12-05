// Image editing, input checks: what is refused before any request, and what only removes one
// provider from the choice (with the reason shown by quote, or a failure when that provider
// was pinned).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROMPT } from './helpers/harness.js';
import { providerOfCall, submitCalls } from './helpers/providers.js';
import { envFor, dry, quote, imageFlags, unavailableIds, IN } from './helpers/image-edit.js';
import { writeImage, growTo, pngBytes, jpegBytes, webpLossyBytes, MB } from './helpers/images.js';

const urls = (n) => Array.from({ length: n }, (_, i) => IN(`u${i}`));

/** Both commands that read the request, with the flags a test passes. */
const COMMANDS = {
  quote: (model, ...flags) => ['quote', model, '--json', ...flags],
  'run --dry-run': (model, ...flags) => ['run', model, '--prompt', PROMPT, '--json', '--dry-run', ...flags],
};

describe('refused before any request (exit 2)', () => {
  for (const [name, argv] of Object.entries(COMMANDS)) {
    const refuse = async (t, flags, setup, model = 'seedream-5.5') => {
      const e = envFor(t, ['kie', 'wavespeed']);
      setup?.(e);
      writeImage(e.cwd, 'control.png', pngBytes(640, 480));
      const control = await e.run(argv(model, ...imageFlags('control.png')));
      assert.equal(control.code, 0, `a good file is accepted: ${control.stdout}${control.stderr}`);
      const before = e.calls.length;
      const r = await e.run(argv(model, ...flags));
      assert.equal(r.code, 2, `${name}: ${r.stdout}${r.stderr}`);
      assert.equal(r.error?.code, 'usage');
      assert.equal(e.calls.length, before, 'no request of any kind, not even a price lookup');
      return r;
    };

    test(`${name}: a file that does not exist`, async (t) => {
      const r = await refuse(t, imageFlags('no-such-photo.png'));
      assert.match(r.error.message, /no-such-photo\.png/);
    });

    test(`${name}: a missing file after a good one`, async (t) => {
      await refuse(t, imageFlags('good.png', 'missing.png'), (e) => writeImage(e.cwd, 'good.png', pngBytes(100, 100)));
    });

    test(`${name}: a text file named .png`, async (t) => {
      await refuse(t, imageFlags('notes.png'), (e) => fs.writeFileSync(path.join(e.cwd, 'notes.png'), 'just some words, not an image'));
    });

    test(`${name}: a GIF named .png`, async (t) => {
      await refuse(t, imageFlags('anim.png'), (e) => fs.writeFileSync(path.join(e.cwd, 'anim.png'),
        Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x10, 0x00, 0x10, 0x00]), Buffer.alloc(32)])));
    });

    test(`${name}: an empty file`, async (t) => {
      await refuse(t, imageFlags('empty.png'), (e) => fs.writeFileSync(path.join(e.cwd, 'empty.png'), ''));
    });

    test(`${name}: a file over 30 MB`, async (t) => {
      await refuse(t, imageFlags('huge.png'), (e) => growTo(writeImage(e.cwd, 'huge.png', pngBytes(2000, 2000)), 32 * MB));
    });

    test(`${name}: a good file next to a bad one still fails the whole request`, async (t) => {
      await refuse(t, imageFlags('good.png', 'bad.png'), (e) => {
        writeImage(e.cwd, 'good.png', pngBytes(100, 100));
        fs.writeFileSync(path.join(e.cwd, 'bad.png'), '%PDF-1.7 not an image');
      });
    });
  }

  test('a PDF does not count as an image even with an image URL beside it', async (t) => {
    const e = envFor(t, ['kie']);
    fs.writeFileSync(path.join(e.cwd, 'doc.jpg'), '%PDF-1.7 not an image');
    const good = await e.run(COMMANDS['run --dry-run']('nano-banana-pro', ...imageFlags(IN('a'), IN('b'))));
    assert.equal(good.code, 0, good.stdout + good.stderr);
    const before = e.calls.length;
    const r = await e.run(COMMANDS['run --dry-run']('nano-banana-pro', ...imageFlags(IN('a'), 'doc.jpg')));
    assert.equal(r.code, 2);
    assert.equal(e.calls.length, before);
  });

  describe('more inputs than any provider takes for the model', () => {
    const LIMITS = [['seedream-5.5', 10], ['seedream-5-pro', 10], ['seedream-5-lite', 14],
      ['nano-banana-2.1', 14], ['nano-banana-pro', 14], ['flux-2-pro', 8]];
    for (const [model, limit] of LIMITS) {
      test(`${model}: ${limit + 1} inputs is a usage error with no request, ${limit} is accepted`, async (t) => {
        const e = envFor(t, ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield']);
        const over = await e.run(COMMANDS.quote(model, '--aspect', '1:1', ...imageFlags(...urls(limit + 1))));
        assert.equal(over.code, 2, over.stdout + over.stderr);
        assert.equal(over.error?.code, 'usage');
        const overRun = await e.run(COMMANDS['run --dry-run'](model, '--aspect', '1:1', ...imageFlags(...urls(limit + 1))));
        assert.equal(overRun.code, 2, overRun.stdout + overRun.stderr);
        assert.equal(e.calls.length, 0);

        const ok = await e.run(COMMANDS.quote(model, '--aspect', '1:1', ...imageFlags(...urls(limit))));
        assert.equal(ok.code, 0, ok.stdout + ok.stderr);
        assert.equal(ok.json.params.inputImages, limit);
        assert.ok(ok.json.quotes.length >= 1, 'at least one provider takes that many');
      });
    }
  });

  test('a file just under 30 MB is accepted where the provider allows it (Kie Seedream 5 Pro)', async (t) => {
    const e = envFor(t, ['kie']);
    growTo(writeImage(e.cwd, 'big.png', pngBytes(4000, 3000)), 29_000_000);
    const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags('big.png'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
  });

  test('a PNG named .txt is accepted: the type comes from the bytes', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'picture.txt', pngBytes(640, 480));
    const r = await quote(e, 'seedream-5.5', ...imageFlags('picture.txt'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.mode, 'image-edit');
  });

  test('PNG, JPEG and WebP files can be mixed in one request', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'a.png', pngBytes(640, 480));
    writeImage(e.cwd, 'b.jpg', jpegBytes(640, 480));
    writeImage(e.cwd, 'c.webp', webpLossyBytes(640, 480));
    const r = await quote(e, 'seedream-5.5', ...imageFlags('a.png', 'b.jpg', 'c.webp'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.params.inputImages, 3);
  });
});

describe('a provider\'s own limit removes only that provider', () => {
  test('WaveSpeed FLUX 2 Pro takes 3 inputs: with 4 it is unavailable and the others stay', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'flux-2-pro', '--aspect', '1:1', ...imageFlags(...urls(4)));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(unavailableIds(r), ['wavespeed']);
    assert.match(r.json.unavailable[0].reason, /input image/i);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'kie', 'replicate']);
    const three = await quote(e, 'flux-2-pro', '--aspect', '1:1', ...imageFlags(...urls(3)));
    assert.deepEqual(unavailableIds(three), []);
  });

  test('Kie Nano Banana Pro takes 8 inputs: with 9 it is unavailable', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'nano-banana-pro', ...imageFlags(...urls(9)));
    assert.deepEqual(unavailableIds(r), ['kie']);
    assert.match(r.json.unavailable[0].reason, /input image/i);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'replicate', 'wavespeed']);
    assert.deepEqual(unavailableIds(await quote(e, 'nano-banana-pro', ...imageFlags(...urls(8)))), []);
  });

  // fal doesn't document a limit for this endpoint, so the lower of the known ones is assumed.
  test('Kie and fal Nano Banana 2.1 take 10 while Replicate and WaveSpeed take 14', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'nano-banana-2.1', ...imageFlags(...urls(11)));
    assert.deepEqual(unavailableIds(r), ['fal', 'kie']);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['replicate', 'wavespeed']);
    assert.deepEqual(unavailableIds(await quote(e, 'nano-banana-2.1', ...imageFlags(...urls(10)))), []);
  });

  test('WaveSpeed and fal Seedream 5 Lite take 10 while Kie and Replicate take 14', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5-lite', '--aspect', '1:1', ...imageFlags(...urls(11)));
    assert.deepEqual(unavailableIds(r), ['fal', 'wavespeed']);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['kie', 'replicate']);
  });

  test('the text output lists the provider that was left out', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'flux-2-pro', '--aspect', '1:1', ...imageFlags(...urls(4))]);
    const line = r.stdout.split('\n').find((l) => /wavespeed/i.test(l));
    assert.ok(line, r.stdout);
    assert.match(line, /input image/i);
    assert.doesNotMatch(line, /\$\d/, 'it has no price');
  });

  test('Kie takes at most 10 MB per file on Seedream 5.5 and FLUX 2 Pro; others are unaffected', async (t) => {
    const e = envFor(t);
    growTo(writeImage(e.cwd, 'twelve.png', pngBytes(2500, 2500)), 11 * MB);
    const seedream = await quote(e, 'seedream-5.5', ...imageFlags('twelve.png'));
    assert.deepEqual(unavailableIds(seedream), ['kie']);
    assert.deepEqual(seedream.json.quotes.map((q) => q.provider).sort(), ['fal', 'wavespeed']);
    const flux = await quote(e, 'flux-2-pro', ...imageFlags('twelve.png'));
    assert.deepEqual(unavailableIds(flux), ['kie']);
  });

  test('Kie\'s 10 MB limit does not apply to Seedream 5 Pro, and a file under it is fine', async (t) => {
    const e = envFor(t);
    growTo(writeImage(e.cwd, 'twelve.png', pngBytes(2500, 2500)), 11 * MB);
    growTo(writeImage(e.cwd, 'nine.png', pngBytes(2500, 2500)), 9_000_000);
    const pro = await quote(e, 'seedream-5-pro', ...imageFlags('twelve.png'));
    assert.ok(!unavailableIds(pro).includes('kie'));
    const small = await quote(e, 'seedream-5.5', ...imageFlags('nine.png'));
    assert.deepEqual(unavailableIds(small), []);
  });

  test('a URL has no known size, so a per-file limit never applies to it', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5', ...imageFlags(IN('huge')));
    assert.deepEqual(unavailableIds(r), []);
  });

  test('Replicate FLUX 2 Pro takes 9 megapixels in total, counted from the measured inputs', async (t) => {
    const e = envFor(t);
    for (const n of ['a', 'b', 'c', 'd']) writeImage(e.cwd, `${n}.png`, pngBytes(2000, 1500));
    const four = await quote(e, 'flux-2-pro', ...imageFlags('a.png', 'b.png', 'c.png', 'd.png'));
    assert.equal(four.code, 0, four.stdout + four.stderr);
    assert.deepEqual(unavailableIds(four), ['replicate', 'wavespeed']);
    const two = await quote(e, 'flux-2-pro', ...imageFlags('a.png', 'b.png'));
    assert.deepEqual(unavailableIds(two), []);
  });

  test('a provider that was left out is not used by run, and the cheaper others are', async (t) => {
    const e = envFor(t, ['wavespeed', 'replicate']);
    const chosen = await e.run(['run', 'flux-2-pro', '--prompt', PROMPT, '--json', '--dry-run', '--aspect', '1:1',
      ...imageFlags(...urls(4))]);
    assert.equal(chosen.code, 0, chosen.stdout + chosen.stderr);
    assert.equal(chosen.json.provider, 'replicate');
    assert.ok(!chosen.json.fallbacks.some((f) => f.provider === 'wavespeed'));
  });

  describe('pinned to a provider that fails a check: an error, never a silent switch', () => {
    const assertOnlyPinnedContacted = (e, pinned) => {
      assert.equal(submitCalls(e.calls).length, 0, 'nothing was submitted');
      for (const c of e.calls) assert.equal(providerOfCall(c), pinned, `${c.method} ${c.url} went to another provider`);
    };

    test('--provider wavespeed with 4 inputs on FLUX 2 Pro', async (t) => {
      const e = envFor(t, ['wavespeed', 'kie']);
      const ok = await dry(e, 'flux-2-pro', 'wavespeed', '--aspect', '1:1', ...imageFlags(...urls(3)));
      assert.equal(ok.code, 0, `three inputs are fine: ${ok.stdout}${ok.stderr}`);
      const r = await dry(e, 'flux-2-pro', 'wavespeed', '--aspect', '1:1', ...imageFlags(...urls(4)));
      assert.notEqual(r.code, 0, r.stdout);
      assert.equal(r.json?.dryRun, undefined);
      assertOnlyPinnedContacted(e, 'wavespeed');
    });

    test('--provider kie with 9 inputs on Nano Banana Pro', async (t) => {
      const e = envFor(t, ['kie', 'replicate']);
      const ok = await dry(e, 'nano-banana-pro', 'kie', ...imageFlags(...urls(8)));
      assert.equal(ok.code, 0, `eight inputs are fine: ${ok.stdout}${ok.stderr}`);
      const r = await dry(e, 'nano-banana-pro', 'kie', ...imageFlags(...urls(9)));
      assert.notEqual(r.code, 0, r.stdout);
      assert.equal(r.json?.dryRun, undefined);
      assertOnlyPinnedContacted(e, 'kie');
    });

    test('--provider kie with an 11 MB file on Seedream 5.5', async (t) => {
      const e = envFor(t, ['kie', 'wavespeed']);
      growTo(writeImage(e.cwd, 'twelve.png', pngBytes(2500, 2500)), 11 * MB);
      growTo(writeImage(e.cwd, 'nine.png', pngBytes(2500, 2500)), 9_000_000);
      const ok = await dry(e, 'seedream-5.5', 'kie', ...imageFlags('nine.png'));
      assert.equal(ok.code, 0, `a 9 MB file is fine: ${ok.stdout}${ok.stderr}`);
      const r = await dry(e, 'seedream-5.5', 'kie', ...imageFlags('twelve.png'));
      assert.notEqual(r.code, 0, r.stdout);
      assert.equal(r.json?.dryRun, undefined);
      assertOnlyPinnedContacted(e, 'kie');
    });

    test('a pin in the config file is an error too', async (t) => {
      const e = envFor(t, ['wavespeed', 'kie'], { userConfig: { models: { 'flux-2-pro': { provider: 'wavespeed' } } } });
      const flags = ['run', 'flux-2-pro', '--prompt', PROMPT, '--json', '--dry-run', '--aspect', '1:1'];
      const ok = await e.run([...flags, ...imageFlags(...urls(3))]);
      assert.equal(ok.code, 0, `three inputs are fine: ${ok.stdout}${ok.stderr}`);
      assert.equal(ok.json.provider, 'wavespeed');
      const r = await e.run([...flags, ...imageFlags(...urls(4))]);
      assert.notEqual(r.code, 0, r.stdout);
      assert.equal(r.json?.dryRun, undefined);
      assertOnlyPinnedContacted(e, 'wavespeed');
    });

    test('a pin to a provider that has no ratio to send (URL first, Kie Seedream 5 Lite) fails the same way', async (t) => {
      const e = envFor(t, ['kie', 'replicate']);
      const ok = await dry(e, 'seedream-5-lite', 'kie', '--aspect', '16:9', ...imageFlags(IN('first')));
      assert.equal(ok.code, 0, `with an explicit ratio it works: ${ok.stdout}${ok.stderr}`);
      const r = await dry(e, 'seedream-5-lite', 'kie', ...imageFlags(IN('first')));
      assert.notEqual(r.code, 0, r.stdout);
      assert.equal(r.json?.dryRun, undefined);
      assertOnlyPinnedContacted(e, 'kie');
    });
  });
});
