// --seed N: a strict option. Only providers that document a seed field for the model (and mode)
// are candidates; the others are listed as unavailable with a reason that names --seed. The seed
// goes into the provider's request as `seed`. A request without --seed sends no seed field.
//
// Who takes a seed, from the providers' own schemas:
// - Seedance: Replicate on all four of its models, every mode; fal on the 2.5 models, on the
//   reference-to-video endpoint only (which also edits and extends).
// - FLUX 2 Pro: Replicate, WaveSpeed and fal, generating and editing.
// - Nano Banana Pro and 2.1: fal, generating and editing.
// - On Kie and Higgsfield, only MAGI-2 (test/magi-2.test.js). Seedream on no provider.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { envFor, quote, dry, inputOf, unavailableIds } from './helpers/image-edit.js';
import { buildCanonicalRequest, logParams, describeRequest } from '../src/request.js';
import { loadCatalog } from '../src/catalog.js';

const ALL = ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'];
const IMG = (name) => `https://img.cheapgen-test.example/in/${name}.png`;
const catalog = loadCatalog();
const candidates = (r) => {
  assert.equal(r.code, 0, `the quote failed: ${r.stdout}${r.stderr}`);
  return r.json.quotes.map((q) => q.provider).sort();
};
const reasonOf = (r, provider) => r.json.unavailable.find((u) => u.provider === provider)?.reason ?? '';

describe('--seed is checked before anything is sent', () => {
  for (const bad of ['-1', 'abc', '1.5', '2147483648', '']) {
    test(`--seed "${bad}" is a usage error that names --seed`, async (t) => {
      const e = envFor(t, ALL);
      const r = await e.run(['run', 'flux-2-pro', '--prompt', 'a cat', '--seed', bad, '--dry-run']);
      assert.equal(r.code, 2, r.stdout + r.stderr);
      assert.match(r.stderr, /--seed/);
      assert.equal(r.calls.length, 0);
    });
  }

  test('0 and 2147483647 are accepted, as integers on the request', () => {
    for (const seed of ['0', '2147483647']) {
      const r = buildCanonicalRequest('flux-2-pro', { prompt: 'a cat', seed }, catalog, { cwd: process.cwd() });
      assert.equal(r.seed, Number(seed));
    }
  });

  test('without --seed the request has no seed', () => {
    const r = buildCanonicalRequest('flux-2-pro', { prompt: 'a cat' }, catalog, { cwd: process.cwd() });
    assert.equal('seed' in r, false);
  });

  test('the parameters and the one-line description show the seed', () => {
    const r = buildCanonicalRequest('seedance-2.0', { prompt: 'a cat', seed: '42' }, catalog, { cwd: process.cwd() });
    assert.equal(logParams(r).seed, 42);
    assert.match(describeRequest(r), /seed 42/);
    const plain = buildCanonicalRequest('seedance-2.0', { prompt: 'a cat' }, catalog, { cwd: process.cwd() });
    assert.equal('seed' in logParams(plain), false);
    assert.doesNotMatch(describeRequest(plain), /seed \d/);
  });
});

describe('only providers that take a seed are candidates', () => {
  const cases = [
    ['seedance-2.0', [], ['replicate']],
    ['seedance-2.0-mini', [], ['replicate']],
    ['seedance-2.5', [], ['replicate']],
    ['seedance-2.5', ['--ref-image', IMG('hero')], ['fal', 'replicate']],
    ['seedance-2.5-flash', ['--ref-image', IMG('hero')], ['fal']],
    ['flux-2-pro', [], ['fal', 'replicate', 'wavespeed']],
    ['flux-2-pro', ['--image', IMG('photo'), '--aspect', '1:1'], ['fal', 'replicate', 'wavespeed']],
    ['nano-banana-pro', [], ['fal']],
    ['nano-banana-2.1', ['--image', IMG('photo')], ['fal']],
  ];
  for (const [model, flags, expected] of cases) {
    test(`${model} ${flags.length ? flags[0] : ''} --seed 7: ${expected.join(', ')}`, async (t) => {
      const e = envFor(t, ALL);
      const r = await quote(e, model, '--prompt', 'a cat', '--seed', '7', ...flags);
      assert.deepEqual(candidates(r), expected);
      for (const p of unavailableIds(r)) {
        if (!expected.includes(p) && catalog.models[model].providers[p]) assert.match(reasonOf(r, p), /--seed/, p);
      }
    });
  }

  test('a model no provider takes a seed for: quote lists every provider with --seed, run fails naming --seed', async (t) => {
    const e = envFor(t, ALL);
    const q = await quote(e, 'seedream-5-lite', '--prompt', 'a cat', '--seed', '7');
    assert.deepEqual(candidates(q), []);
    for (const p of unavailableIds(q)) assert.match(reasonOf(q, p), /--seed/, p);
    const r = await e.run(['run', 'seedream-5-lite', '--prompt', 'a cat', '--seed', '7', '--dry-run', '--json']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /--seed/);
  });

  test('a provider pinned with --provider that takes no seed fails, naming --seed', async (t) => {
    const e = envFor(t, ALL);
    const r = await dry(e, 'flux-2-pro', 'kie', '--seed', '7');
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /--seed/);
  });

  test('without --seed every provider is a candidate as before', async (t) => {
    const e = envFor(t, ALL);
    assert.deepEqual(candidates(await quote(e, 'flux-2-pro', '--prompt', 'a cat')), ['fal', 'kie', 'replicate', 'wavespeed']);
  });
});

describe('the seed goes into the request as `seed`', () => {
  const cases = [
    ['seedance-2.0', 'replicate', []],
    ['seedance-2.5', 'fal', ['--ref-image', IMG('hero')]],
    ['flux-2-pro', 'replicate', []],
    ['flux-2-pro', 'wavespeed', ['--image', IMG('photo'), '--aspect', '1:1']],
    ['flux-2-pro', 'fal', []],
    ['nano-banana-pro', 'fal', []],
  ];
  for (const [model, provider, flags] of cases) {
    test(`${model} on ${provider}`, async (t) => {
      const e = envFor(t, [provider]);
      const withSeed = await dry(e, model, provider, '--seed', '42', ...flags);
      assert.equal(withSeed.code, 0, withSeed.stdout + withSeed.stderr);
      assert.equal(inputOf(withSeed).seed, 42);
      const without = await dry(e, model, provider, ...flags);
      assert.equal(without.code, 0, without.stdout + without.stderr);
      assert.equal('seed' in inputOf(without), false);
    });
  }
});
