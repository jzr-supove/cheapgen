// scripts/refresh-prices.js turns `prices --check --json` output into an updated price table.
//   applyCheck(prices, check, { today, maxChange = 0.5, reverifyAfterDays = 7 })
//     -> { safe, full, applied, held, reverified, missing, unavailable }
//   node scripts/refresh-prices.js <check.json> <prices.json> <full-out.json> <report.md>
// The pure function is tested in memory; the command with child processes and temp dirs (no network).
//
// The spec doesn't fix the fields of the items in `applied`, `held`, `missing` and `unavailable`, or
// whether `reverified` is a count or a list, so those are checked through helpers that accept both.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/refresh-prices.js', import.meta.url));
const applyCheck = async (...args) => (await import(pathToFileURL(SCRIPT).href)).applyCheck(...args);

const TODAY = '2026-12-08';
const fmt = (x) => `${JSON.stringify(x, null, 2)}\n`;
const clone = (x) => structuredClone(x);
const count = (x) => (Array.isArray(x) ? x.length : x);
const leaves = (x, out = []) => {
  if (x !== null && typeof x === 'object') for (const v of Object.values(x)) leaves(v, out);
  else out.push(x);
  return out;
};
const deepFreeze = (x) => {
  if (x !== null && typeof x === 'object') { Object.values(x).forEach(deepFreeze); Object.freeze(x); }
  return x;
};

// ---------------------------------------------------------------------------------------------
// Builders. Every test case uses its own model name, so identities never collide by accident.

const SECOND = { type: 'perSecond', usd: 0.04 };
const entry = (o = {}) => ({ provider: 'kie', model: 'm', mode: '*', when: { resolution: '480p' }, pricing: { ...SECOND },
  sourceUrl: 'https://example.test/pricing', verifiedOn: '2026-11-20', ...o });
const unitOf = (p) => (p.type === 'perToken' ? p.usdPer1kTokens : p.usd);
const UNIT = { perSecond: 'second', perImage: 'image', perToken: '1k tokens' };
const result = (e, status, liveUsd = null, extra = {}) => ({ provider: e.provider, model: e.model, mode: e.mode, when: e.when,
  bundledUsd: unitOf(e.pricing), liveUsd, unit: UNIT[e.pricing.type], status, reason: null, ...extra });
const check = (...results) => {
  const summary = { same: 0, changed: 0, missing: 0, unavailable: 0, unchecked: 0 };
  for (const r of results) summary[r.status] += 1;
  return { checkedOn: `${TODAY}T06:00:00.000Z`, results, summary, stale: [] };
};
const table = (...entries) => ({ schemaVersion: 1, entries });
const apply = (entries, results, options = {}) => applyCheck(table(...entries), check(...results), { today: TODAY, ...options });
const byModel = (t, model) => t.entries.filter((e) => e.model === model);

/** One entry whose price the check says moved to `live`. */
const moved = (bundled, live, { model = 'mv', type = 'perSecond', ...rest } = {}) => {
  const pricing = type === 'perToken' ? { type, usdPer1kTokens: bundled, fps: 24 } : { type, usd: bundled };
  const e = entry({ model, pricing, ...rest });
  return { e, r: result(e, 'changed', live) };
};

// ---------------------------------------------------------------------------------------------

describe('applyCheck: result shape', () => {
  test('returns safe, full, applied, held, reverified, missing and unavailable', async () => {
    const e = entry({ model: 'shape' });
    const out = await apply([e], [result(e, 'same', 0.04)]);
    assert.deepEqual(Object.keys(out).sort(), ['applied', 'full', 'held', 'missing', 'reverified', 'safe', 'silent', 'unavailable']);
    assert.equal(out.safe.schemaVersion, 1);
    assert.ok(Array.isArray(out.safe.entries) && Array.isArray(out.full.entries));
    for (const k of ['applied', 'held', 'missing', 'unavailable', 'silent']) assert.ok(Array.isArray(out[k]), k);
  });

  test('nothing to do: safe and full equal the input, and every list is empty', async () => {
    const e = entry({ model: 'idle', verifiedOn: '2026-12-07' });
    const input = table(e);
    const out = await applyCheck(input, check(result(e, 'same', 0.04)), { today: TODAY });
    assert.deepEqual(out.safe, input);
    assert.deepEqual(out.full, input);
    assert.equal(out.applied.length + out.held.length + out.missing.length + out.unavailable.length, 0);
    assert.equal(count(out.reverified), 0);
  });
});

