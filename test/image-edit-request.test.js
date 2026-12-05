// Image editing, request side: `--image` on the six image models switches the request to
// image-edit; a dry run builds each provider's documented edit request; the aspect follows the
// first input image; measured sizes decide the ratio sent where a provider has no "follow the
// input" value. Everything runs through the CLI with the real model and price data.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { leafValues, PROMPT } from './helpers/harness.js';
import { envFor, dry, quote, inputOf, imageFlags, placeholder, IN, unavailableIds } from './helpers/image-edit.js';
import { writeImage, pngBytes, jpegBytes, webpLossyBytes, webpLosslessBytes, FORMATS } from './helpers/images.js';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

describe('quote and run describe an edit', () => {
  test('two inputs: mode image-edit, the count, the size and an auto aspect', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5', ...imageFlags(IN('a'), IN('b')));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.mode, 'image-edit');
    assert.equal(r.json.params.inputImages, 2);
    assert.equal(r.json.params.size, '1K');
    assert.equal(r.json.params.aspectRatio, 'auto');
  });

  test('the first line of the text output reads "model · image-edit · 2 images · 1K · auto"', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedream-5.5', ...imageFlags(IN('a'), IN('b'))]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split('\n')[0], 'seedream-5.5 · image-edit · 2 images · 1K · auto');
  });

  test('one input reads "1 image", and an explicit aspect replaces auto', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'nano-banana-pro', '--size', '2K', '--aspect', '3:2', ...imageFlags(IN('a'))]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split('\n')[0], 'nano-banana-pro · image-edit · 1 image · 2K · 3:2');
  });

  test('with no input the request is text-to-image with the 16:9 default, as before', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.mode, 'text-to-image');
    assert.equal(r.json.params.aspectRatio, '16:9');
    assert.equal(r.json.params.inputImages, undefined);
    assert.deepEqual(r.json.unavailable ?? [], []);
    const text = await e.run(['quote', 'seedream-5.5']);
    assert.equal(text.stdout.split('\n')[0], 'seedream-5.5 · text-to-image · 1K · 16:9');
  });

  test('the same flags work on run --dry-run', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await dry(e, 'seedream-5.5', 'kie', ...imageFlags(IN('a'), IN('b')));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.json.request.url, /createTask/);
    assert.equal(r.json.request.body.input.image_urls.length, 2);
  });

  test('--aspect auto may be typed for an edit', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5', '--aspect', 'auto', ...imageFlags(IN('a')));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.params.aspectRatio, 'auto');
    assert.equal(r.json.mode, 'image-edit');
  });

  test('--aspect auto without an input image is a usage error and nothing is sent', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await dry(e, 'seedream-5.5', 'kie', '--aspect', 'auto');
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(r.error.code, 'usage');
    assert.equal(e.calls.length, 0);
  });

  test('run in image-edit still needs a prompt', async (t) => {
    const e = envFor(t, ['kie']);
    const ok = await e.run(['run', 'seedream-5.5', '--prompt', PROMPT, '--json', '--dry-run', ...imageFlags(IN('a'))]);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    const before = e.calls.length;
    const r = await e.run(['run', 'seedream-5.5', '--json', '--dry-run', ...imageFlags(IN('a'))]);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(r.error.code, 'usage');
    assert.equal(e.calls.length, before);
  });
});

describe('video models keep one first frame', () => {
  test('one --image is still the first frame of an image-to-video request', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await e.run(['run', 'seedance-2.0-mini', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'kie',
      '--res', '480p', ...imageFlags(IN('frame'))]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.request.body.input.first_frame_url, IN('frame'));
  });

  test('a second --image is a usage error and nothing is sent', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await e.run(['run', 'seedance-2.0-mini', '--prompt', PROMPT, '--json', '--dry-run', '--provider', 'kie',
      '--res', '480p', ...imageFlags(IN('frame'), IN('second'))]);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(r.error.code, 'usage');
    assert.equal(e.calls.length, 0);
  });

  test('quote refuses a second --image on a video model too', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedance-2.0-mini', ...imageFlags(IN('frame'), IN('second')));
    assert.equal(r.code, 2, r.stdout + r.stderr);
  });
});

// ---------------------------------------------------------------------------------------------
// The documented edit request for every model and provider.

const KIE_URL = 'https://api.kie.ai/api/v1/jobs/createTask';
const WS = (p) => `https://api.wavespeed.ai/api/v3/${p}`;
const FAL = (p) => `https://queue.fal.run/${p}`;
const REP = (id) => `https://api.replicate.com/v1/models/${id}/predictions`;
const HF_EDIT = 'https://api.higgsfield.ai/bytedance/seedream/v5.0/pro/edit';

