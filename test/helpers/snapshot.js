// A data dir for tests that depend on specific prices, price orderings or verifiedOn dates.
//
// data/prices.json is rewritten by the scheduled price refresh, so those tests must not read it.
// This dir holds the REAL data/models.json and data/frame-sizes.json (so model, mode and request
// changes are still tested against the real catalog) together with the frozen prices from
// test/fixtures/prices-snapshot.json (a byte-identical copy of data/prices.json as of v0.2.0).
// Kie's Seedance blocks, gone from the real catalog, are added back from
// test/fixtures/kie-seedance-providers.json to match those prices. OpenRouter and Krea, which
// came after the snapshot, are taken out: the snapshot has no prices for them.
//
// Files are copied into a temp dir once per test process (each test file runs in its own process)
// and removed again when the process exits. Tests that only check the structure of the real data
// keep using DEFAULT_DATA_DIR from src/catalog.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog, DEFAULT_DATA_DIR } from '../../src/catalog.js';

export const SNAPSHOT_PRICES = fileURLToPath(new URL('../fixtures/prices-snapshot.json', import.meta.url));
const KIE_SEEDANCE = fileURLToPath(new URL('../fixtures/kie-seedance-providers.json', import.meta.url));

const AFTER_SNAPSHOT = ['openrouter', 'krea'];

/**
 * The real models with Kie put back, first, on the Seedance models. Kie stopped selling Seedance
 * on 2026-12-19, but the snapshot prices date from before that, and the Kie video request code
 * stays in case Kie brings the models back.
 */
function withKieSeedance(models) {
  const blocks = JSON.parse(fs.readFileSync(KIE_SEEDANCE, 'utf8'));
  for (const [id, kie] of Object.entries(blocks)) {
    if (id.startsWith('_') || !models[id]) continue;
    models[id].providers = { kie, ...models[id].providers };
  }
  // OpenRouter and Krea came after the snapshot prices (v0.2.0), so they have no price in it.
  for (const m of Object.values(models)) for (const p of AFTER_SNAPSHOT) delete m.providers[p];
  return models;
}

/** Real models.json and frame-sizes.json next to the snapshot prices, with a trailing slash. */
export const SNAPSHOT_DATA_DIR = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-snapshot-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  fs.copyFileSync(path.join(DEFAULT_DATA_DIR, 'frame-sizes.json'), path.join(dir, 'frame-sizes.json'));
  fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify(withKieSeedance(
    JSON.parse(fs.readFileSync(path.join(DEFAULT_DATA_DIR, 'models.json'), 'utf8')))));
  fs.copyFileSync(SNAPSHOT_PRICES, path.join(dir, 'prices.json'));
  return dir + path.sep;
})();

/** The catalog loaded from SNAPSHOT_DATA_DIR. */
export const snapshotCatalog = loadCatalog(SNAPSHOT_DATA_DIR);

/** A fresh copy of the snapshot data dir (for tests that edit the prices). Removed after the test. */
export function copySnapshotDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-snapshot-copy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of fs.readdirSync(SNAPSHOT_DATA_DIR)) fs.copyFileSync(path.join(SNAPSHOT_DATA_DIR, f), path.join(dir, f));
  return dir;
}
