// Shared pieces for the tests of Seedance 2.5 draft mode (docs/features/seedance-draft-mode/spec.md):
// a frozen data dir (the REAL models.json and frame-sizes.json next to fixed seedance-2.5 price rows,
// because the daily refresh rewrites data/prices.json), the finishing requests of the spec, and fake
// routes that give every submit a new job id, so a draft and its finished video stay apart.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DEFAULT_DATA_DIR } from '../../src/catalog.js';
import { createEnvironment, keysFor, PROMPT } from './harness.js';
import { fixture, routesFor, submitCalls, providerOfCall } from './providers.js';
import { KIE_RATES } from './seedance.js';

export const MODEL = 'seedance-2.5';
export const NOW = '2026-12-22T12:00:00Z';
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The providers that make drafts, with the days a draft stays finishable. */
export const DAYS = { kie: 7, fal: 14, higgsfield: 7, krea: 14 };
export const DRAFT_PROVIDERS = Object.keys(DAYS);
export const OTHER_PROVIDERS = ['replicate', 'wavespeed', 'openrouter'];

/** The id a draft's finishing request carries on fal: it comes from the draft's result, not the job. */
export const FAL_DRAFT_ID = 'fal-draft-0001';

/** The nth job id each provider's fake hands out. The first is the draft, later ones the finishing jobs. */
export const NATIVE_ID = {
  kie: (n) => `task_kie_00${n}`,
  fal: (n) => `fal_req_00${n}`,
  higgsfield: (n) => `5f1b6d0e-7a53-4c1e-9d0a-3e2f4a6b7c8${n}`,
  krea: (n) => `krea-job-000${n}`,
};
export const jobId = (provider, n = 1) => `${provider}:${NATIVE_ID[provider](n)}`;

/** The finishing request of each provider, from the spec's table. */
export const FINISH = {
  kie: {
    url: 'https://api.kie.ai/api/v1/jobs/createTask',
    body: (resolution) => ({ model: 'bytedance/seedance-2-5-draft', input: { draft_task_id: NATIVE_ID.kie(1), resolution, output_format: 'mp4' } }),
  },
  fal: {
    url: 'https://queue.fal.run/bytedance/seedance-2.5/draft/complete',
    body: (resolution) => ({ draft_id: FAL_DRAFT_ID, resolution }),
  },
  higgsfield: {
    url: 'https://api.higgsfield.ai/bytedance/seedance-2.5/finalize-draft',
    body: (resolution) => ({ draft_id: NATIVE_ID.higgsfield(1), resolution }),
  },
  krea: {
    url: 'https://api.krea.ai/generate/video/bytedance/seedance-2-5',
    body: (resolution) => ({ draft_job_id: NATIVE_ID.krea(1), resolution }),
  },
};

/** Status fixtures by provider: finished, still going, failed. */
export const STATE = {
  kie: { done: 'success', running: 'generating', failed: 'fail' },
  fal: { done: 'completed', running: 'in-progress', failed: 'completed-error' },
  higgsfield: { done: 'completed-video', running: 'in-progress', failed: 'failed' },
  krea: { done: 'completed', running: 'processing', failed: 'failed' },
};

// ---------------------------------------------------------------------------------------------
// frozen prices

const RES = ['480p', '720p', '1080p', '4k'];

function priceEntries() {
  const rows = [];
  const add = (provider, mode, resolution, videoInput, pricing) => rows.push({ provider, model: MODEL, mode,
    when: { resolution, ...(videoInput ? { videoInput: true } : {}) }, pricing,
    sourceUrl: 'https://example.test/price-source', verifiedOn: '2026-12-22' });
  const both = { billedSeconds: 'inputPlusOutput' };

  for (const resolution of RES) {
    const [plain, withVideo] = KIE_RATES[MODEL][resolution];
    add('kie', '*', resolution, false, { type: 'perSecond', usd: plain });
    add('kie', '*', resolution, true, { type: 'perSecond', usd: withVideo, ...both });
    for (const mode of ['video-edit', 'video-extend']) add('kie', mode, resolution, false, { type: 'perSecond', usd: withVideo, ...both });
  }

  const fal = { '480p': [0.0214, 0.0128], '720p': [0.0214, 0.0128], '1080p': [0.0234, 0.014], '4k': [0.0094, 0.0058] };
  const krea = { '480p': [0.0107, 0.0064], '720p': [0.0107, 0.0064], '1080p': [0.0117, 0.007], '4k': [0.0047, 0.0029] };
  const token = (usdPer1kTokens, extra = {}) => ({ type: 'perToken', usdPer1kTokens, fps: 24, ...extra });
  for (const resolution of RES) {
    const [plain, withVideo] = fal[resolution];
    add('fal', '*', resolution, false, token(plain));
    add('fal', '*', resolution, true, token(withVideo, both));
    add('fal', 'video-edit', resolution, false, token(withVideo, both));
    add('fal', 'video-extend', resolution, false, token(withVideo, { ...both, maxBilledInputSeconds: 30.2 }));
    add('krea', '*', resolution, false, token(krea[resolution][0]));
    add('krea', '*', resolution, true, token(krea[resolution][1],
      { ...both, minInputShareOfOutput: 2 / 3, inputRoundsUp: true }));
  }

  // Higgsfield's 4k rows are the spec's: used only to finish a draft.
  const hf = { '480p': [0.1177, 0.1387], '720p': [0.2647, 0.3264], '1080p': [0.6518, 0.7858], '4k': [1.1052, 1.2309] };
  for (const resolution of RES) {
    const [plain, withVideo] = hf[resolution];
    add('higgsfield', '*', resolution, false, { type: 'perSecond', usd: plain });
    add('higgsfield', '*', resolution, true, { type: 'perSecond', usd: withVideo });
    add('higgsfield', 'video-edit', resolution, false, { type: 'perSecond', usd: withVideo, billedSeconds: 'input',
      minBilledInputSeconds: 4, inputRoundsUp: true });
    add('higgsfield', 'video-extend', resolution, false, { type: 'perSecond', usd: withVideo });
  }

  // Providers without drafts. OpenRouter is by far the cheapest, so a draft routed to it would show.
  add('replicate', '*', '480p', false, { type: 'perSecond', usd: 0.2 });
  add('wavespeed', '*', '480p', false, { type: 'perSecond', usd: 0.15 });
  add('openrouter', '*', '480p', false, { type: 'perSecond', usd: 0.001 });
  return rows;
}

