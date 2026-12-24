// Seedance 2.5 draft mode (docs/features/seedance-draft-mode/spec.md): the data entries, `--draft` on
// quote and run, and `cheapgen finish <job>`. Data checks read the real data/ files; everything that
// computes a price runs on the fixed rows of test/helpers/draft.js. Providers are faked: nothing
// touches the network or spends credits.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { approx, PROMPT, quoteArgs, runArgs } from './helpers/harness.js';
import { higgsfieldEstimate, submitCalls } from './helpers/providers.js';
import { realCatalog, VID, refVideoFlags } from './helpers/video-providers.js';
import { IMG, AUD, refImageFlags, refAudioFlags } from './helpers/video-inputs.js';
import {
  MODEL, NOW, DAY_MS, DAYS, DRAFT_PROVIDERS, OTHER_PROVIDERS, FAL_DRAFT_ID, FINISH, STATE, jobId,
  draftEnv, makeDraft, finish, finishOk, runDraftArgs, submits, submitProviders,
} from './helpers/draft.js';

const ALL = [...DRAFT_PROVIDERS, ...OTHER_PROVIDERS];
const NO_DRAFT_REASON = 'doesn\'t make drafts of seedance-2.5';
const tokens = (w, h, seconds) => (w * h * seconds * 24) / 1024;
/** The quotes of a successful `quote --json`, by provider. */
function byProvider(r) {
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return Object.fromEntries(r.json.quotes.map((q) => [q.provider, q]));
}
const submittedLines = (e) => e.spendLines().filter((l) => l.event === 'submitted');

/** exit code and error code, with the output shown when they differ. */
function refused(r, code, errorCode) {
  assert.equal(r.code, code, r.stdout + r.stderr);
  assert.equal(r.error?.code, errorCode, r.stdout + r.stderr);
}

function assertFinishBefore(draft, days, from = NOW) {
  assert.match(draft?.finishBefore ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'draft.finishBefore is an ISO time');
  assert.equal(Date.parse(draft.finishBefore), Date.parse(from) + days * DAY_MS, `${days} days after the submit`);
}

// ---------------------------------------------------------------------------------------------
// data

