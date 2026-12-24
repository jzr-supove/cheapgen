// Shared pieces for the tests of Kie's Seedance entries and of Seedance 2.6: the price tables of
// docs/features/kie-seedance-2-6/spec.md, price rows built from them, a frozen data dir holding the
// REAL models.json and frame-sizes.json next to those rows (the daily refresh rewrites
// data/prices.json, so arithmetic is checked here), and Kie's recorded price-list rows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DATA_DIR } from '../../src/catalog.js';
import { fixture } from './providers.js';

export const DATED = '2026-12-22';
/** The day a model's rates below were read from the providers. */
export const datedOf = (model) => (model === 'seedance-2.6-flash' ? '2026-12-24' : DATED);
export const NOW = '2026-12-22T12:00:00Z';

export const FAMILY_2_0 = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0'];
/** The models Kie edits and extends. */
export const KIE_EDITS = ['seedance-2.5-flash', 'seedance-2.5', 'seedance-2.6-flash', 'seedance-2.6'];
export const KIE_MODELS = [...FAMILY_2_0, ...KIE_EDITS];

export const KIE_IDS = {
  'seedance-2.0-mini': 'bytedance/seedance-2-mini',
  'seedance-2.0-fast': 'bytedance/seedance-2-fast',
  'seedance-2.0': 'bytedance/seedance-2',
  'seedance-2.5-flash': 'bytedance/seedance-2-5-flash',
  'seedance-2.5': 'bytedance/seedance-2-5',
  'seedance-2.6-flash': 'bytedance/seedance-2-6-flash',
  'seedance-2.6': 'bytedance/seedance-2-6',
};

/** Kie, USD per second: [no input video, with input video]. */
export const KIE_RATES = {
  'seedance-2.0-mini': { '480p': [0.019, 0.012], '720p': [0.041, 0.025] },
  'seedance-2.0-fast': { '480p': [0.059, 0.034], '720p': [0.124, 0.075] },
  'seedance-2.0': { '480p': [0.095, 0.057], '720p': [0.205, 0.125], '1080p': [0.51, 0.31], '4k': [1.04, 0.64] },
  'seedance-2.5-flash': { '480p': [0.0925, 0.0575], '720p': [0.205, 0.1275] },
  'seedance-2.5': { '480p': [0.14, 0.085], '720p': [0.315, 0.19], '1080p': [0.79, 0.475], '4k': [1.255, 0.775] },
  'seedance-2.6-flash': { '720p': [0.11, 0.066], '1080p': [0.226, 0.136] },
  'seedance-2.6': { '720p': [0.3325, 0.2025], '1080p': [0.8375, 0.5025], '4k': [1.335, 0.8275] },
};

/** The exact name of a row in Kie's price list. Kie spells each family's rows differently. */
export function kieDescription(model, resolution, withVideo) {
  const res = resolution === '4k' ? '4K' : resolution;
  const plain = withVideo ? 'with video' : 'no video';
  if (model === 'seedance-2.0-mini') return `bytedance/seedance-2-mini, ${res.toUpperCase()} ${plain}`;
  if (model === 'seedance-2.0-fast') return `bytedance/seedance-2 fast, ${res} ${plain} input`;
  if (model === 'seedance-2.0') return `bytedance/seedance-2, ${res} ${plain} input`;
  return `${KIE_IDS[model]}, ${res} ${plain}`;
}

const two = (a, b) => ({ '720p': a, '1080p': b });
const three = (a, b, c) => ({ '720p': a, '1080p': b, '4k': c });

