// Draft mode over MCP (docs/features/seedance-draft-mode/spec.md): `quote` takes `draft`, the new
// `quote_finish` tool prices finishing a draft, and `run` starts that quote like any other. Runs on
// the fixed prices of test/helpers/draft.js with faked providers.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { approx, keysFor, PROMPT, quoteArgs } from './helpers/harness.js';
import { startMcp } from './helpers/mcp.js';
import {
  MODEL, NOW, DAY_MS, DAYS, DRAFT_PROVIDERS, FAL_DRAFT_ID, FINISH, STATE, DRAFT_DATA_DIR, jobId,
  draftRouter, submits,
} from './helpers/draft.js';

const DRAFT = { model: MODEL, prompt: PROMPT, draft: true };
const ELICIT = { elicitation: {} };
const ACCEPT = { action: 'accept', content: { confirm: true } };
const errorCode = (result) => result.structuredContent?.error?.code;

async function start(t, providers = DRAFT_PROVIDERS, { routes = {}, ...options } = {}) {
  const router = draftRouter();
  const spec = Object.fromEntries(providers.map((p) => [p, {}]));
  const h = await startMcp(t, { dataDir: DRAFT_DATA_DIR, now: NOW, env: keysFor(...providers),
    routes: router({ ...spec, ...routes }), ...options });
  h.useRoutes = (changes) => h.e.setRoutes(router({ ...spec, ...changes }));
  return h;
}

/** A tool call that must not be an error. */
async function ok(h, name, args) {
  const r = await h.call(name, args);
  assert.notEqual(r.isError, true, `${name}: ${JSON.stringify(r.structuredContent)}`);
  return r.structuredContent;
}

/** Quotes and runs a draft on `provider`, returning the job id. */
async function draft(h, provider) {
  const q = await ok(h, 'quote', { ...DRAFT, provider });
  // fal's draft is above the default $1 limit, so the draft is made from the command line with --yes.
  if (q.quotes.find((x) => x.provider === provider).usd > 1) {
    const r = await h.e.run(['run', MODEL, '--prompt', PROMPT, '--draft', '--provider', provider, '--yes', '--json']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return r.json.job;
  }
  return (await ok(h, 'run', { quoteId: q.quoteId })).job;
}

const spendSubmitted = (h) => h.e.spendLines().filter((l) => l.event === 'submitted');

describe('the tools', () => {
  async function tools(t) {
    const h = await start(t);
    await h.useLegacy();
    return (await h.request('tools/list')).result.tools;
  }

  test('quote takes draft, a boolean', async (t) => {
    const quote = (await tools(t)).find((x) => x.name === 'quote');
    assert.equal(quote.inputSchema.properties.draft?.type, 'boolean');
  });

  test('quote_finish comes after quote and takes a job and an optional resolution; it is read-only', async (t) => {
    const list = await tools(t);
    const names = list.map((x) => x.name);
    assert.equal(names[names.indexOf('quote') + 1], 'quote_finish', names.join(', '));
    const tool = list.find((x) => x.name === 'quote_finish');
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['job', 'resolution']);
    assert.deepEqual(tool.inputSchema.required, ['job']);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, true);
  });
});

describe('quote, run and wait_job with a draft', () => {
  test('quote with draft returns what `quote --draft` prints', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const { quoteId, expiresAt, ...q } = await ok(h, 'quote', DRAFT);
    assert.equal(q.params.draft, true);
    approx(q.quotes.find((x) => x.provider === 'kie').finishUsd['1080p'], 3.95);
    const cli = await h.e.run(quoteArgs(MODEL, '--prompt', PROMPT, '--draft'));
    assert.deepEqual(q, cli.json);
  });

  test('draft: false is an ordinary quote', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const q = await ok(h, 'quote', { ...DRAFT, draft: false, resolution: '480p' });
    assert.ok(!('draft' in q.params));
    assert.ok(q.quotes.every((x) => !('finishUsd' in x)));
  });

  test('draft at 720p is a usage error', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const r = await h.call('quote', { ...DRAFT, resolution: '720p' });
    assert.equal(r.isError, true);
    assert.equal(errorCode(r), 'usage');
    assert.match(r.structuredContent.error.message, /480p/);
  });

  test('run sends a draft and says until when it can be finished; so does wait_job', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const q = await ok(h, 'quote', { ...DRAFT, provider: 'kie' });
    const r = await ok(h, 'run', { quoteId: q.quoteId });
    assert.equal(Date.parse(r.draft.finishBefore), Date.parse(NOW) + DAYS.kie * DAY_MS);
    assert.equal(submits(h.e.calls)[0].body.input.draft, true);

    const w = await ok(h, 'wait_job', { job: r.job });
    assert.equal(w.state, 'succeeded');
    assert.equal(w.draft.finishBefore, r.draft.finishBefore);
  });

  test('job_status doesn\'t print fal\'s draft_id', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const job = await draft(h, 'fal');
    const r = await h.call('job_status', { job });
    assert.notEqual(r.isError, true, JSON.stringify(r));
    assert.equal(r.structuredContent.state, 'succeeded');
    assert.ok(!JSON.stringify(r).includes(FAL_DRAFT_ID));
  });
});