describe('applyCheck: changed within maxChange', () => {
  test('is written to safe and full: new unit price, verifiedOn today, everything else as it was', async () => {
    const { e, r } = moved(0.04, 0.045, { model: 'a1', notes: 'a note', live: { kieDescription: 'x' } });
    const out = await apply([e], [r]);
    const want = { ...e, pricing: { type: 'perSecond', usd: 0.045 }, verifiedOn: TODAY };
    assert.deepEqual(out.safe.entries, [want]);
    assert.deepEqual(out.full.entries, [want]);
    assert.equal(JSON.stringify(out.safe.entries[0]), JSON.stringify(want), 'same key order as before');
    assert.equal(out.applied.length, 1);
    assert.equal(out.held.length, 0);
  });

  test('the applied item names the entry and carries the old and the new price', async () => {
    const { e, r } = moved(0.04, 0.045, { model: 'a2', provider: 'fal' });
    const [item] = (await apply([e], [r])).applied;
    const text = JSON.stringify(item);
    assert.ok(text.includes('a2') && text.includes('fal'), text);
    assert.ok(leaves(item).includes(0.04) && leaves(item).includes(0.045), `old and new price in ${text}`);
  });

  test('perImage is written to pricing.usd', async () => {
    const { e, r } = moved(0.035, 0.04, { model: 'a3', type: 'perImage', mode: 'text-to-image', when: { size: '1K' } });
    const out = await apply([e], [r]);
    assert.deepEqual(out.safe.entries[0].pricing, { type: 'perImage', usd: 0.04 });
  });

  test('perToken is written to pricing.usdPer1kTokens; fps stays and no usd appears', async () => {
    const { e, r } = moved(0.014, 0.0155, { model: 'a4', type: 'perToken', provider: 'fal' });
    const out = await apply([e], [r]);
    assert.deepEqual(out.safe.entries[0].pricing, { type: 'perToken', usdPer1kTokens: 0.0155, fps: 24 });
    assert.deepEqual(out.full.entries[0].pricing, { type: 'perToken', usdPer1kTokens: 0.0155, fps: 24 });
    assert.equal(out.safe.entries[0].verifiedOn, TODAY);
  });

  test('other fields of the pricing object (inputFee) stay', async () => {
    const e = entry({ model: 'a5', pricing: { type: 'perImage', usd: 0.03, inputFee: { usdPerMp: 0.015, verifiedOn: '2026-12-05' } } });
    const out = await apply([e], [result(e, 'changed', 0.033)]);
    assert.deepEqual(out.safe.entries[0].pricing, { type: 'perImage', usd: 0.033, inputFee: { usdPerMp: 0.015, verifiedOn: '2026-12-05' } });
  });

  for (const [bundled, live, want] of [
    [0.04, 0.04512345678, 0.0451235],
    [2, 2.123456789, 2.12346],
    [100, 123.456789, 123.457],
    [0.5, 0.6666666666, 0.666667],
    [0.0001, 0.000123456789, 0.000123457],
  ]) {
    test(`rounds to 6 significant digits: ${live} -> ${want}`, async () => {
      const { e, r } = moved(bundled, live, { model: `round-${live}` });
      const out = await apply([e], [r]);
      assert.equal(out.safe.entries[0].pricing.usd, want);
      assert.equal(out.full.entries[0].pricing.usd, want);
    });
  }

  test('a price that went down is applied too', async () => {
    const { e, r } = moved(0.05, 0.045, { model: 'a6' });
    const out = await apply([e], [r]);
    assert.equal(out.safe.entries[0].pricing.usd, 0.045);
    assert.equal(out.applied.length, 1);
  });
});

describe('applyCheck: the maxChange boundary', () => {
  // 0.5 -> 0.75, 1 -> 0.5 and 4 -> 6 are exactly 50% in floating point.
  for (const [bundled, live, label] of [[0.5, 0.75, '+50%'], [1, 0.5, '-50%'], [4, 6, '+50%']]) {
    test(`exactly ${label} (${bundled} -> ${live}) is applied`, async () => {
      const { e, r } = moved(bundled, live, { model: `edge-${bundled}-${live}` });
      const out = await apply([e], [r]);
      assert.equal(out.safe.entries[0].pricing.usd, live);
      assert.equal(out.applied.length, 1);
      assert.equal(out.held.length, 0);
    });
  }

  for (const [bundled, live, label] of [[0.5, 0.76, '+52%'], [1, 0.49, '-51%'], [0.04, 0.2, '+400%']]) {
    test(`just over (${label}: ${bundled} -> ${live}) is held: only full gets it`, async () => {
      const { e, r } = moved(bundled, live, { model: `over-${bundled}-${live}`, verifiedOn: '2026-12-07' });
      const out = await apply([e], [r]);
      assert.deepEqual(out.safe.entries, [e], 'safe keeps the old price and the old verifiedOn');
      assert.deepEqual(out.full.entries[0].pricing, { type: 'perSecond', usd: live });
      assert.equal(out.full.entries[0].verifiedOn, TODAY);
      assert.equal(out.held.length, 1);
      assert.equal(out.applied.length, 0);
      assert.ok(leaves(out.held[0]).includes(bundled) && leaves(out.held[0]).includes(live), JSON.stringify(out.held[0]));
    });
  }

  test('maxChange is an option: 10% holds a 12.5% change that the default applies', async () => {
    const { e, r } = moved(0.04, 0.045, { model: 'opt1' });
    const strict = await apply([e], [r], { maxChange: 0.1 });
    assert.deepEqual(strict.safe.entries, [e]);
    assert.equal(strict.held.length, 1);
    const normal = await apply([e], [r]);
    assert.equal(normal.safe.entries[0].pricing.usd, 0.045);
  });

  test('maxChange 1 applies a doubling and holds anything more', async () => {
    const dbl = moved(0.04, 0.08, { model: 'opt2' });
    const more = moved(0.04, 0.081, { model: 'opt3' });
    const out = await apply([dbl.e, more.e], [dbl.r, more.r], { maxChange: 1 });
    assert.equal(byModel(out.safe, 'opt2')[0].pricing.usd, 0.08);
    assert.equal(byModel(out.safe, 'opt3')[0].pricing.usd, 0.04);
    assert.equal(byModel(out.full, 'opt3')[0].pricing.usd, 0.081);
  });

  test('an applied and a held change in the same check: safe has the first, full has both', async () => {
    const a = moved(0.04, 0.045, { model: 'mix-applied' });
    const h = moved(0.04, 0.09, { model: 'mix-held' });
    const out = await apply([a.e, h.e], [a.r, h.r]);
    assert.equal(out.applied.length, 1);
    assert.equal(out.held.length, 1);
    assert.ok(JSON.stringify(out.applied[0]).includes('mix-applied'));
    assert.ok(JSON.stringify(out.held[0]).includes('mix-held'));
    assert.deepEqual(out.safe.entries.map((x) => [x.model, x.pricing.usd, x.verifiedOn]),
      [['mix-applied', 0.045, TODAY], ['mix-held', 0.04, '2026-11-20']]);
    assert.deepEqual(out.full.entries.map((x) => [x.model, x.pricing.usd, x.verifiedOn]),
      [['mix-applied', 0.045, TODAY], ['mix-held', 0.09, TODAY]]);
  });
});

