// Shared pieces for the OpenRouter and Krea tests: the REAL catalog (these providers' entries and
// price rows live only in data/, not in the frozen snapshot), canonical requests, adapter contexts
// over a fake fetch, and the model tables the spec lists.
import os from 'node:os';
import assert from 'node:assert/strict';
import { loadCatalog, DEFAULT_DATA_DIR } from '../../src/catalog.js';
import { buildCanonicalRequest } from '../../src/request.js';
import { ADAPTERS } from '../../src/providers/index.js';
import { createFakeFetch } from './fake-fetch.js';
import { PROMPT } from './harness.js';

export const catalog = loadCatalog(DEFAULT_DATA_DIR);
export const REAL_DATA_DIR = DEFAULT_DATA_DIR;
export const NOW = new Date('2026-12-21T12:00:00Z');

export const MODELS = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5'];
export const FAMILY_2_0 = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0'];
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A canonical request on the real catalog; `flags` are the CLI flags by name (res, duration, aspect, image ...). */
export const request = (model, flags = {}, cwd = os.tmpdir()) => buildCanonicalRequest(model,
  { prompt: PROMPT, res: '720p', duration: '5', aspect: '16:9', ...flags }, catalog, { cwd, requirePrompt: false });

/** The provider's entry for a model in data/models.json; fails with a clear message when it is missing. */
export function entryOf(model, provider) {
  const entry = catalog.models[model]?.providers?.[provider];
  assert.ok(entry, `data/models.json has no ${provider} entry for ${model}`);
  return entry;
}

/** The adapter, failing with a clear message when it isn't registered. */
export function adapterOf(id) {
  assert.ok(ADAPTERS[id], `the ${id} adapter is registered in ADAPTERS`);
  return ADAPTERS[id];
}

/**
 * An adapter context over a fake fetch and a fake clock that sleeping advances. `sleeps` records
 * every sleep; the clock starts at NOW.
 */
export function adapterCtx(routes = [], { key = 'test-provider-key-ZZZZ9999' } = {}) {
  const fake = createFakeFetch(routes);
  const clock = { ms: NOW.getTime() };
  const sleeps = [];
  const ctx = { key, fetch: fake.fetch, memo: new Map(), now: () => new Date(clock.ms),
    sleep: async (ms) => { sleeps.push(ms); clock.ms += ms; } };
  return { ctx, fake, clock, sleeps, calls: fake.calls };
}

/** The error a promise rejects with; fails when it doesn't reject. */
export const failureOf = async (promise) => {
  try { await promise; } catch (err) { return err; }
  return assert.fail('expected the call to reject');
};

/** The Seedance rate each provider charges, USD per 1,000 tokens, from the spec's Prices table. */
export const RATES = {
  'seedance-2.0-mini': { base: { '480p': 0.0035, '720p': 0.0035 }, video: { '480p': 0.0021, '720p': 0.0021 } },
  'seedance-2.0-fast': { base: { '480p': 0.0056, '720p': 0.0056 }, video: { '480p': 0.0033, '720p': 0.0033 } },
  'seedance-2.0': {
    base: { '480p': 0.007, '720p': 0.007, '1080p': 0.0077, '4k': 0.004 },
    video: { '480p': 0.0043, '720p': 0.0043, '1080p': 0.0047, '4k': 0.0024 },
  },
  'seedance-2.5-flash': { base: { '480p': 0.007, '720p': 0.007 }, video: { '480p': 0.0043, '720p': 0.0043 } },
  'seedance-2.5': {
    base: { '480p': 0.0107, '720p': 0.0107, '1080p': 0.0117, '4k': 0.0047 },
    video: { '480p': 0.0064, '720p': 0.0064, '1080p': 0.007, '4k': 0.0029 },
  },
};

/** The resolutions each provider offers for each model (the 54 price rows are half of these, twice). */
export const RESOLUTIONS = {
  openrouter: {
    'seedance-2.0-mini': ['480p', '720p'], 'seedance-2.0-fast': ['480p', '720p'], 'seedance-2.0': ['480p', '720p', '1080p', '4k'],
    'seedance-2.5-flash': ['480p', '720p'], 'seedance-2.5': ['480p', '720p', '1080p'],
  },
  krea: {
    'seedance-2.0-mini': ['480p', '720p'], 'seedance-2.0-fast': ['480p', '720p'], 'seedance-2.0': ['480p', '720p', '1080p', '4k'],
    'seedance-2.5-flash': ['480p', '720p'], 'seedance-2.5': ['480p', '720p', '1080p', '4k'],
  },
};

/** Tokens of one clip as the providers bill them: width x height x seconds x 24 / 1024. */
export const tokens = ([w, h], seconds) => (w * h * seconds * 24) / 1024;
