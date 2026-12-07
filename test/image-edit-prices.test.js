// Image editing, prices: the output price plus the input-image fees each provider charges, an
// unknown price where the inputs can't be measured, the cheapest total chosen, the cost limit
// applied to the total, and the live price lookups asked about the edit request.
// Prices below come from the bundled price data (no key is set, so no live lookup happens),
// except where a test says otherwise.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { approx, keysFor, createEnvironment, PROMPT } from './helpers/harness.js';
import { routesFor, higgsfieldEstimate, submitCalls, fixture } from './helpers/providers.js';
import { envFor, dry, quote, imageFlags, usdBy, quoteBy, IN } from './helpers/image-edit.js';
import { writeImage, pngBytes } from './helpers/images.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';
import { LIST_URL, listRoute, row } from './helpers/kie-price-list.js';

const urls = (n) => Array.from({ length: n }, (_, i) => IN(`u${i}`));

/** Quotes `model` with `n` URL inputs and a fixed 1:1 aspect (so pixel-priced providers can be priced). */
async function quoteWith(t, model, n, ...flags) {
  const e = envFor(t);
  const r = await quote(e, model, '--aspect', '1:1', ...flags, ...imageFlags(...urls(n)));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return usdBy(r);
}

describe('input-image fees are added to the output price', () => {
  test('Seedream 5.5 on Kie: 0.018 + 2 x 0.0072 = $0.0324 with two inputs at 1K', async (t) => {
    approx((await quoteWith(t, 'seedream-5.5', 2)).kie, 0.0324);
  });

  test('Seedream 5.5 with one input: Kie 0.0252, WaveSpeed 0.019 + 0.0076, fal 0.03 + 0.012', async (t) => {
    const p = await quoteWith(t, 'seedream-5.5', 1);
    approx(p.kie, 0.0252);
    approx(p.wavespeed, 0.0266);
    approx(p.fal, 0.042);
  });

  test('Seedream 5.5 with two inputs: WaveSpeed 0.0342, fal 0.054; and at 2K Kie is 0.0315 + 0.0144', async (t) => {
    const p = await quoteWith(t, 'seedream-5.5', 2);
    approx(p.wavespeed, 0.0342);
    approx(p.fal, 0.054);
    approx((await quoteWith(t, 'seedream-5.5', 2, '--size', '2K')).kie, 0.0459);
  });

  test('Seedream 5 Pro on Kie: 0.035 + 2 x 0.0025 = $0.040 with three inputs at 1K', async (t) => {
    approx((await quoteWith(t, 'seedream-5-pro', 3)).kie, 0.04);
  });

  test('Seedream 5 Pro with one input costs the same as text-to-image on Kie and WaveSpeed (the first is free)', async (t) => {
    const p = await quoteWith(t, 'seedream-5-pro', 1);
    approx(p.kie, 0.035);
    approx(p.wavespeed, 0.0405);
    approx(p.fal, 0.0675);
    approx(p.higgsfield, 0.054);
    approx(p.replicate, 0.045);
  });

  test('Seedream 5 Pro with three inputs: WaveSpeed 0.0405 + 2 x 0.0027, fal 0.0675 + 2 x 0.0045, Replicate and Higgsfield add nothing', async (t) => {
    const p = await quoteWith(t, 'seedream-5-pro', 3);
    approx(p.wavespeed, 0.0459);
    approx(p.fal, 0.0765);
    approx(p.replicate, 0.045);
    approx(p.higgsfield, 0.054);
  });

  test('Seedream 5 Pro at 2K on Kie: 0.07 + 2 x 0.0025', async (t) => {
    approx((await quoteWith(t, 'seedream-5-pro', 3, '--size', '2K')).kie, 0.075);
  });

  test('Seedream 5 Lite: no input fee anywhere', async (t) => {
    const p = await quoteWith(t, 'seedream-5-lite', 4);
    approx(p.kie, 0.0275);
    approx(p.replicate, 0.035);
    approx(p.wavespeed, 0.035);
    approx(p.fal, 0.035);
  });

  test('Nano Banana 2.1 on WaveSpeed with two inputs at 1K: 0.036 + 2 x 0.0018', async (t) => {
    approx((await quoteWith(t, 'nano-banana-2.1', 2)).wavespeed, 0.0396);
  });

  test('Nano Banana 2.1 elsewhere adds nothing (fal bills tokens and keeps its estimate)', async (t) => {
    const p = await quoteWith(t, 'nano-banana-2.1', 2);
    approx(p.kie, 0.02);
    approx(p.replicate, 0.0336);
    approx(p.fal, 0.04);
  });

  test('Nano Banana Pro: no input fee anywhere', async (t) => {
    const p = await quoteWith(t, 'nano-banana-pro', 3);
    approx(p.kie, 0.09);
    approx(p.replicate, 0.15);
    approx(p.wavespeed, 0.126);
    approx(p.fal, 0.15);
  });

  test('FLUX 2 Pro on WaveSpeed: edit is $0.06 flat, whatever the size or the number of inputs', async (t) => {
    approx((await quoteWith(t, 'flux-2-pro', 1)).wavespeed, 0.06);
    approx((await quoteWith(t, 'flux-2-pro', 3)).wavespeed, 0.06);
    approx((await quoteWith(t, 'flux-2-pro', 2, '--size', '2K')).wavespeed, 0.06);
  });

  test('FLUX 2 Pro on Kie adds nothing', async (t) => {
    approx((await quoteWith(t, 'flux-2-pro', 2)).kie, 0.025);
    approx((await quoteWith(t, 'flux-2-pro', 2, '--size', '2K')).kie, 0.035);
  });

  test('the quote with no input is unchanged (text-to-image prices)', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5');
    const p = usdBy(r);
    approx(p.kie, 0.018);
    approx(p.wavespeed, 0.019);
    approx(p.fal, 0.03);
  });
});