describe('data: drafts', () => {
  const model = realCatalog.models[MODEL];
  const ENTRIES = {
    kie: { days: 7, finishId: 'bytedance/seedance-2-5-draft', idField: 'draft_task_id' },
    fal: { days: 14, finishId: 'bytedance/seedance-2.5/draft/complete', idField: 'draft_id' },
    higgsfield: { days: 7, finishId: 'bytedance/seedance-2.5/finalize-draft', idField: 'draft_id' },
    krea: { days: 14, finishId: 'bytedance/seedance-2-5', idField: 'draft_job_id' },
  };

  test('seedance-2.5 drafts at 480p and finishes at 1080p or 4k', () => {
    assert.deepEqual(model.draft, { resolution: '480p', finishResolutions: ['1080p', '4k'] });
  });

  for (const [provider, draft] of Object.entries(ENTRIES)) {
    test(`${provider}'s entry says how long a draft lasts and how to finish it`, () => {
      assert.deepEqual(model.providers[provider].draft, draft);
    });
  }

  test('no other model or provider entry has drafts', () => {
    const models = Object.entries(realCatalog.models).filter(([, m]) => m.draft).map(([id]) => id);
    assert.deepEqual(models, [MODEL]);
    const entries = Object.entries(realCatalog.models)
      .flatMap(([id, m]) => Object.entries(m.providers).filter(([, p]) => p.draft).map(([p]) => `${id}/${p}`));
    assert.deepEqual(entries.sort(), Object.keys(ENTRIES).map((p) => `${MODEL}/${p}`).sort());
  });

  test('Higgsfield has four 4k rows, billed like its 1080p rows', () => {
    const rows = realCatalog.prices.entries.filter((r) => r.provider === 'higgsfield' && r.model === MODEL);
    const at = (resolution, mode, videoInput) => rows.filter((r) => r.mode === mode && r.when.resolution === resolution
      && Boolean(r.when.videoInput) === videoInput);
    assert.equal(rows.filter((r) => r.when.resolution === '4k').length, 4);
    for (const [mode, videoInput, usd] of [['*', false, 1.1052], ['*', true, 1.2309], ['video-edit', false, 1.2309],
      ['video-extend', false, 1.2309]]) {
      const label = `${mode}${videoInput ? ' with video' : ''}`;
      const [fourK, ...more] = at('4k', mode, videoInput);
      assert.ok(fourK && more.length === 0, `one 4k row for ${label}`);
      const [hd] = at('1080p', mode, videoInput);
      const { usd: rate, ...rules } = fourK.pricing;
      const { usd: hdRate, ...hdRules } = hd.pricing;
      assert.deepEqual(rules, hdRules, `${label}: the billing rules of the 1080p row`);
      assert.ok(rate > hdRate, `${label}: 4k costs more than 1080p`);
      // The daily refresh may change the table later, and re-dates a row when it does.
      if (fourK.verifiedOn === '2026-12-22') assert.equal(rate, usd, label);
    }
  });

  test('Higgsfield still takes no ordinary 4k request', async (t) => {
    assert.deepEqual(model.providers.higgsfield.resolutions, ['480p', '720p', '1080p']);
    const e = draftEnv(t);
    const r = await e.run(quoteArgs(MODEL, '--res', '4k'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!r.json.quotes.some((q) => q.provider === 'higgsfield'));
  });
});

// ---------------------------------------------------------------------------------------------
// --draft: the request

const MODE_FLAGS = {
  'text-to-video': [],
  'image-to-video': ['--image', IMG('first'), '--last-image', IMG('last'), '--aspect', '16:9'],
  'reference images and audio': [...refImageFlags(IMG('ref')), ...refAudioFlags(AUD('voice'))],
  'reference video': [...refVideoFlags(VID('a')), '--input-seconds', '7.43'],
  'video-edit': ['--edit-video', VID('a'), '--input-seconds', '7.43'],
  'video-extend': ['--extend-video', VID('a'), '--input-seconds', '7.43', '--duration', '5'],
};
const takes = (mode) => (mode.startsWith('video-') ? ['kie', 'fal', 'higgsfield'] : DRAFT_PROVIDERS);

/** The draft form of an ordinary 480p body: `draft: true`, inside `input` on Kie. */
const drafted = (provider, body) => (provider === 'kie'
  ? { ...body, input: { ...body.input, draft: true } } : { ...body, draft: true });

async function dryRequest(e, provider, ...flags) {
  const r = await e.run(runArgs(MODEL, '--provider', provider, '--dry-run', ...flags));
  assert.equal(r.code, 0, `${provider} ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
  return r.json.request;
}

describe('--draft: the provider\'s usual request at 480p with draft: true', () => {
  for (const [mode, flags] of Object.entries(MODE_FLAGS)) {
    for (const provider of takes(mode)) {
      test(`${provider}: ${mode}`, async (t) => {
        const e = draftEnv(t);
        const usual = await dryRequest(e, provider, ...flags, '--res', '480p');
        const got = await dryRequest(e, provider, ...flags, '--draft');
        assert.equal(got.method, 'POST');
        assert.equal(got.url, usual.url);
        assert.deepEqual(got.body, drafted(provider, usual.body));
        assert.equal((got.body.input ?? got.body).resolution, '480p');
      });
    }
  }

  for (const provider of DRAFT_PROVIDERS) {
    test(`${provider}: a real submit sends draft: true, and one without --draft sends no draft field`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      const r = await e.run(runArgs(MODEL, '--provider', provider, '--res', '480p', '--yes'));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const [draft, plain] = submitCalls(e.calls, provider).map((c) => c.body.input ?? c.body);
      assert.equal(draft.draft, true);
      assert.equal(draft.resolution, '480p');
      assert.ok(!('draft' in plain), JSON.stringify(plain));
    });
  }

  test('--res 480p may be given', async (t) => {
    const e = draftEnv(t);
    const got = await dryRequest(e, 'kie', '--draft', '--res', '480p');
    assert.equal(got.body.input.resolution, '480p');
    assert.equal(got.body.input.draft, true);
  });
});

describe('--draft: usage errors', () => {
  for (const res of ['720p', '1080p', '4k']) {
    test(`--res ${res} says that drafts are 480p`, async (t) => {
      const e = draftEnv(t);
      for (const argv of [quoteArgs(MODEL, '--draft', '--res', res), runDraftArgs('--res', res, '--yes')]) {
        const r = await e.run(argv);
        refused(r, 2, 'usage');
        assert.match(r.error.message, /480p/);
      }
      assert.equal(e.calls.length, 0);
    });
  }

  for (const model of ['seedance-2.0', 'seedance-2.5-flash', 'seedance-2.6', 'seedance-2.6-flash', 'seedream-5.5']) {
    test(`${model} has no drafts, and the message names seedance-2.5`, async (t) => {
      const e = draftEnv(t);
      for (const argv of [quoteArgs(model, '--draft'), runArgs(model, '--draft', '--yes')]) {
        const r = await e.run(argv);
        refused(r, 2, 'usage');
        assert.match(r.error.message, /draft/i);
        assert.match(r.error.message, /seedance-2\.5(?!-flash)/);
      }
      assert.equal(e.calls.length, 0);
    });
  }
});

describe('--draft: providers that don\'t make drafts', () => {
  test('are listed as unavailable with the reason, and are never chosen', async (t) => {
    const e = draftEnv(t, ALL);
    const r = await e.run(quoteArgs(MODEL, '--draft'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.quotes.map((q) => q.provider).sort(), [...DRAFT_PROVIDERS].sort());
    assert.deepEqual(r.json.unavailable.map((u) => [u.provider, u.reason]).sort(),
      OTHER_PROVIDERS.map((p) => [p, NO_DRAFT_REASON]).sort());
    assert.equal(r.json.chosen, 'krea', 'OpenRouter is cheaper, but makes no drafts');
  });

  test('a draft run goes to the cheapest provider that makes drafts', async (t) => {
    const e = draftEnv(t, ALL);
    const r = await e.run(runDraftArgs());
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.provider, 'krea');
    assert.deepEqual(submitProviders(e.calls), ['krea']);
  });

  for (const provider of OTHER_PROVIDERS) {
    test(`--provider ${provider} --draft is exit 3 and sends no job`, async (t) => {
      const e = draftEnv(t, ALL);
      const r = await e.run(runDraftArgs('--provider', provider, '--yes'));
      refused(r, 3, 'unsupported');
      assert.ok(r.error.message.includes(NO_DRAFT_REASON), r.error.message);
      assert.equal(submits(e.calls).length, 0);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// --draft: price, params, description

describe('--draft: the price is the 480p price', () => {
  const PRICES = { kie: 0.7, fal: (tokens(854, 480, 5) * 0.0214) / 1000, higgsfield: 0.5885,
    krea: (tokens(854, 480, 5) * 0.0107) / 1000 };

  test('each quote equals the ordinary 480p quote, cheapest first', async (t) => {
    const e = draftEnv(t);
    const draft = await e.run(quoteArgs(MODEL, '--draft'));
    assert.equal(draft.code, 0, draft.stdout + draft.stderr);
    const usual = byProvider(await e.run(quoteArgs(MODEL, '--res', '480p')));
    assert.deepEqual(draft.json.quotes.map((q) => q.provider), ['krea', 'higgsfield', 'kie', 'fal']);
    for (const q of draft.json.quotes) {
      approx(q.usd, PRICES[q.provider]);
      approx(q.usd, usual[q.provider].usd);
    }
  });

  test('run\'s estimate and the spend log carry it', async (t) => {
    const e = draftEnv(t);
    const r = await makeDraft(e, 'higgsfield');
    approx(r.estimateUsd, 0.5885);
    approx(submittedLines(e)[0].estimateUsd, 0.5885);
  });
});

describe('--draft: params and description', () => {
  test('the quote JSON and the spend log have draft: true, and nothing without --draft', async (t) => {
    const e = draftEnv(t);
    const q = await e.run(quoteArgs(MODEL, '--draft'));
    assert.equal(q.code, 0, q.stdout + q.stderr);
    assert.equal(q.json.params.draft, true);
    assert.equal(q.json.params.resolution, '480p');
    const usual = await e.run(quoteArgs(MODEL, '--res', '480p'));
    assert.ok(!('draft' in usual.json.params));

    await makeDraft(e, 'kie');
    assert.equal((await e.run(runArgs(MODEL, '--provider', 'kie', '--res', '480p'))).code, 0);
    const [draft, plain] = submittedLines(e);
    assert.equal(draft.params.draft, true);
    assert.equal(draft.params.resolution, '480p');
    assert.ok(!('draft' in plain.params));
  });

  test('the description line ends in "· draft", in quote and in the dry run', async (t) => {
    const e = draftEnv(t);
    const description = (text) => text.split('\n').find((l) => l.startsWith(`${MODEL} · `));
    for (const argv of [['quote', MODEL, '--draft'], ['quote', MODEL, '--draft', '--seed', '7'],
      ['run', MODEL, '--prompt', PROMPT, '--draft', '--dry-run']]) {
      const r = await e.run(argv);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.match(description(r.stdout) ?? '', /· draft$/, `${argv.join(' ')}: ${r.stdout}`);
    }
    const usual = await e.run(['quote', MODEL, '--res', '480p']);
    assert.doesNotMatch(description(usual.stdout), /draft/);
  });

  test('a draft logs the input video\'s exact length; an ordinary run rounds it', async (t) => {
    const e = draftEnv(t);
    const flags = MODE_FLAGS['reference video'];
    await makeDraft(e, 'kie', ...flags);
    assert.equal((await e.run(runArgs(MODEL, '--provider', 'kie', '--res', '480p', '--yes', ...flags))).code, 0);
    const [draft, plain] = submittedLines(e);
    assert.equal(draft.params.inputSeconds, 7.43);
    assert.equal(plain.params.inputSeconds, 7.4);
  });
});

// ---------------------------------------------------------------------------------------------
// prices of finishing: the same numbers in `quote --draft` and in `finish`

const perToken = (size, seconds, rate) => (tokens(...size, seconds) * rate) / 1000;
const HD = [1920, 1080];
const UHD = [3840, 2160];
/** USD to finish at [1080p, 4k]. Every row is worked out from the fixed rates in test/helpers/draft.js. */
const SCENARIOS = [
  { name: 'text, 5 s at 16:9', mode: 'text-to-video', flags: [], usd: {
    kie: [3.95, 6.275],
    fal: [perToken(HD, 5, 0.0234), perToken(UHD, 5, 0.0094)],
    higgsfield: [3.259, 5.526],
    krea: [perToken(HD, 5, 0.0117), perToken(UHD, 5, 0.0047)] } },
  { name: 'first frame, 9 s at 4:3', mode: 'image-to-video', flags: ['--image', IMG('first'), '--aspect', '4:3', '--duration', '9'], usd: {
    kie: [9 * 0.79, 9 * 1.255],
    fal: [perToken([1664, 1248], 9, 0.0234), perToken([3326, 2494], 9, 0.0094)],
    higgsfield: [9 * 0.6518, 9 * 1.1052],
    krea: [perToken([1664, 1248], 9, 0.0117), perToken([3326, 2494], 9, 0.0047)] } },
  { name: 'a 7.43 s reference video', mode: 'reference-to-video', flags: MODE_FLAGS['reference video'], usd: {
    kie: [12.43 * 0.475, 12.43 * 0.775],
    fal: [perToken(HD, 12.43, 0.014), perToken(UHD, 12.43, 0.0058)],
    higgsfield: [5 * 0.7858, 5 * 1.2309],
    // Krea rounds the input up to whole seconds: 8 + 5.
    krea: [perToken(HD, 13, 0.007), perToken(UHD, 13, 0.0029)] } },
  // The edited video is 8 s: the 7.43 s input rounded up.
  { name: 'editing a 7.43 s video', mode: 'video-edit', flags: MODE_FLAGS['video-edit'], usd: {
    kie: [15.43 * 0.475, 15.43 * 0.775],
    fal: [perToken(HD, 15.43, 0.014), perToken(UHD, 15.43, 0.0058)],
    higgsfield: [8 * 0.7858, 8 * 1.2309] } },
  { name: 'extending a 7.43 s video by 5 s', mode: 'video-extend', flags: MODE_FLAGS['video-extend'], usd: {
    kie: [12.43 * 0.475, 12.43 * 0.775],
    fal: [perToken(HD, 12.43, 0.014), perToken(UHD, 12.43, 0.0058)],
    higgsfield: [5 * 0.7858, 5 * 1.2309] } },
  { name: 'an automatic length, priced at the 30 s maximum', mode: 'text-to-video',
    flags: ['--duration', 'auto', '--allow-auto-duration'], usd: {
      kie: [30 * 0.79, 30 * 1.255],
      fal: [perToken(HD, 30, 0.0234), perToken(UHD, 30, 0.0094)] } },
];

describe('quote --draft: finishUsd', () => {
  for (const { name, flags, usd } of SCENARIOS) {
    test(name, async (t) => {
      const e = draftEnv(t, []);
      const r = await e.run(quoteArgs(MODEL, '--draft', ...flags));
      const quotes = byProvider(r);
      assert.deepEqual(Object.keys(quotes).sort(), Object.keys(usd).sort());
      for (const [provider, [hd, uhd]] of Object.entries(usd)) {
        assert.deepEqual(Object.keys(quotes[provider].finishUsd ?? {}).sort(), ['1080p', '4k'], provider);
        approx(quotes[provider].finishUsd['1080p'], hd, 1e-6, `${provider} 1080p: ${quotes[provider].finishUsd['1080p']} is not ${hd}`);
        approx(quotes[provider].finishUsd['4k'], uhd, 1e-6, `${provider} 4k: ${quotes[provider].finishUsd['4k']} is not ${uhd}`);
      }
    });
  }

  test('is null where the price depends on a length that is unknown', async (t) => {
    const e = draftEnv(t, []);
    const quotes = byProvider(await e.run(quoteArgs(MODEL, '--draft', ...refVideoFlags(VID('a')))));
    for (const provider of ['kie', 'fal', 'krea']) assert.deepEqual(quotes[provider].finishUsd, { '1080p': null, '4k': null }, provider);
    // Higgsfield bills only the output's seconds, so its price is known.
    approx(quotes.higgsfield.finishUsd['1080p'], 3.929);
  });

  test('is only in a draft quote', async (t) => {
    const e = draftEnv(t, []);
    const r = await e.run(quoteArgs(MODEL, '--res', '480p'));
    assert.ok(r.json.quotes.length > 0);
    for (const q of r.json.quotes) assert.ok(!('finishUsd' in q), q.provider);
  });

  test('the text shows both finishing prices', async (t) => {
    const e = draftEnv(t, ['kie']);
    const r = await e.run(['quote', MODEL, '--draft', '--provider', 'kie']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const kie = r.stdout.split('\n').filter((l) => /\$/.test(l)).join('\n');
    assert.match(kie, /\$3\.950?(?!\d)/);
    assert.match(kie, /\$6\.275/);
  });
});

// ---------------------------------------------------------------------------------------------
// run --draft and wait: when the draft must be finished by

describe('run --draft and wait say until when the draft can be finished', () => {
  for (const [provider, days] of Object.entries(DAYS)) {
    test(`${provider}: ${days} days after the submit`, async (t) => {
      const e = draftEnv(t);
      assertFinishBefore((await makeDraft(e, provider)).draft, days);

      e.setNow(Date.parse(NOW) + DAY_MS);
      const w = await e.run(['wait', jobId(provider), '--json', '--no-download']);
      assert.equal(w.code, 0, w.stdout + w.stderr);
      assert.equal(w.json.state, 'succeeded');
      assertFinishBefore(w.json.draft, days);
    });
  }

  test('run --draft --wait has it too', async (t) => {
    const e = draftEnv(t);
    const r = await makeDraft(e, 'kie', '--wait', '--no-download');
    assert.equal(r.state, 'succeeded');
    assertFinishBefore(r.draft, DAYS.kie);
  });

  test('the text of run, run --wait and wait says to use cheapgen finish <job>', async (t) => {
    const e = draftEnv(t);
    const argv = ['run', MODEL, '--prompt', PROMPT, '--draft', '--provider', 'kie'];
    for (const [command, job] of [[argv, jobId('kie', 1)], [[...argv, '--wait', '--no-download'], jobId('kie', 2)],
      [['wait', jobId('kie', 1), '--no-download'], jobId('kie', 1)]]) {
      const r = await e.run(command);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.ok(r.stdout.includes(`cheapgen finish ${job}`), `${command.join(' ')}: ${r.stdout}`);
    }
  });

  test('an ordinary run and its wait have no draft field and don\'t mention finish', async (t) => {
    const e = draftEnv(t);
    const r = await e.run(runArgs(MODEL, '--provider', 'kie', '--res', '480p'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!('draft' in r.json));
    const w = await e.run(['wait', r.json.job, '--no-download']);
    assert.equal(w.code, 0, w.stdout + w.stderr);
    assert.doesNotMatch(w.stdout, /cheapgen finish/);
  });
});

describe('Higgsfield\'s estimate', () => {
  const ESTIMATE = /^https:\/\/api\.higgsfield\.ai\/estimate\//;
  const estimates = (calls) => calls.filter((c) => ESTIMATE.test(c.url));
  const live = { routes: { higgsfield: { live: higgsfieldEstimate('0.42') } } };

  test('never carries draft', async (t) => {
    const e = draftEnv(t, ['higgsfield'], live);
    assert.equal((await e.run(quoteArgs(MODEL, '--draft'))).code, 0);
    await makeDraft(e, 'higgsfield');
    assert.ok(estimates(e.calls).length > 0, 'the estimate endpoint was asked');
    for (const c of estimates(e.calls)) assert.ok(!('draft' in c.body), JSON.stringify(c.body));
    assert.equal(submitCalls(e.calls, 'higgsfield')[0].body.draft, true);
  });

  test('is not asked when finishing', async (t) => {
    const e = draftEnv(t, ['higgsfield'], live);
    await makeDraft(e, 'higgsfield');
    for (const flags of [['--dry-run'], ['--yes']]) {
      const r = await finishOk(e, jobId('higgsfield'), ...flags);
      assert.equal(estimates(r.calls).length, 0);
      approx(r.json.estimateUsd, 3.259);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// finish: the request

describe('finish sends the provider\'s finishing request', () => {
  for (const provider of DRAFT_PROVIDERS) {
    for (const [flags, resolution] of [[[], '1080p'], [['--res', '1080p'], '1080p'], [['--res', '4k'], '4k']]) {
      test(`${provider} ${flags.join(' ') || '(default 1080p)'}`, async (t) => {
        const e = draftEnv(t);
        await makeDraft(e, provider);
        const r = await finishOk(e, jobId(provider), '--yes', ...flags);
        const sent = submits(r.calls);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].method, 'POST');
        assert.equal(sent[0].url, FINISH[provider].url);
        assert.deepEqual(sent[0].body, FINISH[provider].body(resolution));
        assert.equal(r.json.job, jobId(provider, 2));
        assert.equal(r.json.draftJob, jobId(provider, 1));
      });
    }

    test(`${provider}: the draft's status is read before anything is submitted`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      const r = await finishOk(e, jobId(provider), '--yes');
      const submitAt = r.calls.findIndex((c) => c === submits(r.calls)[0]);
      const native = jobId(provider).slice(provider.length + 1);
      const statusAt = r.calls.findIndex((c) => c.method === 'GET' && c.url.includes(native));
      assert.ok(statusAt >= 0 && statusAt < submitAt, r.calls.map((c) => `${c.method} ${c.url}`).join('\n'));
    });
  }

  test('fal\'s draft_id is read from the draft\'s result each time, and isn\'t stored', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'fal', '--wait', '--no-download');
    const first = await finishOk(e, jobId('fal'), '--dry-run');
    assert.equal(first.json.request.body.draft_id, FAL_DRAFT_ID);
    assert.ok(!e.spendText().includes(FAL_DRAFT_ID), 'not in the spend log');
    e.routes({ fal: { draftId: 'fal-draft-0002' } });
    const r = await finishOk(e, jobId('fal'), '--yes');
    assert.deepEqual(submits(r.calls)[0].body, { draft_id: 'fal-draft-0002', resolution: '1080p' });
  });

  test('the result JSON is run\'s, plus draftJob', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    const r = await finishOk(e, jobId('kie'), '--yes');
    const { verifiedOn, priceSource, estimateUsd, ...rest } = r.json;
    assert.deepEqual(rest, { job: jobId('kie', 2), provider: 'kie', model: MODEL, draftJob: jobId('kie'), state: 'submitted' });
    approx(estimateUsd, 3.95);
    assert.equal(priceSource, 'bundled');
    assert.equal(verifiedOn, '2026-12-22');
  });

  test('a finishing job is not a draft: waiting for it has no draft field', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    await finishOk(e, jobId('kie'), '--yes');
    const w = await e.run(['wait', jobId('kie', 2), '--json', '--no-download']);
    assert.equal(w.code, 0, w.stdout + w.stderr);
    assert.ok(!('draft' in w.json), w.stdout);
  });

  test('the 4k codec note is shown for --res 4k only', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    assert.doesNotMatch((await finishOk(e, jobId('kie'), '--dry-run')).stderr, /HEVC|H\.265/);
    assert.match((await finishOk(e, jobId('kie'), '--res', '4k', '--yes')).stderr, /HEVC|H\.265/);
  });
});

