#!/usr/bin/env node
// Reports image and video models that are new, or back, on Kie, for the daily price-refresh
// workflow. The price check only looks at prices cheapgen already has, so it can't see them.
//
//   node scripts/kie-models.js <known.json> <report.md>
//
// - <known.json> lists the models already seen. A new model is reported once and added; a model
//   that left Kie is removed, so it is reported again when it returns.
// - New models are appended to <report.md>, and to $GITHUB_STEP_SUMMARY when set.
// - Prints `new=` and `changed=` lines for $GITHUB_OUTPUT.
// When Kie's price list can't be read, nothing is written and the exit code is 0: the price
// refresh must not fail because of this. Exits 1 when <known.json> isn't usable.
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { loadKiePriceList, USD_PER_CREDIT } from '../src/providers/kie-price-list.js';

const MEDIA_UNIT = /\b(image|second|video|megapixel|generation|upscale)s?\b/i;
const MEDIA_NAME = /image|video/i;

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cell = (s) => oneLine(s).replace(/\|/g, '\\|');
const nameOf = (row) => oneLine(String(row.modelDescription ?? '').split(',')[0]);
const keyOf = (name) => oneLine(name).toLowerCase();
const byKey = (a, b) => (keyOf(a) < keyOf(b) ? -1 : Number(keyOf(a) > keyOf(b)));

/**
 * @param {object[]} rows   Kie's price list
 * @param {string[]} known  names of the models already seen
 * @returns {{ added: { name: string, rows: object[] }[], models: string[], changed: boolean } | null}
 *   null when fewer than half of the known models are there: a partial answer, not a mass removal
 */
export function compareModels(rows, known) {
  const live = new Map();
  for (const row of rows) {
    const name = nameOf(row);
    if (!name) continue;
    if (!live.has(keyOf(name))) live.set(keyOf(name), { name, rows: [] });
    live.get(keyOf(name)).rows.push(row);
  }
  for (const [key, m] of live) {
    if (!MEDIA_NAME.test(m.name) && !m.rows.some((r) => MEDIA_UNIT.test(r.creditUnit ?? ''))) live.delete(key);
  }

  const kept = known.filter((name) => live.has(keyOf(name)));
  if (kept.length < known.length / 2) return null;
  const seen = new Set(known.map(keyOf));
  const added = [...live].filter(([key]) => !seen.has(key)).map(([, m]) => m).sort((a, b) => byKey(a.name, b.name));
  return { added, models: [...kept, ...added.map((m) => m.name)].sort(byKey), changed: added.length > 0 || kept.length < known.length };
}

function priceOf(row) {
  const given = row.usdPrice !== undefined && row.usdPrice !== null && row.usdPrice !== '';
  return given ? Number(row.usdPrice) : Number(row.creditPrice) * USD_PER_CREDIT;
}

/** A model's price range for each unit it is sold by, e.g. "$0.3325 to $1.335 per second". */
function priceRanges(rows) {
  const units = new Map();
  for (const row of rows) {
    const unit = oneLine(row.creditUnit);
    const usd = priceOf(row);
    if (Number.isFinite(usd)) units.set(unit, [...(units.get(unit) ?? []), usd]);
  }
  return [...units].map(([unit, prices]) => {
    const [low, high] = [Math.min(...prices), Math.max(...prices)];
    return `$${low}${high > low ? ` to $${high}` : ''} ${unit}`;
  }).join('; ') || 'no price';
}

const section = (added) => ['', '### New or back on Kie', '',
  'Image and video models on [Kie\'s price list](https://kie.ai/pricing) that weren\'t there at the last check. '
  + 'cheapgen doesn\'t add them by itself.', '',
  '| Model | Prices | Price range |', '|---|---|---|',
  ...added.map((m) => `| ${cell(m.name)} | ${m.rows.length} | ${cell(priceRanges(m.rows))} |`), ''].join('\n');

function readKnown(file) {
  const { models } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(models) || !models.every((m) => typeof m === 'string')) throw new Error('it has no "models" list of names');
  return models;
}

async function cli([knownFile, reportFile]) {
  if (!knownFile || !reportFile) {
    process.stderr.write('usage: node scripts/kie-models.js <known.json> <report.md>\n');
    return 1;
  }
  let known;
  try {
    known = readKnown(knownFile);
  } catch (err) {
    process.stderr.write(`kie-models: can't use ${knownFile}: ${err.message}\n`);
    return 1;
  }

  // The price check that ran before this one left the list in the same cache.
  const rows = await loadKiePriceList({ fetch: globalThis.fetch, now: () => new Date(), homedir: os.homedir(),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) });
  const result = rows && compareModels(rows, known);
  if (!result) {
    process.stderr.write(`kie-models: Kie's price list ${rows ? 'looks incomplete' : 'didn\'t answer'}; new models were not checked\n`);
    process.stdout.write('new=0\nchanged=false\n');
    return 0;
  }

  const { added, models, changed } = result;
  if (changed) fs.writeFileSync(knownFile, `${JSON.stringify({ models }, null, 2)}\n`);
  if (added.length) {
    fs.appendFileSync(reportFile, section(added));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, section(added));
  }
  process.stdout.write(`new=${added.length}\nchanged=${changed}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await cli(process.argv.slice(2));
}