describe('quote_finish', () => {
  test('prices finishing and spends nothing', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const job = await draft(h, 'kie');
    const sent = submits(h.e.calls).length;
    const before = h.e.spendText();

    const q = await ok(h, 'quote_finish', { job });
    assert.equal(q.job, job);
    assert.equal(q.provider, 'kie');
    assert.equal(q.model, MODEL);
    assert.equal(q.params.resolution, '1080p');
    assert.equal(q.params.duration, 5);
    approx(q.estimateUsd, 3.95);
    assert.equal(q.priceSource, 'bundled');
    assert.equal(q.verifiedOn, '2026-12-22');
    assert.equal(q.limitUsd, 1);
    assert.equal(q.overLimit, true);
    assert.equal(q.needsConfirmation, true);
    assert.equal(typeof q.quoteId, 'string');
    assert.ok(Date.parse(q.expiresAt) > h.e.clock.ms && Date.parse(q.expiresAt) <= h.e.clock.ms + 10 * 60_000);

    assert.equal(submits(h.e.calls).length, sent, 'nothing submitted');
    assert.equal(h.e.spendText(), before, 'nothing logged');
  });

  test('resolution 4k, and no confirmation needed under the limit', async (t) => {
    const h = await start(t, DRAFT_PROVIDERS, { userConfig: { maxCostPerRun: 10 } });
    await h.useLegacy();
    const job = await draft(h, 'kie');
    const q = await ok(h, 'quote_finish', { job, resolution: '4k' });
    approx(q.estimateUsd, 6.275);
    assert.equal(q.params.resolution, '4k');
    assert.equal(q.overLimit, false);
    assert.equal(q.needsConfirmation, false);
  });

  test('refuses what finish refuses, with its error codes and no quote', async (t) => {
    const h = await start(t);
    await h.useLegacy();
    const job = await draft(h, 'kie');
    const plain = await ok(h, 'quote', { model: MODEL, prompt: PROMPT, resolution: '480p', provider: 'kie' });
    const ordinary = (await ok(h, 'run', { quoteId: plain.quoteId })).job;
    const sent = submits(h.e.calls).length;
    const refuses = async (args, code) => {
      const r = await h.call('quote_finish', args);
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.equal(errorCode(r), code, JSON.stringify(r.structuredContent));
      assert.equal(r.structuredContent.quoteId, undefined);
    };

    await refuses({ job: ordinary }, 'usage');
    await refuses({ job: 'kie:task_nobody' }, 'usage');
    await refuses({ job, resolution: '720p' }, 'usage');
    h.useRoutes({ kie: { states: [STATE.kie.running] } });
    await refuses({ job }, 'draft_not_ready');
    h.e.clock.ms += DAYS.kie * DAY_MS + 1000;
    await refuses({ job }, 'draft_expired');
    assert.equal(submits(h.e.calls).length, sent);
  });
});