// ---------------------------------------------------------------------------------------------
// finish: the price

describe('finish is priced as an ordinary request like the draft, at the finishing resolution', () => {
  for (const { name, flags, usd } of SCENARIOS) {
    for (const [provider, [hd, uhd]] of Object.entries(usd)) {
      test(`${provider}: ${name}`, async (t) => {
        const e = draftEnv(t);
        await makeDraft(e, provider, ...flags);
        for (const [resolution, want] of [['1080p', hd], ['4k', uhd]]) {
          const r = await finishOk(e, jobId(provider), '--res', resolution, '--dry-run');
          approx(r.json.estimateUsd, want, 1e-6, `${resolution}: ${r.json.estimateUsd} is not ${want}`);
          assert.deepEqual(r.json.request.body, FINISH[provider].body(resolution), 'no prompt, input or length is sent');
        }
      });
    }
  }

  test('a live price is used where the provider has one', async (t) => {
    const live = { responses: [(req) => ({ status: 200, json: { prices: new URL(req.url).searchParams.getAll('endpoint_id')
      .map((id) => ({ endpoint_id: id, unit: '1000 tokens', unit_price: 0.03, currency: 'USD' })) } })] };
    const e = draftEnv(t, ['fal'], { routes: { fal: { live } } });
    await makeDraft(e, 'fal');
    const r = await finishOk(e, jobId('fal'), '--dry-run');
    approx(r.json.estimateUsd, perToken(HD, 5, 0.03));
    assert.equal(r.json.priceSource, 'live');
  });
});