describe('applyCheck: same (reverify)', () => {
  const sameEntry = (model, verifiedOn) => entry({ model, verifiedOn });
  const run = (verifiedOnByModel, options, today = TODAY) => {
    const entries = Object.entries(verifiedOnByModel).map(([model, v]) => sameEntry(model, v));
    return applyCheck(table(...entries), check(...entries.map((e) => result(e, 'same', 0.0401))), { today, ...options });
  };

  test('3 days old is left alone, 10 days old gets today; both safe and full; the price stays', async () => {
    const out = await run({ recent: '2026-12-05', old: '2026-11-28' });
    for (const t of [out.safe, out.full]) {
      assert.equal(byModel(t, 'recent')[0].verifiedOn, '2026-12-05');
      assert.equal(byModel(t, 'old')[0].verifiedOn, TODAY);
      assert.deepEqual(byModel(t, 'old')[0].pricing, { type: 'perSecond', usd: 0.04 }, 'the table price, not the live 0.0401');
    }
    assert.equal(count(out.reverified), 1);
    assert.equal(out.applied.length, 0);
  });

  test('exactly 7 days old is bumped, 6 days old is not', async () => {
    const out = await run({ seven: '2026-12-01', six: '2026-12-02' });
    assert.equal(byModel(out.safe, 'seven')[0].verifiedOn, TODAY);
    assert.equal(byModel(out.safe, 'six')[0].verifiedOn, '2026-12-02');
    assert.equal(count(out.reverified), 1);
  });

  test('the age is counted in calendar days across a month boundary', async () => {
    const out = await run({ seven: '2026-11-26', six: '2026-11-27' }, {}, '2026-12-03');
    assert.equal(byModel(out.safe, 'seven')[0].verifiedOn, '2026-12-03');
    assert.equal(byModel(out.safe, 'six')[0].verifiedOn, '2026-11-27');
  });

  test('reverifyAfterDays is an option', async () => {
    const out = await run({ recent: '2026-12-05' }, { reverifyAfterDays: 2 });
    assert.equal(byModel(out.safe, 'recent')[0].verifiedOn, TODAY);
    const never = await run({ old: '2026-11-28' }, { reverifyAfterDays: 30 });
    assert.equal(byModel(never.safe, 'old')[0].verifiedOn, '2026-11-28');
    assert.equal(count(never.reverified), 0);
  });
});

describe('applyCheck: missing, unavailable and unchecked', () => {
  const e = (model) => entry({ model, verifiedOn: '2026-10-01' });
  const rows = { missing: e('lost'), unavailable: e('down'), unchecked: e('skip') };
  const run = () => applyCheck(table(...Object.values(rows)),
    check(result(rows.missing, 'missing', null, { reason: 'no matching row' }),
      result(rows.unavailable, 'unavailable', null, { reason: 'no answer' }),
      result(rows.unchecked, 'unchecked', null, { reason: 'needs a key' })), { today: TODAY });

  test('the entries are untouched, however old they are', async () => {
    const out = await run();
    assert.deepEqual(out.safe.entries, Object.values(rows));
    assert.deepEqual(out.full.entries, Object.values(rows));
    assert.equal(count(out.reverified), 0);
  });

  test('missing and unavailable are listed, unchecked is not', async () => {
    const out = await run();
    assert.equal(out.missing.length, 1);
    assert.equal(out.unavailable.length, 1);
    assert.ok(JSON.stringify(out.missing[0]).includes('lost'));
    assert.ok(JSON.stringify(out.unavailable[0]).includes('down'));
    assert.ok(!JSON.stringify([out.missing, out.unavailable]).includes('skip'), 'unchecked entries are not listed');
    assert.equal(out.applied.length + out.held.length, 0);
  });
});

