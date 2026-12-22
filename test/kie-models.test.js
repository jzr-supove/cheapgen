// scripts/kie-models.js: reports image and video models that are new, or back, on Kie's price list.
// Specified in docs/features/price-refresh/spec.md, part F. The command runs as a child process with
// a fresh cached copy of the price list in its home folder, so nothing touches the network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'scripts', 'kie-models.js');
const load = () => import(pathToFileURL(SCRIPT).href);

const row = (modelDescription, creditUnit = 'per second', usdPrice = '0.1') => ({ modelDescription, creditPrice: '20', creditUnit, usdPrice });
const SEEDANCE = [row('bytedance/seedance-2-6, 720p no video', 'per second', '0.3325'), row('bytedance/seedance-2-6, 4K no video', 'per second', '1.335')];
const BASE = [row('Kling 3.0, 720p'), row('nano-banana-3, 1K', 'per image', '0.03'), row('wan 2.6, 5s', 'per video', '0.4')];
const BASE_NAMES = ['Kling 3.0', 'nano-banana-3', 'wan 2.6'];

describe('compareModels', () => {
  const compare = async (rows, known) => (await load()).compareModels(rows, known);
  const names = (r) => r.added.map((m) => m.name);

  test('nothing new: nothing added, the list stays as it is', async () => {
    const r = await compare(BASE, BASE_NAMES);
    assert.deepEqual(r.added, []);
    assert.deepEqual(r.models, BASE_NAMES);
    assert.equal(r.changed, false);
  });

  test('a new model is reported once, however many prices it has, and joins the sorted list', async () => {
    const r = await compare([...BASE, ...SEEDANCE], BASE_NAMES);
    assert.deepEqual(names(r), ['bytedance/seedance-2-6']);
    assert.equal(r.added[0].rows.length, 2);
    assert.deepEqual(r.models, ['bytedance/seedance-2-6', ...BASE_NAMES]);
    assert.equal(r.changed, true);
    assert.deepEqual((await compare([...BASE, ...SEEDANCE], r.models)).added, [], 'not reported the next day');
  });

  test('a model that leaves is dropped, and reported again when it returns', async () => {
    const full = ['bytedance/seedance-2-6', ...BASE_NAMES];
    const gone = await compare(BASE, full);
    assert.deepEqual(gone.added, []);
    assert.deepEqual(gone.models, BASE_NAMES);
    assert.equal(gone.changed, true);
    assert.deepEqual(names(await compare([...BASE, ...SEEDANCE], gone.models)), ['bytedance/seedance-2-6']);
  });

  test('case and repeated spaces don\'t make a model new, and don\'t rewrite the list', async () => {
    const r = await compare([row('KLING  3.0 , 1080p'), ...BASE.slice(1)], BASE_NAMES);
    assert.deepEqual(r.added, []);
    assert.equal(r.changed, false);
  });

  test('chat, speech and music models are ignored; an image model priced per token is not', async () => {
    const r = await compare([...BASE, row('gpt-6-sol, input', 'per million tokens'), row('Suno, generate music', 'per request'),
      row('Elevenlabs V3', 'per 1000 characters'), row('gpt-image-3, output', 'per million tokens'),
      row('flux-9 pro, 1 MP', 'per megapixel')], BASE_NAMES);
    assert.deepEqual(names(r), ['flux-9 pro', 'gpt-image-3']);
  });

  test('rows without a name are skipped', async () => {
    const r = await compare([...BASE, row(undefined), row(''), row(' , 720p')], BASE_NAMES);
    assert.deepEqual(r.added, []);
  });

  test('a list with fewer than half of the known models is a partial answer; exactly half is not', async () => {
    const known = ['a video', 'b video', 'c video', 'd video'];
    assert.equal(await compare([row('a video, 5s'), row('new video, 5s')], known), null);
    assert.equal(await compare([], known), null);
    assert.deepEqual(names(await compare([row('a video, 5s'), row('b video, 5s'), row('new video, 5s')], known)), ['new video']);
  });
});