// ---------------------------------------------------------------------------------------------
// finish: what is refused

const REFUSED_FLAGS = [['--prompt', 'x'], ['--image', IMG('first')], ['--last-image', IMG('last')], ['--ref-image', IMG('ref')],
  ['--ref-audio', AUD('voice')], ['--ref-video', VID('a')], ['--edit-video', VID('a')], ['--extend-video', VID('a')],
  ['--input-seconds', '8'], ['--duration', '10'], ['--aspect', '9:16'], ['--audio'], ['--no-audio'], ['--seed', '3'],
  ['--size', '2K'], ['--allow-auto-duration'], ['--provider', 'kie'], ['--exclude', 'fal'], ['--draft']];

describe('finish: usage errors', () => {
  for (const flags of REFUSED_FLAGS) {
    test(`${flags[0]} is refused`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, 'kie');
      const r = await finish(e, jobId('kie'), '--yes', ...flags);
      refused(r, 2, 'usage');
      assert.ok(r.error.message.includes(flags[0]), r.error.message);
      assert.doesNotMatch(r.error.message, /unknown (command|option)/i);
      assert.equal(r.calls.length, 0);
    });
  }

  for (const res of ['480p', '720p', '2k']) {
    test(`--res ${res} is refused`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, 'kie');
      const r = await finish(e, jobId('kie'), '--res', res, '--yes');
      refused(r, 2, 'usage');
      assert.match(r.error.message, /1080p/);
      assert.equal(r.calls.length, 0);
    });
  }

  test('a job that isn\'t in the spend log', async (t) => {
    const e = draftEnv(t);
    for (const flags of [['--yes'], ['--dry-run']]) {
      const r = await finish(e, 'kie:task_nobody', ...flags);
      refused(r, 2, 'usage');
      assert.doesNotMatch(r.error.message, /unknown command/i);
      assert.equal(r.calls.length, 0);
    }
  });

  for (const [name, model, flags] of [['an ordinary 480p seedance-2.5 job', MODEL, ['--res', '480p']],
    ['a job of a model without drafts', 'seedance-2.0', ['--res', '480p']]]) {
    test(`${name}: an ordinary video can't be finished`, async (t) => {
      const e = draftEnv(t);
      // seedance-2.0 has no fixed price here, so it needs --yes.
      const made = await e.run(runArgs(model, '--provider', 'kie', '--yes', ...flags));
      assert.equal(made.code, 0, made.stdout + made.stderr);
      const r = await finish(e, made.json.job, '--yes');
      refused(r, 2, 'usage');
      assert.match(r.error.message, /ordinary/i);
      assert.equal(r.calls.length, 0);
    });
  }
});