/** Real models.json and frame-sizes.json next to the fixed prices, with a trailing slash. */
export const DRAFT_DATA_DIR = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-draft-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(DEFAULT_DATA_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries: priceEntries() }));
  return dir + path.sep;
})();

// ---------------------------------------------------------------------------------------------
// routes

const SUBMIT = {
  kie: { url: 'https://api.kie.ai/api/v1/jobs/createTask',
    answer: (id) => ({ ...fixture('kie', 'create-success'), data: { taskId: id, recordId: id } }) },
  fal: { url: /^https:\/\/queue\.fal\.run\//,
    answer: (id) => ({ request_id: id, status: 'IN_QUEUE',
      status_url: `https://queue.fal.run/bytedance/seedance-2.5/requests/${id}/status`,
      response_url: `https://queue.fal.run/bytedance/seedance-2.5/requests/${id}` }) },
  higgsfield: { url: /^https:\/\/api\.higgsfield\.ai\/(?!estimate\/|files\/)[^?]+$/,
    answer: (id) => ({ status: 'queued', request_id: id, status_url: `https://api.higgsfield.ai/requests/${id}/status` }) },
  krea: { url: /^https:\/\/api\.krea\.ai\/generate\/video\//, answer: (id) => ({ job_id: id, status: 'queued' }) },
};

/**
 * A route builder that keeps counting job ids across calls, so routes can be swapped mid-test.
 * Takes `{ provider: options }` with the options of test/helpers/providers.js, plus `id: n` (every
 * submit answers with the nth id) and, for fal, `draftId` (null: a result without one).
 */
export function draftRouter() {
  const count = {};
  return (spec) => {
    const first = [];
    for (const [provider, o] of Object.entries(spec)) {
      const submit = SUBMIT[provider];
      if (!submit) continue;
      if (o.submit === undefined) {
        first.push({ method: 'POST', url: submit.url, responses: [() => {
          count[provider] = (count[provider] ?? 0) + 1;
          return { status: 200, json: submit.answer(NATIVE_ID[provider](o.id ?? count[provider])) };
        }] });
      }
      if (provider === 'fal') {
        const { draft_id: recorded, ...result } = fixture('fal', 'result-draft');
        const draftId = o.draftId === undefined ? recorded : o.draftId;
        first.push({ method: 'GET', url: /^https:\/\/queue\.fal\.run\/.+\/requests\/[^/?]+$/, status: 200,
          json: { ...result, ...(draftId === null ? {} : { draft_id: draftId }) } });
      }
    }
    return [...first, ...routesFor(spec)];
  };
}

// ---------------------------------------------------------------------------------------------
// environment

/**
 * A CLI environment on the fixed prices with the given providers connected and faked.
 * `e.routes(spec)` swaps the fakes (same providers, new options) without restarting the job ids.
 */
export function draftEnv(t, providers = DRAFT_PROVIDERS, options = {}) {
  const router = draftRouter();
  const spec = Object.fromEntries(providers.map((p) => [p, {}]));
  const { routes: initial = {}, env = {}, ...rest } = options;
  const e = createEnvironment(t, { dataDir: DRAFT_DATA_DIR, now: NOW, env: { ...keysFor(...providers), ...env }, ...rest,
    routes: router({ ...spec, ...initial }) });
  e.routes = (changes = {}) => e.setRoutes(router({ ...spec, ...changes }));
  return e;
}

export const runDraftArgs = (...extra) => ['run', MODEL, '--prompt', PROMPT, '--json', '--draft', ...extra];

/** Submits a draft on `provider` (with --yes) and returns the run's JSON. */
export async function makeDraft(e, provider, ...flags) {
  const r = await e.run(runDraftArgs('--provider', provider, '--yes', ...flags));
  assert.equal(r.code, 0, `making a draft on ${provider}: ${r.stdout}${r.stderr}`);
  return r.json;
}

/** `cheapgen finish <job> --json ...`. `calls` holds only the requests this command made. */
export async function finish(e, job, ...flags) {
  const mark = e.calls.length;
  const r = await e.run(['finish', job, '--json', ...flags]);
  return { ...r, calls: e.calls.slice(mark) };
}

/** A finish that must succeed. */
export async function finishOk(e, job, ...flags) {
  const r = await finish(e, job, ...flags);
  assert.equal(r.code, 0, `finish ${job} ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
  return r;
}

/** Every request that creates a job, among `calls`. */
export const submits = (calls) => submitCalls(calls);
export const submitProviders = (calls) => submitCalls(calls).map(providerOfCall);