describe('applyCheck: matching entries to results', () => {
  test('identity is provider, model, mode and when; the order of the keys in `when` does not matter', async () => {
    const e = entry({ model: 'id1', when: { resolution: '720p', size: '1K' } });
    const r = result({ ...e, when: { size: '1K', resolution: '720p' } }, 'changed', 0.045);
    const out = await apply([e], [r]);
    assert.equal(out.safe.entries[0].pricing.usd, 0.045);
    assert.deepEqual(out.safe.entries[0].when, { resolution: '720p', size: '1K' }, 'the entry keeps its own key order');
  });

  test('entries that differ only in provider, mode or when each get their own result', async () => {
    const base = { model: 'id2' };
    const rows = [
      entry({ ...base, provider: 'kie', when: { resolution: '480p' } }),
      entry({ ...base, provider: 'fal', when: { resolution: '480p' } }),
      entry({ ...base, provider: 'kie', when: { resolution: '720p' } }),
      entry({ ...base, provider: 'kie', mode: 'image-to-video', when: { resolution: '480p' } }),
    ];
    const results = [
      result(rows[0], 'changed', 0.041),
      result(rows[1], 'changed', 0.042),
      result(rows[2], 'changed', 0.043),
      result(rows[3], 'changed', 0.044),
    ];
    const out = await apply(rows, results);
    assert.deepEqual(out.safe.entries.map((x) => x.pricing.usd), [0.041, 0.042, 0.043, 0.044]);
  });

  test('an entry without a result is untouched, and the others still change', async () => {
    const lone = entry({ model: 'id3-lone', verifiedOn: '2026-10-01' });
    const { e, r } = moved(0.04, 0.045, { model: 'id3' });
    const out = await apply([lone, e], [r]);
    assert.deepEqual(out.safe.entries[0], lone);
    assert.equal(out.safe.entries[1].pricing.usd, 0.045);
  });

  test('a `when` with a list of options matches its result', async () => {
    const e = entry({ model: 'id4', provider: 'fal', when: { resolution: ['480p', '720p', '1080p'] },
      pricing: { type: 'perToken', usdPer1kTokens: 0.014, fps: 24 } });
    const out = await apply([e], [result(e, 'changed', 0.016)]);
    assert.equal(out.safe.entries[0].pricing.usdPer1kTokens, 0.016);
  });
});

describe('applyCheck: purity and formatting', () => {
  const world = () => {
    const a = moved(0.04, 0.045, { model: 'p1' });
    const h = moved(0.04, 0.09, { model: 'p2' });
    const s = entry({ model: 'p3', verifiedOn: '2026-11-01' });
    const m = entry({ model: 'p4' });
    return { entries: [a.e, h.e, s, m], results: [a.r, h.r, result(s, 'same', 0.04), result(m, 'missing', null, { reason: 'gone' })] };
  };

  test('does not change the prices or the check it was given (deeply frozen inputs, and a copy taken before compares equal)', async () => {
    const { entries, results } = world();
    const prices = deepFreeze(table(...entries));
    const frozenCheck = deepFreeze(check(...results));
    const before = clone(prices);
    const out = await applyCheck(prices, frozenCheck, { today: TODAY });
    assert.deepEqual(prices, before);
    assert.equal(out.safe.entries[0].pricing.usd, 0.045, 'the call did its work');
  });

  test('nothing else changes: same entries in the same order, same keys, extra top-level fields kept', async () => {
    const { entries, results } = world();
    const input = { schemaVersion: 1, note: 'kept', entries };
    const out = await applyCheck(input, check(...results), { today: TODAY });
    assert.equal(out.safe.note, 'kept');
    assert.deepEqual(Object.keys(out.safe), ['schemaVersion', 'note', 'entries']);
    assert.equal(out.safe.entries.length, entries.length);
    const expected = clone(input);
    expected.entries[0].pricing.usd = 0.045;
    expected.entries[0].verifiedOn = TODAY;
    expected.entries[2].verifiedOn = TODAY;     // p3 was verified on 2026-11-01 and is the same
    assert.equal(fmt(out.safe), fmt(expected), 'byte for byte, as JSON.stringify(x, null, 2) + newline');
  });
});

// ---------------------------------------------------------------------------------------------
// The command

const dir = mkdtempSync(join(tmpdir(), 'refresh-prices-'));
let seq = 0;
test.after(() => rmSync(dir, { recursive: true, force: true }));