describe('finish: the time limit', () => {
  for (const [provider, days] of Object.entries(DAYS)) {
    test(`${provider}: works just before ${days} days, and is draft_expired just after, with nothing sent`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      e.setNow(Date.parse(NOW) + days * DAY_MS - 1000);
      assert.equal(submits((await finishOk(e, jobId(provider), '--yes')).calls).length, 1);

      e.setNow(Date.parse(NOW) + days * DAY_MS + 1000);
      for (const flags of [['--yes'], ['--dry-run']]) {
        const r = await finish(e, jobId(provider), ...flags);
        refused(r, 3, 'draft_expired');
        assert.equal(r.calls.length, 0);
      }
    });
  }
});

describe('finish: the draft has to have succeeded', () => {
  for (const provider of DRAFT_PROVIDERS) {
    for (const state of ['running', 'failed']) {
      test(`${provider}: a draft that is ${state} is draft_not_ready and nothing is submitted`, async (t) => {
        const e = draftEnv(t);
        await makeDraft(e, provider);
        e.routes({ [provider]: { states: [STATE[provider][state]] } });
        for (const flags of [['--yes'], ['--dry-run']]) {
          const r = await finish(e, jobId(provider), ...flags);
          refused(r, 3, 'draft_not_ready');
          assert.ok(r.calls.length > 0, 'the status was read');
          assert.equal(submits(r.calls).length, 0);
        }
        assert.equal(submittedLines(e).length, 1);
      });
    }
  }

  test('a fal result without a draft_id is draft_not_ready', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'fal');
    e.routes({ fal: { draftId: null } });
    for (const flags of [['--yes'], ['--dry-run']]) {
      const r = await finish(e, jobId('fal'), ...flags);
      refused(r, 3, 'draft_not_ready');
      assert.equal(submits(r.calls).length, 0);
    }
  });
});