/** The 2.6 models on the other providers: [pricing type, [mode, with input video, rate per resolution]...]. */
const RATES_2_6 = {
  replicate: ['perSecond', ['*', false, { '720p': 0.2527, '4k': 1.22 }], ['*', true, { '720p': 1.0584, '4k': 5.08 }]],
  wavespeed: ['perSecond', ['*', false, three(0.342, 0.855, 1.368)], ['*', true, three(0.207, 0.5175, 0.828)],
    ['video-extend', false, three(0.207, 0.5175, 0.828)], ['video-edit', false, three(0.414, 1.035, 1.656)]],
  fal: ['perToken', ['*', false, three(0.0234, 0.0256, 0.0104)], ['*', true, three(0.014, 0.0154, 0.0064)],
    ['video-edit', false, three(0.014, 0.0154, 0.0064)], ['video-extend', false, three(0.014, 0.0154, 0.0064)]],
  openrouter: ['perToken', ['*', false, three(0.0117, 0.0128, 0.0052)], ['*', true, three(0.007, 0.0077, 0.0032)]],
  krea: ['perToken', ['*', false, three(0.0113, 0.0124, 0.005)], ['*', true, three(0.0068, 0.0074, 0.0031)]],
};
const RATES_2_6_FLASH = {
  replicate: ['perSecond', ['*', false, two(0.1015, 0.2041)], ['*', true, two(0.4234, 0.8506)]],
  wavespeed: ['perSecond', ['*', false, two(0.144, 0.288)], ['*', true, two(0.0855, 0.171)],
    ['video-extend', false, two(0.0855, 0.171)], ['video-edit', false, two(0.171, 0.342)]],
  fal: ['perToken', ['*', false, two(0.0094, 0.0084)], ['*', true, two(0.0056, 0.005)],
    ['video-edit', false, two(0.0056, 0.005)], ['video-extend', false, two(0.0056, 0.005)]],
  openrouter: ['perToken', ['*', false, two(0.0047, 0.0042)], ['*', true, two(0.0028, 0.0025)]],
  krea: ['perToken', ['*', false, two(0.0045, 0.004)], ['*', true, two(0.0027, 0.0024)]],
};
export const OTHER_RATES = { 'seedance-2.6': RATES_2_6, 'seedance-2.6-flash': RATES_2_6_FLASH };

export const whenOf = (resolution, withVideo) => (withVideo ? { resolution, videoInput: true } : { resolution });

/** Every Kie Seedance row the spec lists: { provider, model, mode, when, usd, description }. */
export function kieSpecRows() {
  const rows = [];
  for (const [model, byRes] of Object.entries(KIE_RATES)) {
    for (const [res, [plain, withVideo]] of Object.entries(byRes)) {
      const add = (mode, video, usd) => rows.push({ provider: 'kie', model, mode, when: whenOf(res, mode === '*' && video),
        video, usd, description: kieDescription(model, res, video) });
      add('*', false, plain);
      add('*', true, withVideo);
      if (KIE_EDITS.includes(model)) {
        add('video-edit', true, withVideo);
        add('video-extend', true, withVideo);
      }
    }
  }
  return rows;
}

/** Every row of the 2.6 models on the other providers, in the same shape. */
export function otherSpecRows() {
  return Object.entries(OTHER_RATES).flatMap(([model, byProvider]) => Object.entries(byProvider)
    .flatMap(([provider, [type, ...groups]]) => groups.flatMap(([mode, withVideo, rates]) => Object.entries(rates)
      .map(([res, usd]) => ({ provider, model, mode, when: whenOf(res, withVideo), type, video: withVideo || mode !== '*', usd })))));
}

/** The spec's rows in the shape of data/prices.json. */
function priceEntries() {
  const entry = (r, pricing, extra = {}) => ({ provider: r.provider, model: r.model, mode: r.mode, when: r.when, pricing,
    sourceUrl: 'https://example.test/price-source', verifiedOn: DATED, ...extra });
  const billed = (r) => (r.video ? { billedSeconds: 'inputPlusOutput' } : {});
  const kie = kieSpecRows().map((r) => entry(r, { type: 'perSecond', usd: r.usd, ...billed(r) },
    { live: { kieDescription: r.description } }));
  const others = otherSpecRows().map((r) => entry(r, r.type === 'perToken'
    ? { type: r.type, usdPer1kTokens: r.usd, fps: 24, ...billed(r) } : { type: r.type, usd: r.usd, ...billed(r) }));
  return [...kie, ...others];
}

/** Real models.json and frame-sizes.json next to the spec's prices, with a trailing slash. */
export const SPEC_DATA_DIR = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-seedance-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(DEFAULT_DATA_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries: priceEntries() }));
  return dir + path.sep;
})();

/** Kie's recorded Seedance price-list rows (a fresh copy). */
export const kieListRows = () => fixture('kie', 'price-list-seedance').records;
