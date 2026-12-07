#!/usr/bin/env node
// Applies `cheapgen prices --check --json` output to the price table, for the daily
// price-refresh workflow.
//
//   node scripts/refresh-prices.js <check.json> <prices.json> <full-out.json> <report.md>
//
// - <prices.json> is rewritten with the safe table (changes within 50%, dates of prices checked
//   again), only when it differs.
// - <full-out.json> gets the full table: the safe one plus the larger changes, for review.
// - <report.md> gets the report, which is also appended to $GITHUB_STEP_SUMMARY when set.
// - Prints `committed=`, `held=`, `missing=`, `silent=` and `title=` lines for $GITHUB_OUTPUT.
// Exits 1 and writes nothing when an input isn't usable, so a broken check fails the job.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { identity } from '../src/pricing/remote.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// The report may be posted publicly: never name the variables that hold keys.
const KEY_VARS = /\b(KIE_API_KEY|REPLICATE_API_TOKEN|WAVESPEED_API_KEY|FAL_KEY|HIGGSFIELD_API_KEY|HF_API_KEY_ID|HF_API_KEY_SECRET)\b/g;
const clean = (s) => String(s ?? '').replace(KEY_VARS, 'its key').replace(/\r?\n/g, ' ');
const cell = (s) => clean(s).replace(/\|/g, '\\|');

const options = (when) => Object.values(when ?? {}).flat().join(' / ') || 'any';
const price = (n) => (typeof n === 'number' && Number.isFinite(n) ? String(Number(n.toPrecision(6))) : '—');

function relativeChange(from, to) {
  if (typeof from !== 'number' || typeof to !== 'number' || from === 0) return '—';
  const rounded = Math.round(((to - from) / from) * 1000) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

/**
 * Providers whose price APIs answer with the price the checking account pays, discounts included.
 * Their changes always go to review: a discount of the account that runs the check must not become
 * everyone's table price.
 */
export const ACCOUNT_PRICED = ['wavespeed', 'higgsfield'];

const UNIT_FIELD = { perSecond: 'usd', perImage: 'usd', perToken: 'usdPer1kTokens' };
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * @param {{ entries: object[] }} prices  the price table (not changed)
 * @param {{ results: object[] }} check   `prices --check --json` output
 * @param {{ today: string, maxChange?: number, reverifyAfterDays?: number, reviewProviders?: string[] }} opts
 * @returns {{ safe: object, full: object, applied: object[], held: object[], reverified: number,
 *             missing: object[], unavailable: object[], silent: string[] }}
 *   `silent`: providers that gave no price at all (every row checked there was unavailable), which
 *   usually means a broken or under-permitted key.
 */
export function applyCheck(prices, check, { today, maxChange = 0.5, reverifyAfterDays = 7, reviewProviders = ACCOUNT_PRICED }) {
  const byId = new Map(check.results.map((r) => [identity(r), r]));
  const safe = structuredClone(prices);
  const full = structuredClone(prices);
  const out = { safe, full, applied: [], held: [], reverified: 0, missing: [], unavailable: [], silent: [] };

  prices.entries.forEach((e, i) => {
    const r = byId.get(identity(e));
    if (!r) return;
    const row = { provider: e.provider, model: e.model, mode: e.mode, when: e.when, unit: r.unit, reason: r.reason ?? null };
    if (r.status === 'missing' || r.status === 'unavailable') {
      out[r.status].push(row);
      return;
    }
    if (r.status === 'same') {
      if (daysBetween(e.verifiedOn, today) >= reverifyAfterDays) {
        safe.entries[i].verifiedOn = today;
        full.entries[i].verifiedOn = today;
        out.reverified += 1;
      }
      return;
    }
    const field = UNIT_FIELD[e.pricing?.type];
    if (r.status !== 'changed' || !field || typeof r.liveUsd !== 'number' || !Number.isFinite(r.liveUsd)) return;
    const from = e.pricing[field];
    const to = Number(r.liveUsd.toPrecision(6));
    const change = { ...row, fromUsd: from, toUsd: to };
    const update = (t) => { t.entries[i].pricing[field] = to; t.entries[i].verifiedOn = today; };
    update(full);
    const small = from > 0 && Math.abs(to - from) / from <= maxChange;
    if (small && !reviewProviders.includes(e.provider)) {
      update(safe);
      out.applied.push(change);
    } else {
      out.held.push(change);
    }
  });
  const answered = new Set(check.results.filter((r) => ['same', 'changed', 'missing'].includes(r.status)).map((r) => r.provider));
  const failed = new Set(check.results.filter((r) => r.status === 'unavailable').map((r) => r.provider));
  out.silent = [...failed].filter((p) => !answered.has(p)).sort();
  return out;
}

const changeTable = (rows) => ['| Provider | Model | Options | Was | Now | Unit | Change |', '|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${cell(r.provider)} | ${cell(r.model)} | ${cell(options(r.when))} | ${price(r.fromUsd)} `
    + `| ${price(r.toUsd)} | ${cell(r.unit)} | ${relativeChange(r.fromUsd, r.toUsd)} |`)];