describe('finish: the draft\'s provider has to be usable', () => {
  test('not connected: exit 3 and nothing is sent, although another provider is connected', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    delete e.env.KIE_API_KEY;
    const r = await finish(e, jobId('kie'), '--yes');
    refused(r, 3, 'not_connected');
    assert.equal(r.calls.length, 0);
  });

  test('disabled in config: exit 3 and nothing is sent', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    e.writeUserConfig({ providers: { kie: { enabled: false } } });
    const r = await finish(e, jobId('kie'), '--yes');
    refused(r, 3, 'disabled');
    assert.equal(r.calls.length, 0);
  });

  test('a config pin for the model doesn\'t apply', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    e.writeUserConfig({ models: { [MODEL]: { provider: 'fal' } } });
    const r = await finishOk(e, jobId('kie'), '--yes');
    assert.equal(r.json.provider, 'kie');
    assert.deepEqual(submitProviders(r.calls), ['kie']);
  });
});

describe('finish: the submit', () => {
  for (const provider of DRAFT_PROVIDERS) {
    test(`${provider} rejects it: exit 3, code rejected, and no other provider is tried`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      e.routes({ [provider]: { submit: 'insufficient' } });
      const r = await finish(e, jobId(provider), '--yes');
      refused(r, 3, 'rejected');
      assert.deepEqual(submitProviders(r.calls), [provider]);
      assert.equal(submittedLines(e).length, 1);
    });
  }

  for (const [provider, submit] of [['kie', 'server-error'], ['fal', 'network-error'], ['krea', 'timeout']]) {
    test(`${provider}, ${submit}: exit 5, submitted once and logged as unknown`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      e.routes({ [provider]: { submit } });
      const r = await finish(e, jobId(provider), '--yes');
      refused(r, 5, 'unknown_outcome');
      assert.deepEqual(submitProviders(r.calls), [provider]);
      const unknown = e.spendLines().filter((l) => l.event === 'submit_unknown');
      assert.equal(unknown.length, 1);
      assert.equal(unknown[0].provider, provider);
      assert.ok(!e.spendText().includes(PROMPT));
    });
  }
});