describe('providers that bill input megapixels are priced from the measured inputs', () => {
  const priced = async (t, ...dims) => {
    const e = envFor(t);
    dims.forEach(([w, h], i) => writeImage(e.cwd, `in${i}.png`, pngBytes(w, h)));
    const r = await quote(e, 'flux-2-pro', '--aspect', '1:1', ...imageFlags(...dims.map((_, i) => `in${i}.png`)));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return usdBy(r);
  };

  test('Replicate: $0.03 + 1 input megapixel x 0.015 = $0.045 for one 1000x1000 input at 1K', async (t) => {
    approx((await priced(t, [1000, 1000])).replicate, 0.045);
  });

  test('fal: the same $0.045 for that input', async (t) => {
    approx((await priced(t, [1000, 1000])).fal, 0.045);
  });

  test('each input is rounded up to whole megapixels: 1600x900 counts as 2', async (t) => {
    approx((await priced(t, [1600, 900])).replicate, 0.06);
  });

  test('two 1000x1000 inputs are 2 megapixels: $0.06 on Replicate and on fal', async (t) => {
    const p = await priced(t, [1000, 1000], [1000, 1000]);
    approx(p.replicate, 0.06);
    approx(p.fal, 0.06);
  });

  test('WaveSpeed and Kie ignore the pixels', async (t) => {
    const p = await priced(t, [1600, 900], [1000, 1000]);
    approx(p.wavespeed, 0.06);
    approx(p.kie, 0.025);
  });

  test('a URL input makes Replicate and fal unknown (usd null), listed after the priced providers', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'flux-2-pro', '--aspect', '1:1', ...imageFlags(IN('a')));
    const p = usdBy(r);
    assert.equal(p.replicate, null);
    assert.equal(p.fal, null);
    approx(p.kie, 0.025);
    approx(p.wavespeed, 0.06);
    assert.deepEqual(r.json.quotes.slice(-2).map((q) => q.provider).sort(), ['fal', 'replicate']);
  });

  test('one URL among local files is enough to make them unknown', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'a.png', pngBytes(1000, 1000));
    const r = await quote(e, 'flux-2-pro', '--aspect', '1:1', ...imageFlags('a.png', IN('b')));
    assert.equal(usdBy(r).replicate, null);
    assert.equal(usdBy(r).fal, null);
  });
});

describe('output prices that depend on pixels need the ratio', () => {
  test('fal Seedream with a URL first and no --aspect has an unknown price, but is still offered', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5.5', ...imageFlags(IN('a')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(usdBy(r).fal, null);
    approx(usdBy(r).kie, 0.0252);
    assert.equal(r.json.quotes.at(-1).provider, 'fal', 'unknown prices sort last');
  });

  test('the same URL with --aspect 1:1 is priced', async (t) => {
    approx((await quoteWith(t, 'seedream-5.5', 1)).fal, 0.042);
  });

  test('a local first input gives the ratio, so fal is priced without --aspect', async (t) => {
    const e = envFor(t);
    writeImage(e.cwd, 'a.png', pngBytes(1600, 900));
    const r = await quote(e, 'seedream-5.5', ...imageFlags('a.png'));
    approx(usdBy(r).fal, 0.042);
  });

  test('the same holds for fal Seedream 5 Pro', async (t) => {
    const e = envFor(t);
    const r = await quote(e, 'seedream-5-pro', ...imageFlags(IN('a')));
    assert.equal(usdBy(r).fal, null);
  });
});