/** Runs the command; `rows` null leaves no cached list, and a fetch that always fails. */
function cli(t, { rows, known = { models: BASE_NAMES }, knownText, summary = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-kie-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = { known: path.join(dir, 'known.json'), report: path.join(dir, 'report.md'), summary: path.join(dir, 'summary.md') };
  const before = knownText ?? `${JSON.stringify(known, null, 2)}\n`;
  fs.writeFileSync(files.known, before);
  fs.writeFileSync(files.report, 'Price refresh.\n');
  fs.writeFileSync(files.summary, 'Earlier step.\n');
  const cache = path.join(dir, '.cheapgen', 'cache');
  fs.mkdirSync(cache, { recursive: true });
  if (rows) fs.writeFileSync(path.join(cache, 'kie-price-list.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), rows }));
  const offline = path.join(dir, 'offline.mjs');
  fs.writeFileSync(offline, 'globalThis.fetch = async () => { throw new TypeError("no network in tests"); };\n');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir };
  delete env.GITHUB_STEP_SUMMARY;
  if (summary) env.GITHUB_STEP_SUMMARY = files.summary;
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(offline).href, SCRIPT, files.known, files.report], { encoding: 'utf8', env });
  const read = (f) => fs.readFileSync(f, 'utf8');
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, before, known: read(files.known), report: read(files.report), summary: read(files.summary) };
}

describe('command', () => {
  test('a new model: the list, the report, the summary and the outputs', (t) => {
    const r = cli(t, { rows: [...BASE, ...SEEDANCE], summary: true });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'new=1\nchanged=true\n');
    assert.equal(r.known, `${JSON.stringify({ models: ['bytedance/seedance-2-6', ...BASE_NAMES] }, null, 2)}\n`);
    for (const text of [r.report, r.summary]) {
      assert.match(text, /### New or back on Kie/);
      assert.match(text, /\| bytedance\/seedance-2-6 \| 2 \| \$0\.3325 to \$1\.335 per second \|/);
      assert.ok(!text.includes('Kling 3.0'), 'known models are not listed');
    }
    assert.ok(r.report.startsWith('Price refresh.\n'), 'the price report stays');
    assert.ok(r.summary.startsWith('Earlier step.\n'));
  });

  test('nothing new: every file stays byte for byte', (t) => {
    const r = cli(t, { rows: BASE, summary: true });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'new=0\nchanged=false\n');
    assert.deepEqual([r.known, r.report, r.summary], [r.before, 'Price refresh.\n', 'Earlier step.\n']);
  });

  test('a model that left changes the list without a report section', (t) => {
    const r = cli(t, { rows: BASE.slice(0, 2) });
    assert.equal(r.stdout, 'new=0\nchanged=true\n');
    assert.deepEqual(JSON.parse(r.known).models, BASE_NAMES.slice(0, 2));
    assert.equal(r.report, 'Price refresh.\n');
  });

  test('names and units are safe in a table: a | is escaped, a line break becomes a space', (t) => {
    const r = cli(t, { rows: [...BASE, row('odd|name\nvideo, 5s', 'per|second')] });
    assert.match(r.report, /\| odd\\\|name video \| 1 \| \$0\.1 per\\\|second \|/);
  });

  for (const [what, rows] of [['an unreadable price list', null], ['a partial price list', [BASE[0]]]]) {
    test(`${what}: exit 0, nothing written, a note on stderr`, (t) => {
      const r = cli(t, { rows, summary: true });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, 'new=0\nchanged=false\n');
      assert.match(r.stderr, /Kie's price list/);
      assert.deepEqual([r.known, r.report, r.summary], [r.before, 'Price refresh.\n', 'Earlier step.\n']);
    });
  }

  for (const [what, knownText] of [['not JSON', 'nope'], ['no models list', '{}'], ['a model that is not text', '{"models":[1]}']]) {
    test(`an unusable list of known models (${what}): exit 1, nothing written`, (t) => {
      const r = cli(t, { rows: [...BASE, ...SEEDANCE], knownText });
      assert.equal(r.code, 1);
      assert.equal(r.stdout, '');
      assert.deepEqual([r.known, r.report], [knownText, 'Price refresh.\n']);
    });
  }
});

describe('in the repository', () => {
  test('scripts/kie-models.json is sorted, has no duplicates, and is not in the npm package', () => {
    const { models } = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'kie-models.json'), 'utf8'));
    assert.ok(models.length > 50);
    const lower = models.map((m) => m.toLowerCase());
    assert.deepEqual(lower, [...lower].sort());
    assert.equal(new Set(lower).size, models.length);
    const { files } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(!files.some((f) => f.startsWith('scripts')));
  });

  test('the daily workflow runs the check, commits the list and reports new models', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'price-refresh.yml'), 'utf8');
    assert.match(yml, /node scripts\/kie-models\.js scripts\/kie-models\.json report\.md >> "\$GITHUB_OUTPUT"/);
    assert.match(yml, /steps\.kie\.outputs\.changed == 'true'/);
    assert.match(yml, /git add data\/prices\.json docs\/images scripts\/kie-models\.json/);
    assert.match(yml, /new on Kie/);
  });
});