const ENV_NAMES = ['KIE_API_KEY', 'REPLICATE_API_TOKEN', 'WAVESPEED_API_KEY', 'FAL_KEY', 'HIGGSFIELD_API_KEY', 'HF_API_KEY_ID', 'HF_API_KEY_SECRET'];
const utcDate = (offsetDays = 0) => new Date(Date.now() - offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Runs the command in a fresh directory. `prices` and `checkJson` are objects or raw strings. */
function cli({ prices, checkJson, env = {}, pricesText, summary = false } = {}) {
  seq += 1;
  const d = join(dir, `run${seq}`);
  mkdirSync(d);
  const p = {
    check: join(d, 'check.json'), prices: join(d, 'prices.json'), full: join(d, 'full-prices.json'), report: join(d, 'report.md'),
    summary: join(d, 'summary.md'),
  };
  const put = (file, content) => writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  if (checkJson !== undefined) put(p.check, checkJson);
  if (pricesText !== undefined) put(p.prices, pricesText);
  else if (prices !== undefined) put(p.prices, prices);
  if (summary) writeFileSync(p.summary, 'existing line\n');
  const proc = spawnSync(process.execPath, [SCRIPT, p.check, p.prices, p.full, p.report], {
    encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary ? p.summary : '', GITHUB_OUTPUT: '', ...env },
  });
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
  const outputs = Object.fromEntries([...proc.stdout.matchAll(/^([a-z]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
  return { ...proc, p, outputs, pricesOut: read(p.prices), fullOut: read(p.full), reportOut: read(p.report), summaryOut: read(p.summary) };
}

/** Runs `fn` until it didn't straddle midnight UTC; returns { today, ...fn() } so the date can be used in expectations. */
function onOneDay(fn) {
  for (let i = 0; i < 3; i += 1) {
    const today = utcDate();
    const out = fn(today);
    if (utcDate() === today) return { today, ...out };
  }
  throw new Error('the date kept changing');
}

const checkNow = (...results) => ({ ...check(...results), checkedOn: new Date().toISOString() });
const stamp = (e, verifiedOn) => ({ ...e, verifiedOn });

describe('command: files and outputs', () => {
  test('applied change: prices.json gets safe, full-out gets full, formatted byte for byte; committed=true, held=0, missing=0', () => {
    const a = moved(0.041, 0.045, { model: 'c1' });
    const same = entry({ model: 'c1-same' });
    const r = onOneDay((today) => {
      const prices = table(stamp(a.e, utcDate(1)), stamp(same, utcDate(1)));
      const out = cli({ prices, checkJson: checkNow(result(prices.entries[0], 'changed', 0.045), result(prices.entries[1], 'same', 0.04)) });
      return { out, prices, today };
    });
    const { out, prices, today } = r;
    assert.equal(out.status, 0, out.stderr);
    const expected = clone(prices);
    expected.entries[0].pricing.usd = 0.045;
    expected.entries[0].verifiedOn = today;
    assert.equal(out.pricesOut, fmt(expected));
    assert.equal(out.fullOut, fmt(expected), 'nothing held, so full equals safe');
    assert.match(out.stdout, /^committed=true$/m);
    assert.match(out.stdout, /^held=0$/m);
    assert.match(out.stdout, /^missing=0$/m);
    assert.match(out.stdout, /^title=.+$/m);
    assert.ok(out.reportOut && out.reportOut.length > 0);
  });

  test('held change: prices.json is not written at all (even compact input stays byte for byte), full-out has the change, held=1', () => {
    const h = moved(0.04, 0.09, { model: 'c2', verifiedOn: utcDate(1) });
    const input = JSON.stringify(table(h.e));          // compact on purpose: a rewrite would reformat it
    const { out, today } = onOneDay((today) => ({ today, out: cli({ pricesText: input, checkJson: checkNow(h.r) }) }));
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.pricesOut, input);
    assert.match(out.stdout, /^committed=false$/m);
    assert.match(out.stdout, /^held=1$/m);
    assert.match(out.stdout, /^missing=0$/m);
    assert.equal(out.fullOut, fmt(table({ ...h.e, pricing: { type: 'perSecond', usd: 0.09 }, verifiedOn: today })));
  });

  test('nothing changed: prices.json stays byte for byte, committed=false; full-out and the report are still written', () => {
    const e = entry({ model: 'c3', verifiedOn: utcDate(2) });
    const input = JSON.stringify(table(e));
    const out = cli({ pricesText: input, checkJson: checkNow(result(e, 'same', 0.04)) });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.pricesOut, input);
    assert.match(out.stdout, /^committed=false$/m);
    assert.match(out.stdout, /^held=0$/m);
    assert.equal(out.fullOut, fmt(table(e)));
    assert.ok(out.reportOut !== null && out.reportOut.length > 0);
  });

  test('a `same` entry verified 10 days ago is bumped (committed=true), one verified 3 days ago is not', () => {
    const old = entry({ model: 'c4-old', verifiedOn: utcDate(10) });
    const recent = entry({ model: 'c4-recent', verifiedOn: utcDate(3) });
    const { out, today } = onOneDay((today) => ({ today,
      out: cli({ prices: table(old, recent), checkJson: checkNow(result(old, 'same', 0.04), result(recent, 'same', 0.04)) }) }));
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.pricesOut, fmt(table({ ...old, verifiedOn: today }, recent)));
    assert.match(out.stdout, /^committed=true$/m);
  });

  test('missing=<n> counts missing entries; unavailable ones are not counted', () => {
    const rows = ['m1', 'm2', 'u1'].map((model) => entry({ model, verifiedOn: utcDate(1) }));
    const out = cli({ prices: table(...rows), checkJson: checkNow(result(rows[0], 'missing', null, { reason: 'gone' }),
      result(rows[1], 'missing', null, { reason: 'gone' }), result(rows[2], 'unavailable', null, { reason: 'no answer' })) });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^missing=2$/m);
    assert.match(out.stdout, /^committed=false$/m);
  });

  test('held=<n> counts every held change', () => {
    const rows = [0.09, 0.1, 0.2].map((live, i) => moved(0.04, live, { model: `h${i}`, verifiedOn: utcDate(1) }));
    const a = moved(0.04, 0.045, { model: 'h-applied', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(...rows.map((x) => x.e), a.e), checkJson: checkNow(...rows.map((x) => x.r), a.r) });
    assert.match(out.stdout, /^held=3$/m);
    assert.match(out.stdout, /^committed=true$/m);
  });

  test('the title is one line that mentions prices, and names no key variable', () => {
    const a = moved(0.041, 0.045, { model: 'c5', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(a.e), checkJson: checkNow(a.r) });
    const title = out.outputs.title;
    assert.ok(title && title.length > 0, out.stdout);
    assert.match(title, /price/i);
    for (const name of ENV_NAMES) assert.ok(!title.includes(name), name);
  });

  test('appends the report to GITHUB_STEP_SUMMARY when it is set, and keeps what was there', () => {
    const a = moved(0.041, 0.045, { model: 'c6', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(a.e), checkJson: checkNow(a.r), summary: true });
    assert.equal(out.status, 0, out.stderr);
    assert.ok(out.summaryOut.startsWith('existing line\n'), 'appended, not overwritten');
    assert.ok(out.summaryOut.includes(out.reportOut.trim()));
  });

  test('without GITHUB_STEP_SUMMARY it writes no summary file', () => {
    const e = entry({ model: 'c7', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(e), checkJson: checkNow(result(e, 'same', 0.04)) });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.summaryOut, null);
  });
});