/**
 * @returns {{ title: string, body: string }}
 */
export function buildReport(result, check, { today, maxChange = 0.5 }) {
  const { applied, held, missing, unavailable, reverified, silent = [] } = result;
  const pct = `${Math.round(maxChange * 100)}%`;
  const lines = [
    `Price refresh, ${today}.`,
    '',
    `- applied: ${applied.length}`,
    `- held for review: ${held.length}`,
    `- checked again, date updated: ${reverified}`,
    `- missing: ${missing.length}`,
    `- unavailable: ${unavailable.length}`,
  ];
  if (silent.length) {
    lines.push('', `**No price from ${silent.map(clean).join(', ')}.** Every price checked there was unavailable. `
      + 'Check that provider\'s repository secret: it may be missing, expired, or lack the permission to read prices.');
  }
  if (applied.length) lines.push('', '### Applied', '', ...changeTable(applied));
  if (held.length) {
    lines.push('', '### Held for review', '',
      `Changes over ${pct}, and every change to ${ACCOUNT_PRICED.join(' or ')}, whose price APIs answer with the `
      + 'checking account\'s own price.', '', ...changeTable(held), '',
      'These are in the pull request, not on main. Check them on the provider\'s own page before merging.');
  }
  const problems = [...missing.map((r) => ['missing', r]), ...unavailable.map((r) => ['unavailable', r])];
  if (problems.length) {
    lines.push('', '### Missing or unavailable', '', '| Status | Provider | Model | Options | Reason |', '|---|---|---|---|---|',
      ...problems.map(([status, r]) => `| ${status} | ${cell(r.provider)} | ${cell(r.model)} | ${cell(options(r.when))} | ${cell(r.reason)} |`));
  }
  const unchecked = new Map();
  for (const r of check.results.filter((x) => x.status === 'unchecked')) {
    const key = `${clean(r.provider)}: ${clean(r.reason) || 'no reason given'}`;
    unchecked.set(key, (unchecked.get(key) ?? 0) + 1);
  }
  if (unchecked.size) {
    lines.push('', '### Not checked', '');
    for (const [key, n] of unchecked) lines.push(`- ${key} (${n})`);
  }
  lines.push('', 'Prices are estimates; each provider\'s bill is authoritative.');
  const title = clean(`Price refresh ${today}: ${applied.length} applied, ${held.length} held, ${missing.length} missing`
    + (silent.length ? `, no price from ${silent.join(', ')}` : ''));
  return { title, body: `${lines.join('\n')}\n` };
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`can't read the ${what} ${file}: ${err.code ?? err.message}`);
  }
}

function readCheck(file) {
  const check = readJson(file, 'check');
  if (!check || typeof check !== 'object' || check.error) {
    throw new Error(`${file} is an error result: ${clean(check?.error?.message ?? 'no details')}`);
  }
  if (!check.summary || typeof check.summary !== 'object' || !Array.isArray(check.results)) {
    throw new Error(`${file} has no summary or results; is it \`prices --check --json\` output?`);
  }
  return check;
}

function readPrices(file) {
  const prices = readJson(file, 'price table');
  if (!prices || typeof prices !== 'object' || !Array.isArray(prices.entries)) throw new Error(`${file} has no entries`);
  return prices;
}

const format = (table) => `${JSON.stringify(table, null, 2)}\n`;

function cli(argv) {
  const [checkFile, pricesFile, fullFile, reportFile] = argv;
  if (!checkFile || !pricesFile || !fullFile || !reportFile) {
    process.stderr.write('usage: node scripts/refresh-prices.js <check.json> <prices.json> <full-out.json> <report.md>\n');
    return 1;
  }
  const today = new Date().toISOString().slice(0, 10);
  let check;
  let prices;
  try {
    check = readCheck(checkFile);
    prices = readPrices(pricesFile);
  } catch (err) {
    process.stderr.write(`refresh-prices: ${clean(err.message)}\n`);
    return 1;
  }
  const result = applyCheck(prices, check, { today });
  const report = buildReport(result, check, { today });
  const committed = JSON.stringify(result.safe) !== JSON.stringify(prices);
  if (committed) fs.writeFileSync(pricesFile, format(result.safe));
  fs.writeFileSync(fullFile, format(result.full));
  fs.writeFileSync(reportFile, report.body);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.body);
  process.stdout.write(`committed=${committed}\nheld=${result.held.length}\nmissing=${result.missing.length}\n`
    + `silent=${result.silent.map(clean).join(',')}\ntitle=${report.title}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = cli(process.argv.slice(2));
}