describe('finish: the cost limit', () => {
  test('above it: exit 4, nothing submitted', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    for (const flags of [[], ['--max-cost', '3.90']]) {
      const r = await finish(e, jobId('kie'), ...flags);
      refused(r, 4, 'over_limit');
      assert.equal(submits(r.calls).length, 0);
    }
    assert.equal(submittedLines(e).length, 1);
  });

  for (const [name, flags, userConfig] of [['--yes', ['--yes']], ['--max-cost above the price', ['--max-cost', '4']],
    ['a higher maxCostPerRun', [], { maxCostPerRun: 10 }]]) {
    test(`${name} allows it`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, 'kie');
      if (userConfig) e.writeUserConfig(userConfig);
      const r = await finishOk(e, jobId('kie'), ...flags);
      assert.equal(submits(r.calls).length, 1);
    });
  }

  test('an unknown price needs --yes', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie', ...refVideoFlags(VID('a')));
    const r = await finish(e, jobId('kie'));
    refused(r, 4, 'price_unknown');
    assert.equal(submits(r.calls).length, 0);
    const ok = await finishOk(e, jobId('kie'), '--yes');
    assert.equal(ok.json.estimateUsd, null);
    assert.equal(submits(ok.calls).length, 1);
  });
});

describe('finish --dry-run', () => {
  for (const provider of DRAFT_PROVIDERS) {
    test(`${provider}: reads the draft's status, creates no job and writes nothing`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      const before = e.spendText();
      const r = await finishOk(e, jobId(provider), '--dry-run');
      assert.ok(r.calls.length > 0, 'the status was read');
      assert.equal(submits(r.calls).length, 0);
      assert.equal(e.spendText(), before);
    });
  }

  test('the JSON is run\'s dry run plus draftJob, model and params', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    const { json } = await finishOk(e, jobId('kie'), '--dry-run');
    assert.equal(json.dryRun, true);
    assert.equal(json.provider, 'kie');
    assert.equal(json.model, MODEL);
    assert.equal(json.draftJob, jobId('kie'));
    approx(json.estimateUsd, 3.95);
    assert.equal(json.priceSource, 'bundled');
    assert.equal(json.verifiedOn, '2026-12-22');
    assert.equal(json.limitUsd, 1);
    assert.equal(json.overLimit, true);
    assert.equal(json.needsConfirmation, true);
    assert.deepEqual(json.request, { method: 'POST', url: FINISH.kie.url, body: FINISH.kie.body('1080p') });
    assert.deepEqual(json.params, { resolution: '1080p', duration: 5, aspectRatio: '16:9', audio: true, draftJob: jobId('kie') });
  });
});

describe('finish --wait', () => {
  for (const provider of DRAFT_PROVIDERS) {
    test(`${provider}: waits for the new job and downloads it into cheapgen-out`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      const r = await finishOk(e, jobId(provider), '--yes', '--wait');
      assert.equal(r.json.state, 'succeeded');
      assert.equal(r.json.job, jobId(provider, 2));
      assert.equal(r.json.draftJob, jobId(provider));
      assert.equal(r.json.files.length, 1);
      assert.match(r.json.files[0], /^cheapgen-out\//);
      assert.ok(fs.existsSync(path.join(e.cwd, r.json.files[0])));
      const done = e.spendLines().filter((l) => l.event === 'finished');
      assert.deepEqual(done.map((l) => [l.job, l.state]), [[jobId(provider, 2), 'succeeded']]);
    });
  }

  test('--download DIR saves there, --no-download saves nothing', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    const saved = await finishOk(e, jobId('kie'), '--yes', '--wait', '--download', 'finals');
    assert.match(saved.json.files[0], /^finals\//);
    assert.ok(fs.existsSync(path.join(e.cwd, saved.json.files[0])));
    const none = await finishOk(e, jobId('kie'), '--yes', '--wait', '--no-download', '--res', '4k');
    assert.deepEqual(none.json.files, []);
    assert.ok(!fs.existsSync(path.join(e.cwd, 'cheapgen-out')));
  });

  test('--timeout: a job still running is exit 7 and stays in the spend log', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    e.routes({ kie: { states: ['success', 'generating'] } });
    const r = await finish(e, jobId('kie'), '--yes', '--wait', '--timeout', '20');
    refused(r, 7, 'timeout');
    assert.equal(r.error.job, jobId('kie', 2));
    assert.equal(submittedLines(e).length, 2);
  });
});

// ---------------------------------------------------------------------------------------------
// finish: the spend log