describe('command: unusable input exits 1 and writes nothing', () => {
  const prices = table(entry({ model: 'bad' }));
  const goodPrices = JSON.stringify(prices);
  const emptySummary = { same: 0, changed: 0, missing: 0, unavailable: 0, unchecked: 0 };
  const cases = {
    'a missing check file': { checkJson: undefined },
    'a check file that is not JSON': { checkJson: 'this is not json {' },
    'an { error } result': { checkJson: { error: { code: 'x', message: 'boom' } } },
    'a check without summary': { checkJson: { checkedOn: '2026-11-21', results: [], stale: [] } },
    'a check without results': { checkJson: { checkedOn: '2026-11-21', summary: emptySummary, stale: [] } },
    'a check whose results is not a list': { checkJson: { checkedOn: '2026-11-21', summary: emptySummary, results: {}, stale: [] } },
    'a prices file that is missing': { checkJson: check(), pricesText: undefined, noPrices: true },
    'a prices file that is not JSON': { checkJson: check(), pricesText: 'nope' },
  };
  for (const [name, c] of Object.entries(cases)) {
    test(`${name}`, () => {
      const out = cli({ pricesText: c.noPrices ? undefined : (c.pricesText ?? goodPrices), checkJson: c.checkJson, summary: true });
      assert.doesNotMatch(out.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, 'the script must exist and reject the input itself');
      assert.equal(out.status, 1, out.stderr);
      assert.equal(out.fullOut, null, 'no full-out file');
      assert.equal(out.reportOut, null, 'no report file');
      assert.equal(out.summaryOut, 'existing line\n', 'job summary untouched');
      assert.doesNotMatch(out.stdout, /committed=|held=|missing=|title=/);
      if (!c.noPrices) assert.equal(out.pricesOut, c.pricesText ?? goodPrices, 'prices file untouched');
    });
  }

  test('too few arguments: non-zero exit, nothing written', () => {
    seq += 1;
    const d = join(dir, `run${seq}`);
    mkdirSync(d);
    const proc = spawnSync(process.execPath, [SCRIPT, join(d, 'check.json')], { encoding: 'utf8' });
    assert.doesNotMatch(proc.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/);
    assert.notEqual(proc.status, 0);
    assert.doesNotMatch(proc.stdout, /committed=/);
  });
});

// ---------------------------------------------------------------------------------------------
// The report (ported from test/price-check-report.test.js; sections are found by their headings)