// follow: what the provider gets when --aspect is omitted
//   auto / match: that value in aspect_ratio; omit: no aspect_ratio; preset: image_size "auto_<size>";
//   ratio: no follow value, so the effective ratio (16:9 for the 1600x900 first input), as an aspect_ratio
//          or, where the provider takes pixels (pixels: true), the size text-to-image sends for 16:9.
const ROWS = [
  { model: 'seedream-5.5', provider: 'kie', url: KIE_URL, kieModel: 'seedream/5-5-image-to-image', field: 'image_urls',
    sizeField: 'size', size: '1K', follow: 'auto' },
  { model: 'seedream-5.5', provider: 'wavespeed', url: WS('bytedance/seedream-v5.5/edit'), field: 'images',
    sizeField: 'resolution', size: '1k', follow: 'omit' },
  { model: 'seedream-5.5', provider: 'fal', url: FAL('bytedance/seedream/v5.5/edit'), field: 'image_urls',
    sizeField: 'image_size', pixels: true, preset: 'auto_1K', follow: 'preset' },

  { model: 'seedream-5-pro', provider: 'kie', url: KIE_URL, kieModel: 'seedream/5-pro-image-to-image', field: 'image_urls',
    sizeField: 'quality', size: 'basic', follow: 'ratio' },
  { model: 'seedream-5-pro', provider: 'replicate', url: REP('bytedance/seedream-5-pro'), field: 'image_input',
    sizeField: 'size', size: '1K', follow: 'match' },
  { model: 'seedream-5-pro', provider: 'wavespeed', url: WS('bytedance/seedream-v5.0-pro/edit'), field: 'images',
    sizeField: 'resolution', size: '1k', follow: 'omit' },
  { model: 'seedream-5-pro', provider: 'fal', url: FAL('bytedance/seedream/v5/pro/edit'), field: 'image_urls',
    sizeField: 'image_size', pixels: true, preset: 'auto_1K', follow: 'preset' },
  { model: 'seedream-5-pro', provider: 'higgsfield', url: HF_EDIT, field: 'image_urls',
    sizeField: 'resolution', size: '1k', follow: 'auto' },

  { model: 'seedream-5-lite', provider: 'kie', url: KIE_URL, kieModel: 'seedream/5-lite-image-to-image', field: 'image_urls',
    sizeField: 'quality', size: 'basic', follow: 'ratio' },
  { model: 'seedream-5-lite', provider: 'replicate', url: REP('bytedance/seedream-5-lite'), field: 'image_input',
    sizeField: 'size', size: '2K', follow: 'match' },
  { model: 'seedream-5-lite', provider: 'wavespeed', url: WS('bytedance/seedream-v5.0-lite/edit'), field: 'images',
    sizeField: 'size', pixels: true, follow: 'ratio' },
  { model: 'seedream-5-lite', provider: 'fal', url: FAL('bytedance/seedream/v5/lite/edit'), field: 'image_urls',
    sizeField: 'image_size', pixels: true, preset: 'auto_2K', follow: 'preset' },

  { model: 'nano-banana-2.1', provider: 'kie', url: KIE_URL, kieModel: 'nano-banana-2-1', field: 'image_input',
    sizeField: 'resolution', size: '1K', follow: 'auto' },
  { model: 'nano-banana-2.1', provider: 'replicate', url: REP('google/nano-banana-2.1'), field: 'image_input',
    sizeField: 'resolution', size: '1K', follow: 'match' },
  { model: 'nano-banana-2.1', provider: 'wavespeed', url: WS('google/nano-banana-2.1/edit'), field: 'images',
    sizeField: 'resolution', size: '1k', follow: 'omit' },
  { model: 'nano-banana-2.1', provider: 'fal', url: FAL('google/nano-banana-2.1/edit'), field: 'image_urls',
    sizeField: 'resolution', size: '1K', follow: 'auto' },

  { model: 'nano-banana-pro', provider: 'kie', url: KIE_URL, kieModel: 'nano-banana-pro', field: 'image_input',
    sizeField: 'resolution', size: '1K', follow: 'auto' },
  { model: 'nano-banana-pro', provider: 'replicate', url: REP('google/nano-banana-pro'), field: 'image_input',
    sizeField: 'resolution', size: '1K', follow: 'match' },
  { model: 'nano-banana-pro', provider: 'wavespeed', url: WS('google/nano-banana-pro/edit'), field: 'images',
    sizeField: 'resolution', size: '1k', follow: 'omit' },
  { model: 'nano-banana-pro', provider: 'fal', url: FAL('fal-ai/nano-banana-pro/edit'), field: 'image_urls',
    sizeField: 'resolution', size: '1K', follow: 'auto' },

  { model: 'flux-2-pro', provider: 'kie', url: KIE_URL, kieModel: 'flux-2/pro-image-to-image', field: 'input_urls',
    sizeField: 'resolution', size: '1K', follow: 'auto' },
  { model: 'flux-2-pro', provider: 'replicate', url: REP('black-forest-labs/flux-2-pro'), field: 'input_images',
    sizeField: 'resolution', size: '1 MP', follow: 'match' },
  { model: 'flux-2-pro', provider: 'wavespeed', url: WS('wavespeed-ai/flux-2-pro/edit'), field: 'images',
    sizeField: 'size', pixels: true, follow: 'ratio' },
  { model: 'flux-2-pro', provider: 'fal', url: FAL('fal-ai/flux-2-pro/edit'), field: 'image_urls',
    sizeField: 'image_size', pixels: true, follow: 'ratio' },
];