describe('finish: the spend log line', () => {
  const ref = MODE_FLAGS['reference images and audio'];
  for (const [name, flags, mode, params] of [
    ['text', [], 'text-to-video', { duration: 5, aspectRatio: '16:9', audio: true }],
    ['first and last frame, silent', [...MODE_FLAGS['image-to-video'], '--no-audio'], 'image-to-video',
      { duration: 5, aspectRatio: '16:9', audio: false }],
    ['reference images and audio', ref, 'reference-to-video', { duration: 5, aspectRatio: '16:9', audio: true }],
    ['reference video', MODE_FLAGS['reference video'], 'reference-to-video',
      { duration: 5, aspectRatio: '16:9', audio: true, inputSeconds: 7.43 }],
    ['edit', MODE_FLAGS['video-edit'], 'video-edit', { duration: 8, aspectRatio: '16:9', audio: true, inputSeconds: 7.43 }],
    ['extend', MODE_FLAGS['video-extend'], 'video-extend', { duration: 5, aspectRatio: '16:9', audio: true, inputSeconds: 7.43 }],
  ]) {
    test(`${name}: the draft's mode, the finishing params and no prompt`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, 'kie', ...flags);
      const r = await finishOk(e, jobId('kie'), '--yes');
      const [, line] = submittedLines(e);
      assert.equal(line.job, jobId('kie', 2));
      assert.equal(line.provider, 'kie');
      assert.equal(line.model, MODEL);
      assert.equal(line.mode, mode);
      approx(line.estimateUsd, r.json.estimateUsd);
      const { inputSeconds, ...rest } = line.params;
      const { inputSeconds: wantSeconds, ...want } = params;
      assert.deepEqual(rest, { resolution: '1080p', ...want, draftJob: jobId('kie') });
      if (wantSeconds === undefined) assert.equal(inputSeconds, undefined);
      else approx(inputSeconds, wantSeconds, 0.05);
      assert.ok(!e.spendText().includes(PROMPT), 'no prompt in the spend log');
    });
  }
});

describe('finish: a draft that was already finished', () => {
  const warning = (r) => r.stderr.split('\n').filter((l) => l.startsWith('warning:')).join('\n');

  test('the first finish has no warning; a second names the first job, says it is billed again, and goes ahead', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    assert.equal(warning(await finishOk(e, jobId('kie'), '--yes')), '');
    const again = await finishOk(e, jobId('kie'), '--yes');
    assert.ok(warning(again).includes(jobId('kie', 2)), again.stderr);
    assert.match(warning(again), /billed/i);
    assert.equal(submits(again.calls).length, 1);
    assert.equal(again.json.job, jobId('kie', 3));
  });

  test('a finish that succeeded counts', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'fal');
    await finishOk(e, jobId('fal'), '--yes', '--wait', '--no-download');
    assert.ok(warning(await finishOk(e, jobId('fal'), '--yes')).includes(jobId('fal', 2)));
  });

  test('a finish at the other resolution is a different job: no warning', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    await finishOk(e, jobId('kie'), '--yes');
    assert.equal(warning(await finishOk(e, jobId('kie'), '--yes', '--res', '4k')), '');
  });

  test('another draft\'s finish doesn\'t count', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'kie');
    await makeDraft(e, 'kie');
    await finishOk(e, jobId('kie', 1), '--yes');
    assert.equal(warning(await finishOk(e, jobId('kie', 2), '--yes')), '');
  });

  for (const [state, provider, fixtureName] of [['failed', 'kie', 'fail'], ['cancelled', 'krea', 'cancelled']]) {
    test(`a finish that ${state} doesn't count`, async (t) => {
      const e = draftEnv(t);
      await makeDraft(e, provider);
      const done = STATE[provider].done;
      // The draft is read, the finishing job ends badly, then the draft is read again.
      e.routes({ [provider]: { states: [done, fixtureName, done] } });
      const bad = await finish(e, jobId(provider), '--yes', '--wait');
      refused(bad, 6, 'job_failed');
      assert.equal(e.spendLines().filter((l) => l.event === 'finished')[0].state, state);
      assert.equal(warning(await finishOk(e, jobId(provider), '--yes')), '');
    });
  }

  test('Krea returns the same job for the same draft and resolution; spend counts it once', async (t) => {
    const e = draftEnv(t);
    const draft = await makeDraft(e, 'krea');
    e.routes({ krea: { id: 2 } });
    const first = await finishOk(e, jobId('krea'), '--yes');
    const again = await finishOk(e, jobId('krea'), '--yes');
    assert.equal(again.json.job, first.json.job);
    const spend = await e.run(['spend', '--json']);
    assert.deepEqual(spend.json.jobs.map((j) => j.job), [jobId('krea', 1), jobId('krea', 2)]);
    approx(spend.json.totalUsd, draft.estimateUsd + first.json.estimateUsd);
  });
});

describe('status never prints fal\'s draft_id', () => {
  test('status, wait and spend, as JSON and as text', async (t) => {
    const e = draftEnv(t);
    await makeDraft(e, 'fal');
    for (const argv of [['status', jobId('fal'), '--json'], ['status', jobId('fal')],
      ['wait', jobId('fal'), '--json', '--no-download'], ['wait', jobId('fal'), '--no-download'], ['spend', '--json']]) {
      const r = await e.run(argv);
      assert.equal(r.code, 0, `${argv.join(' ')}: ${r.stdout}${r.stderr}`);
      if (argv[0] !== 'spend') assert.ok(r.stdout.includes('out/fal-1.mp4'), 'the draft\'s result was read');
      assert.ok(!`${r.stdout}${r.stderr}`.includes(FAL_DRAFT_ID), `${argv.join(' ')}: ${r.stdout}`);
    }
    assert.ok(!e.spendText().includes(FAL_DRAFT_ID));
  });
});

describe('without a provider that makes drafts', () => {
  test('a quote with only other providers connected lists them as unable and chooses none', async (t) => {
    const e = draftEnv(t, ['openrouter'], { userConfig: { showUnconnected: false } });
    const r = await e.run(quoteArgs(MODEL, '--draft'));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.quotes, []);
    assert.equal(r.json.chosen, null);
    assert.deepEqual(r.json.unavailable, [{ provider: 'openrouter', reason: NO_DRAFT_REASON }]);
  });

  test('no keys at all is still no_keys on run', async (t) => {
    const e = draftEnv(t, []);
    const r = await e.run(runDraftArgs());
    refused(r, 3, 'no_keys');
  });
});