const lines = (s) => s.split('\n');
const section = (body, name, not = null) => {
  const all = lines(body);
  const start = all.findIndex((l) => /^#{1,6}\s/.test(l) && name.test(l) && !(not && not.test(l)));
  if (start < 0) return [];
  const end = all.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  return all.slice(start + 1, end < 0 ? undefined : end);
};
const rowsWith = (sectionLines, ...needles) => sectionLines.filter((l) => l.trimStart().startsWith('|') && needles.every((n) => l.includes(n)));

const APPLIED = /applied/i;                    // not a heading such as "Held (not applied)"
const NOT_APPLIED = /held|not applied|not checked|missing|unavailable/i;
const HELD = /held/i;
const PROBLEMS = /missing|unavailable/i;
const NOT_CHECKED = /not checked/i;

describe('command: the report', () => {
  const up = moved(0.041, 0.045, { model: 'seedance-2.0-mini', provider: 'kie', verifiedOn: utcDate(1) });
  const down = moved(0.05, 0.045, { model: 'seedream-5-pro', provider: 'fal', type: 'perImage', mode: 'image', when: { size: '1K' }, verifiedOn: utcDate(1) });
  const big = moved(0.04, 0.09, { model: 'seedance-2.5', provider: 'replicate', verifiedOn: utcDate(1) });
  const steady = entry({ model: 'steady-model', verifiedOn: utcDate(1) });
  const gone = entry({ model: 'gone-model', when: { resolution: '720p' }, verifiedOn: utcDate(1) });
  const flaky = entry({ model: 'flaky-model', provider: 'wavespeed', verifiedOn: utcDate(1) });
  const uncheckedRows = (n, provider, model) => Array.from({ length: n }, (_, i) => entry({ provider, model, when: { n: i }, verifiedOn: utcDate(1) }));
  const rep = uncheckedRows(30, 'replicate', 'rep-unchecked-model');
  const needKey = uncheckedRows(12, 'fal', 'fal-unchecked-model');
  const fit = uncheckedRows(5, 'fal', 'fal-unchecked-model').map((e, i) => ({ ...e, when: { n: 100 + i } }));
  const all = [up.e, down.e, big.e, steady, gone, flaky, ...rep, ...needKey, ...fit];
  const results = [up.r, down.r, big.r, result(steady, 'same', 0.04),
    result(gone, 'missing', null, { reason: 'no matching row in the live price list' }),
    result(flaky, 'unavailable', null, { reason: 'price request failed (503)' }),
    ...rep.map((e) => result(e, 'unchecked', null, { reason: 'no price API' })),
    ...needKey.map((e) => result(e, 'unchecked', null, { reason: 'needs a key' })),
    ...fit.map((e) => result(e, 'unchecked', null, { reason: 'unit "per megapixel" does not fit' }))];
  const out = cli({ prices: table(...all), checkJson: checkNow(...results) });
  const body = out.reportOut ?? '';

  test('the command ran', () => {
    assert.doesNotMatch(out.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/);
    assert.equal(out.status, 0, out.stderr);
  });

  test('applied: a row with provider, model, options, both prices and the signed relative change', () => {
    const rows = section(body, APPLIED, NOT_APPLIED);
    assert.equal(rowsWith(rows, 'kie', 'seedance-2.0-mini', '480p', '0.041', '0.045').length, 1, body);
    assert.match(rowsWith(rows, 'seedance-2.0-mini')[0], /\+9\.8\s?%/);
    assert.equal(rowsWith(rows, 'fal', 'seedream-5-pro', '1K', '0.05', '0.045').length, 1, body);
    assert.match(rowsWith(rows, 'seedream-5-pro')[0], /-10(\.0)?\s?%/);
  });

  test('held: a change over 50% is listed under held with the same columns, and not under applied', () => {
    const held = rowsWith(section(body, HELD), 'replicate', 'seedance-2.5', '0.04', '0.09');
    assert.equal(held.length, 1, body);
    assert.match(held[0], /\+125(\.0)?\s?%/);
    assert.equal(rowsWith(section(body, APPLIED, NOT_APPLIED), 'seedance-2.5').length, 0);
    assert.equal(rowsWith(section(body, HELD), 'seedance-2.0-mini').length, 0, 'an applied change is not held');
  });

  test('missing and unavailable: one row each, with the reason', () => {
    const rows = section(body, PROBLEMS);
    assert.equal(rowsWith(rows, 'kie', 'gone-model', 'no matching row in the live price list').length, 1, body);
    assert.equal(rowsWith(rows, 'wavespeed', 'flaky-model', 'price request failed (503)').length, 1, body);
  });

  test('rows that are the same appear in no table', () => {
    assert.ok(rowsWith(lines(body), 'seedance-2.0-mini').length > 0, 'the report has tables');
    assert.equal(rowsWith(lines(body), 'steady-model').length, 0);
  });

  test('not checked: grouped by provider and reason with a count, never one by one', () => {
    assert.ok(!body.includes('rep-unchecked-model'));
    assert.ok(!body.includes('fal-unchecked-model'));
    const group = (...n) => section(body, NOT_CHECKED).filter((l) => n.every((x) => l.includes(x)));
    assert.equal(group('replicate', 'no price API', '30').length, 1, body);
    assert.equal(group('fal', 'needs a key', '12').length, 1, body);
    assert.equal(group('fal', 'does not fit', '5').length, 1, body);
  });
});

describe('command: the report is safe to post', () => {
  test('never names a key variable, in the report, the title, the summary or the output, even when a reason does', () => {
    const rows = ['k1', 'k2', 'k3', 'k4'].map((model) => entry({ model, provider: 'fal', verifiedOn: utcDate(1) }));
    const a = moved(0.041, 0.045, { model: 'k0', verifiedOn: utcDate(1) });
    const res = [a.r,
      result(rows[0], 'missing', null, { reason: 'set FAL_KEY to check this' }),
      result(rows[1], 'unavailable', null, { reason: 'needs a key: KIE_API_KEY or HF_API_KEY_ID + HF_API_KEY_SECRET' }),
      result(rows[2], 'unchecked', null, { reason: 'needs WAVESPEED_API_KEY' }),
      result(rows[3], 'unchecked', null, { reason: 'needs REPLICATE_API_TOKEN and HIGGSFIELD_API_KEY' })];
    const out = cli({ prices: table(a.e, ...rows), checkJson: checkNow(...res), summary: true });
    assert.equal(out.status, 0, out.stderr);
    for (const name of ENV_NAMES) {
      for (const [where, text] of Object.entries({ report: out.reportOut, summary: out.summaryOut, stdout: out.stdout, full: out.fullOut })) {
        assert.ok(!text.includes(name), `${where} names ${name}`);
      }
    }
    assert.match(out.reportOut, /unavailable/i);
  });

  test('escapes | in table cells and keeps each row on one line', () => {
    const pipe = entry({ model: 'a|b', provider: 'kie', verifiedOn: utcDate(1) });
    const pipeReason = entry({ model: 'pipe-reason', verifiedOn: utcDate(1) });
    const multi = entry({ model: 'multi-line', verifiedOn: utcDate(1) });
    const a = moved(0.041, 0.045, { model: 'x|y', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(a.e, pipe, pipeReason, multi), checkJson: checkNow(a.r,
      result(pipe, 'missing', null, { reason: 'plain' }),
      result(pipeReason, 'missing', null, { reason: 'bad | reason' }),
      result(multi, 'unavailable', null, { reason: 'first line\nsecond line' })) });
    assert.equal(out.status, 0, out.stderr);
    const body = out.reportOut;
    assert.equal(rowsWith(section(body, APPLIED, NOT_APPLIED), 'x\\|y').length, 1, body);
    assert.equal(rowsWith(section(body, PROBLEMS), 'a\\|b').length, 1, body);
    assert.equal(rowsWith(section(body, PROBLEMS), 'bad \\| reason').length, 1, body);
    assert.equal(rowsWith(section(body, PROBLEMS), 'multi-line', 'first line', 'second line').length, 1, 'newline folded into the cell');
    // Unescaped pipes: every row of one table has the same number of cells.
    const cells = (l) => l.replace(/\\\|/g, '').split('|').length;
    const problemRows = section(body, PROBLEMS).filter((l) => l.trimStart().startsWith('|'));
    assert.ok(problemRows.length >= 4, body);
    assert.equal(new Set(problemRows.map(cells)).size, 1, `rows of one table differ in cell count:\n${problemRows.join('\n')}`);
  });
});

describe('applyCheck: account-priced providers go to review', () => {
  // WaveSpeed's and Higgsfield's price APIs answer with the checking account's own price, so a
  // discount of that account must never reach main without review.
  for (const provider of ['wavespeed', 'higgsfield']) {
    test(`a small ${provider} change is held, not applied`, async () => {
      const { e, r } = moved(0.04, 0.042, { model: `acct-${provider}`, provider });
      const out = await apply([e], [r]);
      assert.deepEqual(out.safe.entries, [e]);
      assert.equal(out.full.entries[0].pricing.usd, 0.042);
      assert.equal(out.held.length, 1);
      assert.equal(out.applied.length, 0);
    });
  }

  test('an unchanged wavespeed price is still re-dated', async () => {
    const e = entry({ model: 'acct-same', provider: 'wavespeed', verifiedOn: '2026-11-20' });
    const out = await apply([e], [result(e, 'same', 0.04)]);
    assert.equal(out.safe.entries[0].verifiedOn, TODAY);
  });

  test('reviewProviders is an option: an empty list applies a small wavespeed change', async () => {
    const { e, r } = moved(0.04, 0.042, { model: 'acct-opt', provider: 'wavespeed' });
    const out = await apply([e], [r], { reviewProviders: [] });
    assert.equal(out.safe.entries[0].pricing.usd, 0.042);
  });
});

describe('a provider that answered for no price at all', () => {
  test('applyCheck lists it in `silent`: every checked row unavailable, none same, changed or missing', async () => {
    const f1 = entry({ model: 's1', provider: 'fal' });
    const f2 = entry({ model: 's2', provider: 'fal' });
    const f3 = entry({ model: 's3', provider: 'fal' });
    const w1 = entry({ model: 's4', provider: 'wavespeed' });
    const w2 = entry({ model: 's5', provider: 'wavespeed' });
    const r1 = entry({ model: 's6', provider: 'replicate' });
    const out = await apply([f1, f2, f3, w1, w2, r1], [
      result(f1, 'unavailable', null, { reason: 'x' }), result(f2, 'unavailable', null, { reason: 'x' }),
      result(f3, 'unchecked', null, { reason: 'needs a key' }),
      result(w1, 'unavailable', null, { reason: 'x' }), result(w2, 'same', 0.04),
      result(r1, 'unchecked', null, { reason: 'no tier' })]);
    assert.deepEqual(out.silent, ['fal']);
  });

  test('the command prints silent=<providers> and the report and title name them', () => {
    const f = entry({ model: 'q1', provider: 'fal', verifiedOn: utcDate(1) });
    const k = entry({ model: 'q2', provider: 'kie', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(f, k), checkJson: checkNow(result(f, 'unavailable', null, { reason: 'fal answered HTTP 403' }),
      result(k, 'same', 0.04)) });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^silent=fal$/m);
    assert.match(out.outputs.title, /fal/);
    assert.match(out.reportOut, /no price from fal/i);
  });

  test('silent is empty when every provider answered for something', () => {
    const k = entry({ model: 'q3', provider: 'kie', verifiedOn: utcDate(1) });
    const out = cli({ prices: table(k), checkJson: checkNow(result(k, 'same', 0.04)) });
    assert.match(out.stdout, /^silent=$/m);
  });
});