// ---------------------------------------------------------------------------------------------
// Choosing the cheapest total, and the cost limit

describe('run picks the cheapest total including input fees', () => {
  test('Nano Banana 2.1 on WaveSpeed beats fal with one input and loses to it with three', async (t) => {
    const e = envFor(t, ['wavespeed', 'fal']);
    const one = await dry(e, 'nano-banana-2.1', 'wavespeed', ...imageFlags(IN('a')));
    approx(one.json.estimateUsd, 0.0378); // 0.036 + 0.0018
    const run1 = await e.run(['run', 'nano-banana-2.1', '--prompt', PROMPT, '--json', '--dry-run', ...imageFlags(IN('a'))]);
    assert.equal(run1.json.provider, 'wavespeed');
    approx(run1.json.estimateUsd, 0.0378);

    const run3 = await e.run(['run', 'nano-banana-2.1', '--prompt', PROMPT, '--json', '--dry-run', ...imageFlags(...urls(3))]);
    assert.equal(run3.json.provider, 'fal', 'WaveSpeed is 0.0414 with three inputs, fal stays 0.04');
    approx(run3.json.estimateUsd, 0.04);
    assert.deepEqual(run3.json.fallbacks.map((f) => f.provider), ['wavespeed']);
    approx(run3.json.fallbacks[0].estimateUsd, 0.0414);
  });

  test('quote marks the same provider as the one run would use', async (t) => {
    const e = envFor(t, ['wavespeed', 'fal']);
    const r = await quote(e, 'nano-banana-2.1', ...imageFlags(...urls(3)));
    assert.equal(r.json.quotes.find((q) => q.chosen).provider, 'fal');
    assert.equal(r.json.chosen, 'fal');
  });
});

