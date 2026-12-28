// Frozen price rows with sales (docs/features/sale-end-dates/spec.md) and a data dir holding them.
// The amounts are the spec's own, copied here: data/prices.json is rewritten by the daily job.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DATA_DIR } from '../../src/catalog.js';

export const END = '2027-01-31T16:00:00Z';
export const NEW_YEAR = '2027-01-01T00:00:00Z';
export const VERIFIED = '2026-12-25';

export const row = (o = {}) => ({ provider: 'kie', model: 'seedance-2.6-flash', mode: '*', when: { resolution: '720p' },
  pricing: { type: 'perSecond', usd: 0.11 }, sourceUrl: 'https://example.test/pricing', verifiedOn: VERIFIED, ...o });

/** A row on sale: `usd` now, `regular` from `endsAt` on. */
export const onSale = (usd, regular, { endsAt = END, pricing = {}, ...o } = {}) =>
  row({ pricing: { type: 'perSecond', usd, ...pricing }, sale: { endsAt, regular }, ...o });

/** A data dir with the real models and frame sizes and only these price rows. Removed after the test. */
export function saleDataDir(t, entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-sale-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of ['models.json', 'frame-sizes.json']) fs.copyFileSync(path.join(DEFAULT_DATA_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'prices.json'), JSON.stringify({ schemaVersion: 1, entries }));
  return dir;
}
