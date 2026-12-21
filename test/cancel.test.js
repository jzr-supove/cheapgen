// cheapgen cancel <job>: asks the provider to stop a job, on the providers that have a way to.
// Each answer becomes an outcome: "cancelled" (it hadn't started), "requested" (it was running and
// the provider was asked to stop it) or "too_late" (it had finished, or on Higgsfield, started).
// Kie and WaveSpeed have no cancel API. Fake providers only; nothing is sent anywhere.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createEnvironment, keysFor } from './helpers/harness.js';

const FAL_ENDPOINT = 'bytedance/seedance-2.0/reference-to-video';
const FAL_CANCEL = 'https://queue.fal.run/bytedance/seedance-2.0/requests/req_1/cancel';
const REP_CANCEL = 'https://api.replicate.com/v1/predictions/pred_1/cancel';
const HF_CANCEL = 'https://api.higgsfield.ai/requests/hf_1/cancel';

function env(t, provider, routes) {
  const e = createEnvironment(t, { env: keysFor(provider), routes });
  e.writeSpendLines([
    { at: '2026-11-21T10:00:00Z', event: 'submitted', job: 'fal:req_1', model: 'seedance-2.0', params: {}, estimateUsd: 1,
      priceSource: 'bundled', meta: { endpoint: FAL_ENDPOINT,
        statusUrl: 'https://queue.fal.run/bytedance/seedance-2.0/requests/req_1/status',
        responseUrl: 'https://queue.fal.run/bytedance/seedance-2.0/requests/req_1' } },
  ]);
  return e;
}
const cancel = (e, job) => e.run(['cancel', job, '--json']);

describe('Replicate', () => {
  for (const [status, outcome] of [['canceled', 'cancelled'], ['processing', 'requested'], ['starting', 'requested'],
    ['succeeded', 'too_late'], ['failed', 'too_late']]) {
    test(`answer "${status}" is ${outcome}`, async (t) => {
      const e = env(t, 'replicate', [{ method: 'POST', url: REP_CANCEL, json: { id: 'pred_1', status } }]);
      const r = await cancel(e, 'replicate:pred_1');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual([r.json.job, r.json.provider, r.json.outcome], ['replicate:pred_1', 'replicate', outcome]);
      assert.equal(typeof r.json.message, 'string');
      const sent = r.calls.filter((c) => c.url === REP_CANCEL);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].headers.authorization?.startsWith('Bearer '), true);
    });
  }

  // Replicate's billing page: a cancelled run of an official model "may still be charged" for the
  // time it ran. The prediction it returns says whether it had started (started_at).
  test('answer "canceled" for a prediction that had started is requested: the time it ran may be charged', async (t) => {
    const e = env(t, 'replicate', [{ method: 'POST', url: REP_CANCEL,
      json: { id: 'pred_1', status: 'canceled', started_at: '2026-11-21T10:00:05Z' } }]);
    const r = await cancel(e, 'replicate:pred_1');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.outcome, 'requested');
    assert.match(r.json.message, /charged/);
  });

  test('answer "canceled" with started_at null is cancelled', async (t) => {
    const e = env(t, 'replicate', [{ method: 'POST', url: REP_CANCEL, json: { id: 'pred_1', status: 'canceled', started_at: null } }]);
    const r = await cancel(e, 'replicate:pred_1');
    assert.equal(r.json.outcome, 'cancelled');
  });
});

describe('fal', () => {
  for (const [status, json, outcome] of [[200, { status: 'OK' }, 'cancelled'], [202, { status: 'CANCELLATION_REQUESTED' }, 'requested'],
    [400, { status: 'ALREADY_COMPLETED' }, 'too_late']]) {
    test(`HTTP ${status} is ${outcome}, sent as PUT to the app's cancel URL`, async (t) => {
      const e = env(t, 'fal', [{ method: 'PUT', url: FAL_CANCEL, status, json }]);
      const r = await cancel(e, 'fal:req_1');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.outcome, outcome);
      assert.equal(r.calls.filter((c) => c.method === 'PUT' && c.url === FAL_CANCEL).length, 1);
    });
  }

  test('a fal job that is not in the spend log can\'t be cancelled: its endpoint is unknown', async (t) => {
    const e = env(t, 'fal', []);
    const r = await cancel(e, 'fal:other_9');
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /spend log/);
    assert.equal(r.calls.length, 0);
  });
});

describe('Higgsfield', () => {
  test('a queued job is cancelled and refunded', async (t) => {
    const e = env(t, 'higgsfield', [{ method: 'POST', url: HF_CANCEL, status: 202, body: '' }]);
    const r = await cancel(e, 'higgsfield:hf_1');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.outcome, 'cancelled');
    assert.match(r.json.message, /refund/i);
  });

  for (const status of [400, 409, 422]) {
    test(`HTTP ${status}: too late, only a queued request can be cancelled`, async (t) => {
      const e = env(t, 'higgsfield', [{ method: 'POST', url: HF_CANCEL, status, json: { detail: 'Request is not queued' } }]);
      const r = await cancel(e, 'higgsfield:hf_1');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(r.json.outcome, 'too_late');
      assert.match(r.json.message, /queued/);
    });
  }

  test('HTTP 404: no such request, exit 1', async (t) => {
    const e = env(t, 'higgsfield', [{ method: 'POST', url: HF_CANCEL, status: 404, json: { detail: 'Not found' } }]);
    const r = await cancel(e, 'higgsfield:hf_1');
    assert.equal(r.code, 1, r.stdout + r.stderr);
  });
});

describe('providers with no cancel API, and usage', () => {
  for (const provider of ['kie', 'wavespeed']) {
    test(`${provider}: exit 3, nothing is sent`, async (t) => {
      const e = env(t, provider, []);
      const r = await cancel(e, `${provider}:task_1`);
      assert.equal(r.code, 3, r.stdout + r.stderr);
      assert.match(r.stderr + r.stdout, /no way to cancel/);
      assert.equal(r.calls.length, 0);
    });
  }

  test('a job id is required; an unknown provider is a usage error', async (t) => {
    const e = env(t, 'replicate', []);
    assert.equal((await e.run(['cancel'])).code, 2);
    assert.equal((await e.run(['cancel', 'nope:1'])).code, 2);
  });

  test('a provider error other than the ones above is exit 1', async (t) => {
    const e = env(t, 'replicate', [{ method: 'POST', url: REP_CANCEL, status: 500, json: { detail: 'boom' } }]);
    const r = await cancel(e, 'replicate:pred_1');
    assert.equal(r.code, 1, r.stdout + r.stderr);
  });

  test('nothing is written to the spend log', async (t) => {
    const e = env(t, 'replicate', [{ method: 'POST', url: REP_CANCEL, json: { id: 'pred_1', status: 'canceled' } }]);
    const before = e.spendText();
    await cancel(e, 'replicate:pred_1');
    assert.equal(e.spendText(), before);
  });
});