describe('the cost limit applies to the total', () => {
  test('just under the total is refused (exit 4) although text-to-image would fit', async (t) => {
    const e = envFor(t, ['kie']);
    const flags = ['run', 'seedream-5.5', '--prompt', PROMPT, '--json', '--aspect', '1:1'];
    const plain = await e.run([...flags, '--max-cost', '0.03']);
    assert.equal(plain.code, 0, 'text-to-image costs 0.018');
    const r = await e.run([...flags, '--max-cost', '0.0323', ...imageFlags(IN('a'), IN('b'))]);
    assert.equal(r.code, 4, r.stdout + r.stderr);
    assert.equal(r.error.code, 'over_limit');
    assert.equal(submitCalls(e.calls, 'kie').length, 1, 'only the text-to-image run was submitted');
  });

  test('at the total it goes through', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await e.run(['run', 'seedream-5.5', '--prompt', PROMPT, '--json', '--aspect', '1:1', '--max-cost', '0.0324',
      ...imageFlags(IN('a'), IN('b'))]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    approx(r.json.estimateUsd, 0.0324);
    assert.equal(submitCalls(e.calls, 'kie').length, 1);
  });

  test('a dry run reports that the total is over the limit', async (t) => {
    const e = envFor(t, ['kie']);
    const r = await dry(e, 'seedream-5.5', 'kie', '--max-cost', '0.03', ...imageFlags(IN('a'), IN('b')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.overLimit, true);
    approx(r.json.estimateUsd, 0.0324);
  });
});

describe('an unknown price needs confirmation', () => {
  test('Replicate FLUX 2 Pro with a URL input: exit 4 without --yes, nothing submitted', async (t) => {
    const e = envFor(t, ['replicate']);
    const r = await e.run(['run', 'flux-2-pro', '--prompt', PROMPT, '--json', '--aspect', '1:1', ...imageFlags(IN('a'))]);
    assert.equal(r.code, 4, r.stdout + r.stderr);
    assert.equal(r.error.code, 'price_unknown');
    assert.equal(submitCalls(e.calls, 'replicate').length, 0);
  });

  test('with --yes it is submitted', async (t) => {
    const e = envFor(t, ['replicate']);
    const r = await e.run(['run', 'flux-2-pro', '--prompt', PROMPT, '--json', '--aspect', '1:1', '--yes', ...imageFlags(IN('a'))]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(submitCalls(e.calls, 'replicate').length, 1);
  });

  test('a known price from another provider is preferred over the unknown one', async (t) => {
    const e = envFor(t, ['replicate', 'wavespeed']);
    const r = await e.run(['run', 'flux-2-pro', '--prompt', PROMPT, '--json', '--dry-run', '--aspect', '1:1', ...imageFlags(IN('a'))]);
    assert.equal(r.json.provider, 'wavespeed');
    approx(r.json.estimateUsd, 0.06);
  });
});

// ---------------------------------------------------------------------------------------------
// Live prices are asked about the edit request

describe('live prices', () => {
  test('WaveSpeed is asked about the edit endpoint with the request body, files replaced by placeholders', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('wavespeed'),
      routes: routesFor({ wavespeed: { live: { status: 200, json: fixture('wavespeed', 'price-live') } } }) });
    writeImage(e.cwd, 'mine.png', pngBytes(1600, 900));
    const r = await quote(e, 'seedream-5.5', ...imageFlags('mine.png', IN('b')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const ask = e.calls.find((c) => c.url === 'https://api.wavespeed.ai/api/v3/model/price');
    assert.ok(ask, 'the price API was asked');
    assert.equal(ask.body.model_id, 'bytedance/seedream-v5.5/edit');
    assert.equal(ask.body.input.images.length, 2);
    assert.equal(ask.body.input.images[1], IN('b'));
    assert.equal(typeof ask.body.input.images[0], 'string');
    assert.ok(!ask.body.input.images[0].includes(e.cwd), 'no local path is sent');
    assert.equal(e.calls.filter((c) => c.method === 'POST' && /media\/upload/.test(c.url)).length, 0, 'nothing is uploaded to ask a price');
  });

  test('when the price API refuses, the bundled price (with fees) is used', async (t) => {
    const e = envFor(t, ['wavespeed']);
    const r = await quote(e, 'seedream-5.5', ...imageFlags(IN('a'), IN('b')));
    const q = quoteBy(r).wavespeed;
    approx(q.usd, 0.0342);
    assert.equal(q.source, 'bundled');
  });

  test('fal\'s unit price is read for the edit endpoint', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('fal'),
      routes: routesFor({ fal: { live: { status: 200, json: { prices: [], next_cursor: null, has_more: false } } } }) });
    const r = await quote(e, 'seedream-5.5', '--aspect', '1:1', ...imageFlags(IN('a')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const asked = e.calls.filter((c) => c.url.startsWith('https://api.fal.ai/v1/models/pricing'))
      .flatMap((c) => new URL(c.url).searchParams.getAll('endpoint_id'));
    assert.ok(asked.includes('bytedance/seedream/v5.5/edit'), `asked for ${asked.join(', ')}`);
    assert.ok(!asked.includes('bytedance/seedream/v5.5/text-to-image'));
  });

  test('Higgsfield is asked for the text-to-image estimate, and its answer is the price (no fee is added)', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('higgsfield'),
      routes: routesFor({ higgsfield: { live: higgsfieldEstimate(0.06) } }) });
    const r = await quote(e, 'seedream-5-pro', ...imageFlags(IN('a'), IN('b'), IN('c')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const asked = e.calls.filter((c) => c.url.startsWith('https://api.higgsfield.ai/estimate/'));
    assert.deepEqual(asked.map((c) => c.url), ['https://api.higgsfield.ai/estimate/bytedance/seedream/v5.0/pro/text-to-image']);
    const q = quoteBy(r).higgsfield;
    approx(q.usd, 0.06);
    assert.notEqual(q.source, 'bundled');
  });

  test('Kie\'s price list is matched on edit rows: a text-to-image row is not used for an edit', async (t) => {
    const e = createEnvironment(t, { dataDir: SNAPSHOT_DATA_DIR, env: keysFor('kie'),
      routes: [...routesFor('kie').filter((x) => x.url !== LIST_URL),
        listRoute([row('seedream 5.5, Text to image, 1K', { usd: 0.5, unit: 'per image' })])] });
    const r = await quote(e, 'seedream-5.5', ...imageFlags(IN('a'), IN('b')));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const q = quoteBy(r).kie;
    approx(q.usd, 0.0324);
    assert.equal(q.source, 'bundled');
  });
});
