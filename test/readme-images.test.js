// scripts/readme-images.js draws the README's price images from the price table with the CLI's own
// quote command. The committed images must match data/prices.json: the daily price refresh
// regenerates them, and this test catches a price edited by hand without them.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderAll, priceGrid, demoQuote, IMAGES_DIR } from '../scripts/readme-images.js';
import { SNAPSHOT_DATA_DIR } from './helpers/snapshot.js';

describe('README images', () => {
  test('the committed images match data/prices.json (run `node scripts/readme-images.js` if not)', async () => {
    const images = await renderAll();
    for (const [name, svg] of Object.entries(images)) {
      assert.equal(fs.readFileSync(path.join(IMAGES_DIR, name), 'utf8'), svg, `docs/images/${name} is out of date`);
    }
  });

  test('the same data gives the same images, byte for byte', async () => {
    assert.deepEqual(await renderAll(SNAPSHOT_DATA_DIR), await renderAll(SNAPSHOT_DATA_DIR));
  });

  test('the grid has every model and option, with a price only where a provider offers it', async () => {
    const { rows } = await priceGrid(SNAPSHOT_DATA_DIR);
    const row = (model, option) => rows.find((r) => r.model === model && r.option === option);
    assert.equal(rows.filter((r) => r.kind === 'video').length, 14);
    assert.equal(rows.filter((r) => r.kind === 'image').length, 16);
    assert.equal(row('seedance-2.0-mini', '480p').prices.higgsfield, undefined, 'Higgsfield does not offer the mini model');
    assert.equal(row('seedance-2.5', '4k').prices.higgsfield, undefined, 'Higgsfield has no 4k for seedance-2.5');
    const p = row('seedance-2.5', '720p').prices;
    assert.equal(Object.entries(p).sort((a, b) => a[1] - b[1])[0][0], 'replicate');
  });

  test('the demo quote is the real CLI output: Replicate is chosen for seedance-2.5 at 720p', async () => {
    const lines = await demoQuote(SNAPSHOT_DATA_DIR);
    assert.match(lines[0], /^seedance-2\.5 · text-to-video · 720p · 5s/);
    assert.match(lines.find((l) => l.includes('←')), /^\s*replicate\s+\$1\.156/);
    assert.equal(lines.length, 6, 'a header and the five providers');
  });

  test('the images are well-formed: one root, escaped text, a title and a description', async () => {
    for (const [name, svg] of Object.entries(await renderAll(SNAPSHOT_DATA_DIR))) {
      assert.match(svg, /^<svg [^>]*role="img"/, name);
      assert.match(svg, /<title id="[^"]+">[^<]+<\/title>/, name);
      assert.match(svg, /<desc id="[^"]+">[^<]+<\/desc>/, name);
      assert.doesNotMatch(svg, /&(?!amp;|lt;|gt;|quot;)/, `${name}: unescaped &`);
      assert.equal(svg.match(/<svg /g).length, 1, name);
      assert.ok(svg.trimEnd().endsWith('</svg>'), name);
    }
  });
});