/** A first input 1600x900 (a local file), a URL, then a JPEG file: three inputs of mixed kinds. */
function threeInputs(e) {
  writeImage(e.cwd, 'a.png', pngBytes(1600, 900));
  writeImage(e.cwd, 'c.jpg', jpegBytes(800, 600));
  return ['a.png', IN('b'), 'c.jpg'];
}

const sentAspect = (input) => leafValues(input).filter((v) => v === 'auto' || v === 'match_input_image' || v.startsWith('auto_'));

describe('the documented edit request, for every model and provider', () => {
  for (const row of ROWS) {
    const name = `${row.model} on ${row.provider}`;

    test(`${name}: endpoint, image field in order, and the size text-to-image sends`, async (t) => {
      const e = envFor(t, [row.provider]);
      const inputs = threeInputs(e);
      const r = await dry(e, row.model, row.provider, ...imageFlags(...inputs));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.provider, row.provider);
      assert.equal(r.json.request.method, 'POST');
      assert.equal(r.json.request.url, row.url);
      if (row.kieModel) assert.equal(r.json.request.body.model, row.kieModel);

      const input = inputOf(r);
      assert.equal(input.prompt, PROMPT);
      assert.deepEqual(input[row.field], [placeholder('a.png'), IN('b'), placeholder('c.jpg')],
        'every input, in the order given: files as placeholders, URLs as given');
      assert.ok(!leafValues(input).some((v) => v.includes(e.cwd)), 'no local path is sent or shown');

      if (row.size) {
        assert.equal(input[row.sizeField], row.size);
      }
    });

    test(`${name}: a single input is still a list`, async (t) => {
      const e = envFor(t, [row.provider]);
      // An explicit ratio: a URL can't be measured, and some providers can't follow one.
      const r = await dry(e, row.model, row.provider, '--aspect', '1:1', ...imageFlags(IN('only')));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(inputOf(r)[row.field], [IN('only')]);
    });

    test(`${name}: with no --aspect it follows the first input image`, async (t) => {
      const e = envFor(t, [row.provider]);
      const inputs = threeInputs(e);
      const r = await dry(e, row.model, row.provider, ...imageFlags(...inputs));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const input = inputOf(r);
      switch (row.follow) {
        case 'auto': assert.equal(input.aspect_ratio, 'auto'); break;
        case 'match': assert.equal(input.aspect_ratio, 'match_input_image'); break;
        case 'omit': assert.ok(!has(input, 'aspect_ratio'), 'the field is left out'); break;
        case 'preset': assert.equal(input.image_size, row.preset); break;
        case 'ratio': {
          assert.ok(!sentAspect(input).length, 'no follow value exists, so none is sent');
          const t2i = inputOf(await dry(e, row.model, row.provider, '--aspect', '16:9'));
          if (row.pixels) assert.deepEqual(input[row.sizeField], t2i[row.sizeField], 'the 16:9 size, as text-to-image sends it');
          else assert.equal(input.aspect_ratio, '16:9');
          break;
        }
        default: assert.fail(`unknown follow kind ${row.follow}`);
      }
    });

    test(`${name}: an explicit --aspect is sent as that ratio, never as a follow value`, async (t) => {
      const e = envFor(t, [row.provider]);
      const inputs = threeInputs(e);
      const r = await dry(e, row.model, row.provider, '--aspect', '4:3', ...imageFlags(...inputs));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const input = inputOf(r);
      const t2i = inputOf(await dry(e, row.model, row.provider, '--aspect', '4:3'));
      const keys = ['aspect_ratio', row.sizeField].filter((k) => has(t2i, k));
      assert.ok(keys.length > 0);
      for (const k of keys) assert.deepEqual(input[k], t2i[k], `${k} matches text-to-image at 4:3`);
      assert.ok(!sentAspect(input).length, `no follow value in ${JSON.stringify(input)}`);
    });
  }

  test('fal Seedream follows the input at the size asked for: auto_<size> presets', async (t) => {
    const cases = [['seedream-5.5', '1.5K', 'auto_1.5K'], ['seedream-5.5', '2K', 'auto_2K'],
      ['seedream-5-pro', '2K', 'auto_2K'], ['seedream-5-lite', '3K', 'auto_3K'], ['seedream-5-lite', '4K', 'auto_4K']];
    const e = envFor(t, ['fal']);
    for (const [model, size, preset] of cases) {
      const r = await dry(e, model, 'fal', '--size', size, ...imageFlags(IN('a')));
      assert.equal(r.code, 0, `${model} ${size}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.request.body.image_size, preset, `${model} ${size}`);
    }
  });

  test('--size is passed on edits as on text-to-image (Kie nano-banana-2.1 at 2K, WaveSpeed at 4k)', async (t) => {
    const kie = envFor(t, ['kie']);
    assert.equal(inputOf(await dry(kie, 'nano-banana-2.1', 'kie', '--size', '2K', ...imageFlags(IN('a')))).resolution, '2K');
    const ws = envFor(t, ['wavespeed']);
    assert.equal(inputOf(await dry(ws, 'nano-banana-2.1', 'wavespeed', '--size', '4K', ...imageFlags(IN('a')))).resolution, '4k');
  });

  test('a dry run uploads nothing and sends no request but price and balance lookups', async (t) => {
    const e = envFor(t, ['kie']);
    const inputs = threeInputs(e);
    const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags(...inputs));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls.filter((c) => c.method !== 'GET' && !/pric/.test(c.url)).length, 0, 'no POST or PUT other than a price lookup');
    assert.equal(e.spendLines().length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// Measured sizes: width and height from the file, type from its first bytes.

const SHAPES = [[1600, 900, '16:9'], [1000, 1000, '1:1'], [900, 1600, '9:16']];

describe('the effective ratio comes from the measured first input', () => {
  for (const fmt of FORMATS) {
    test(`${fmt.name}: 1600x900 is 16:9, 1000x1000 is 1:1, 900x1600 is 9:16`, async (t) => {
      const e = envFor(t, ['kie']);
      for (const [w, h, ratio] of SHAPES) {
        const name = `in-${w}x${h}${fmt.ext}`;
        writeImage(e.cwd, name, fmt.make(w, h));
        // Kie Seedream 5 Pro has no "follow the input" value, so it shows the ratio worked out.
        const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags(name));
        assert.equal(r.code, 0, `${fmt.name} ${w}x${h}: ${r.stdout}${r.stderr}`);
        assert.equal(r.json.request.body.input.aspect_ratio, ratio, `${fmt.name} ${w}x${h}`);
      }
    });
  }

  test('the type is read from the first bytes, not the name', async (t) => {
    const e = envFor(t, ['kie']);
    writeImage(e.cwd, 'really-a-png.jpg', pngBytes(900, 1600));
    writeImage(e.cwd, 'really-a-jpeg.webp', jpegBytes(1600, 900));
    writeImage(e.cwd, 'really-a-webp.png', webpLosslessBytes(1000, 1000));
    writeImage(e.cwd, 'no-extension', webpLossyBytes(900, 1600));
    const want = { 'really-a-png.jpg': '9:16', 'really-a-jpeg.webp': '16:9', 'really-a-webp.png': '1:1', 'no-extension': '9:16' };
    for (const [name, ratio] of Object.entries(want)) {
      const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags(name));
      assert.equal(r.code, 0, `${name}: ${r.stdout}${r.stderr}`);
      assert.equal(r.json.request.body.input.aspect_ratio, ratio, name);
    }
  });

  test('the closest supported ratio is used: 1000x800 is 4:3, 2500x1000 is 21:9', async (t) => {
    const e = envFor(t, ['kie']);
    writeImage(e.cwd, 'a.png', pngBytes(1000, 800));
    writeImage(e.cwd, 'b.png', pngBytes(2500, 1000));
    assert.equal((await dry(e, 'seedream-5-pro', 'kie', ...imageFlags('a.png'))).json.request.body.input.aspect_ratio, '4:3');
    assert.equal((await dry(e, 'seedream-5-pro', 'kie', ...imageFlags('b.png'))).json.request.body.input.aspect_ratio, '21:9');
  });

  test('only the ratios the model supports are candidates: FLUX 2 Pro has no 21:9, so 2500x1000 is 16:9', async (t) => {
    const e = envFor(t, ['wavespeed']);
    writeImage(e.cwd, 'wide.png', pngBytes(2500, 1000));
    const edit = await dry(e, 'flux-2-pro', 'wavespeed', ...imageFlags('wide.png'));
    const t2i = await dry(e, 'flux-2-pro', 'wavespeed', '--aspect', '16:9');
    assert.equal(edit.code, 0, edit.stdout + edit.stderr);
    assert.equal(inputOf(edit).size, inputOf(t2i).size);
  });

  test('only the first input decides: a wide first image with a tall second one is 16:9', async (t) => {
    const e = envFor(t, ['kie']);
    writeImage(e.cwd, 'first.png', pngBytes(1600, 900));
    writeImage(e.cwd, 'second.png', pngBytes(900, 1600));
    const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags('first.png', 'second.png'));
    assert.equal(r.json.request.body.input.aspect_ratio, '16:9');
  });

  test('an absolute path works the same as a relative one', async (t) => {
    const e = envFor(t, ['kie']);
    const abs = writeImage(e.cwd, 'abs.png', pngBytes(900, 1600));
    const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags(abs));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.request.body.input.aspect_ratio, '9:16');
    assert.deepEqual(r.json.request.body.input.image_urls, [placeholder('abs.png')]);
  });
});

// ---------------------------------------------------------------------------------------------
// A URL as the first input: its size is unknown.

describe('a URL as the first input and no --aspect', () => {
  const asked = (e, model, ...flags) => quote(e, model, ...imageFlags(IN('first')), ...flags);

  test('providers that need an explicit ratio are left out, with a reason that names --aspect', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5-pro', ...imageFlags(IN('first')));
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(unavailableIds(r), ['kie']);
    assert.match(r.json.unavailable[0].reason, /--aspect/);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'higgsfield', 'replicate', 'wavespeed']);
  });

  test('Seedream 5 Lite loses Kie and WaveSpeed; FLUX 2 Pro loses WaveSpeed and fal', async (t) => {
    const e = envFor(t);
    const lite = await quote(e, 'seedream-5-lite', ...imageFlags(IN('first')));
    assert.deepEqual(unavailableIds(lite), ['kie', 'wavespeed']);
    const flux = await quote(e, 'flux-2-pro', ...imageFlags(IN('first')));
    assert.deepEqual(unavailableIds(flux), ['fal', 'wavespeed']);
    for (const u of [...lite.json.unavailable, ...flux.json.unavailable]) assert.match(u.reason, /--aspect/, u.provider);
  });

  test('the text output says why, on the provider\'s line', async (t) => {
    const e = envFor(t);
    const r = await e.run(['quote', 'seedream-5-lite', ...imageFlags(IN('first'))]);
    assert.equal(r.code, 0, r.stderr);
    const line = r.stdout.split('\n').find((l) => /\bkie\b/.test(l));
    assert.ok(line, r.stdout);
    assert.match(line, /--aspect/);
  });

  test('an explicit --aspect brings them back', async (t) => {
    const e = envFor(t);
    const r = await asked(e, 'flux-2-pro', '--aspect', '16:9');
    assert.deepEqual(unavailableIds(r), []);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), ['fal', 'kie', 'replicate', 'wavespeed']);
  });

  test('a local first input with a URL second brings them back (the first one is measured)', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'a.png', pngBytes(1600, 900));
    const r = await quote(e, 'seedream-5-pro', ...imageFlags('a.png', IN('second')));
    assert.deepEqual(unavailableIds(r), []);
  });

  test('a URL first with a local file second does not help: the ratio is still unknown', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'a.png', pngBytes(1600, 900));
    const r = await quote(e, 'seedream-5-pro', ...imageFlags(IN('first'), 'a.png'));
    assert.deepEqual(unavailableIds(r), ['kie']);
  });

  test('a pinned provider that needs the ratio fails instead of guessing', async (t) => {
    const e = envFor(t, ['kie']);
    const ok = await dry(e, 'seedream-5-pro', 'kie', '--aspect', '16:9', ...imageFlags(IN('first')));
    assert.equal(ok.code, 0, `with an explicit ratio it works: ${ok.stdout}${ok.stderr}`);
    const r = await dry(e, 'seedream-5-pro', 'kie', ...imageFlags(IN('first')));
    assert.notEqual(r.code, 0, r.stdout);
    assert.equal(r.json?.dryRun, undefined);
    assert.equal(e.calls.filter((c) => c.method === 'POST' && /createTask/.test(c.url)).length, 0);
  });
});