describe('run with a finishing quote', () => {
  const roomy = { userConfig: { maxCostPerRun: 10 } };

  for (const provider of DRAFT_PROVIDERS) {
    test(`${provider}: sends exactly one finishing job, and the quote works once`, async (t) => {
      const h = await start(t, DRAFT_PROVIDERS, roomy);
      await h.useLegacy();
      const job = await draft(h, provider);
      const q = await ok(h, 'quote_finish', { job });
      const sent = submits(h.e.calls).length;

      const r = await ok(h, 'run', { quoteId: q.quoteId });
      assert.equal(r.job, jobId(provider, 2));
      assert.equal(r.draftJob, job);
      const after = submits(h.e.calls);
      assert.equal(after.length, sent + 1);
      assert.equal(after.at(-1).url, FINISH[provider].url);
      assert.deepEqual(after.at(-1).body, FINISH[provider].body('1080p'));
      assert.equal(spendSubmitted(h).at(-1).params.draftJob, job);

      const again = await h.call('run', { quoteId: q.quoteId });
      assert.equal(again.isError, true);
      assert.equal(errorCode(again), 'quote_used');
      assert.equal(submits(h.e.calls).length, sent + 1);
    });
  }

  test('the quoted resolution is the one finished', async (t) => {
    const h = await start(t, ['kie'], roomy);
    await h.useLegacy();
    const job = await draft(h, 'kie');
    const q = await ok(h, 'quote_finish', { job, resolution: '4k' });
    await ok(h, 'run', { quoteId: q.quoteId });
    assert.deepEqual(submits(h.e.calls).at(-1).body, FINISH.kie.body('4k'));
  });

  /** A kie draft and a finishing quote, ready to run. */
  async function quoted(t, options = roomy) {
    const h = await start(t, ['kie'], options);
    await h.useLegacy();
    const job = await draft(h, 'kie');
    const q = await ok(h, 'quote_finish', { job });
    return { h, job, q, sent: submits(h.e.calls).length };
  }

  async function refusedRun({ h, q, sent }, code) {
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.equal(r.isError, true, JSON.stringify(r.structuredContent));
    assert.equal(errorCode(r), code);
    assert.equal(submits(h.e.calls).length, sent, 'nothing submitted');
  }

  test('a quote older than ten minutes is quote_expired', async (t) => {
    const x = await quoted(t);
    x.h.e.clock.ms += 10 * 60_000 + 1000;
    await refusedRun(x, 'quote_expired');
  });

  test('a draft that expired since the quote is draft_expired', async (t) => {
    const h = await start(t, ['kie'], roomy);
    await h.useLegacy();
    const job = await draft(h, 'kie');
    h.e.clock.ms += DAYS.kie * DAY_MS - 60_000;
    const q = await ok(h, 'quote_finish', { job });
    const sent = submits(h.e.calls).length;
    h.e.clock.ms += 120_000;
    await refusedRun({ h, q, sent }, 'draft_expired');
  });

  test('a draft that is no longer ready is draft_not_ready', async (t) => {
    const x = await quoted(t);
    x.h.useRoutes({ kie: { states: [STATE.kie.failed] } });
    await refusedRun(x, 'draft_not_ready');
  });

  test('an unknown outcome uses the quote up', async (t) => {
    const x = await quoted(t);
    x.h.useRoutes({ kie: { submit: 'server-error' } });
    const r = await x.h.call('run', { quoteId: x.q.quoteId });
    assert.equal(errorCode(r), 'unknown_outcome');
    assert.equal(submits(x.h.e.calls).length, x.sent + 1);
    assert.equal(errorCode(await x.h.call('run', { quoteId: x.q.quoteId })), 'quote_used');
    assert.equal(submits(x.h.e.calls).length, x.sent + 1);
  });

  test('over the limit, a client that can\'t be asked gets over_limit', async (t) => {
    await refusedRun(await quoted(t, {}), 'over_limit');
  });

  async function asked(t) {
    const h = await start(t, ['kie']);
    h.useModern(ELICIT);
    const job = await draft(h, 'kie');
    const q = await ok(h, 'quote_finish', { job });
    const sent = submits(h.e.calls).length;
    const r = await h.call('run', { quoteId: q.quoteId });
    return { h, q, sent, r };
  }

  test('over the limit it asks first, and accepting submits once', async (t) => {
    const { h, q, sent, r } = await asked(t);
    assert.equal(r.resultType, 'input_required');
    const { message } = r.inputRequests.confirm_spend.params;
    assert.match(message, /\$3\.950?(?!\d)/);
    assert.match(message, /kie/i);
    assert.equal(submits(h.e.calls).length, sent);

    const done = await h.callRaw('run', { quoteId: q.quoteId }, { requestState: r.requestState, inputResponses: { confirm_spend: ACCEPT } });
    assert.notEqual(done.result?.isError, true, JSON.stringify(done));
    assert.equal(submits(h.e.calls).length, sent + 1);
    assert.deepEqual(submits(h.e.calls).at(-1).body, FINISH.kie.body('1080p'));
    approx(spendSubmitted(h).at(-1).estimateUsd, 3.95);
  });

  test('declining submits nothing', async (t) => {
    const { h, q, sent, r } = await asked(t);
    const done = await h.callRaw('run', { quoteId: q.quoteId },
      { requestState: r.requestState, inputResponses: { confirm_spend: { action: 'decline' } } });
    assert.equal(errorCode(done.result), 'declined');
    assert.equal(submits(h.e.calls).length, sent);
  });
});

describe('the price moved after quote_finish', () => {
  // fal's pricing API answers every endpoint asked for with the current unit price.
  const price = { per1k: 0.0234 };
  const live = { responses: [(req) => ({ status: 200, json: { prices: new URL(req.url).searchParams.getAll('endpoint_id')
    .map((id) => ({ endpoint_id: id, unit: '1000 tokens', unit_price: price.per1k, currency: 'USD' })) } })] };

  async function quoted(t) {
    price.per1k = 0.0234;
    const h = await start(t, ['fal'], { routes: { fal: { live } }, userConfig: { maxCostPerRun: 100 } });
    await h.useLegacy();
    const job = await draft(h, 'fal');
    const q = await ok(h, 'quote_finish', { job });
    approx(q.estimateUsd, (243_000 * 0.0234) / 1000);
    return { h, q, sent: submits(h.e.calls).length };
  }

  test('a higher price is price_changed and nothing is submitted', async (t) => {
    const { h, q, sent } = await quoted(t);
    price.per1k = 0.03;
    const r = await h.call('run', { quoteId: q.quoteId });
    assert.equal(r.isError, true, JSON.stringify(r.structuredContent));
    assert.equal(errorCode(r), 'price_changed');
    assert.equal(submits(h.e.calls).length, sent);
  });

  test('a lower price goes ahead', async (t) => {
    const { h, q, sent } = await quoted(t);
    price.per1k = 0.02;
    await ok(h, 'run', { quoteId: q.quoteId });
    assert.equal(submits(h.e.calls).length, sent + 1);
  });
});
