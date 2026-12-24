// OpenRouter and Krea in the commands that list providers and keys (`providers`, `models`,
// `config set-key`, `quote`), in the MCP tools, and in the docs and manifests that name the
// providers. Everything runs through the existing adapter interface: no special cases outside the
// adapters. Specified in docs/features/openrouter-krea/spec.md (acceptance criteria 6 and 11).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEnvironment, keysFor, KEYS, approx } from './helpers/harness.js';
import { routesFor } from './helpers/providers.js';
import { writeClip } from './helpers/video-providers.js';
import { startMcp } from './helpers/mcp.js';
import { REAL_DATA_DIR, MODELS } from './helpers/new-providers.js';
import { localKindProblem } from '../src/providers/index.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NEW = [['openrouter', 'OpenRouter', 'OPENROUTER_API_KEY'], ['krea', 'Krea', 'KREA_API_KEY']];
const allText = (r) => r.stdout + r.stderr;
const mask = (key) => `****${key.slice(-4)}`;
const env = (t, providers = [], opts = {}) => createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor(...providers),
  routes: providers.length ? routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) : [], ...opts });

describe('providers', () => {
  test('--json lists both after Higgsfield with their names and key variables, not connected without a key', async (t) => {
    const e = env(t, ['kie']);
    const r = await e.run(['providers', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.deepEqual(r.json.providers.map((p) => p.id), ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield', 'openrouter', 'krea']);
    for (const [id, name, envVar] of NEW) {
      const p = r.json.providers.find((x) => x.id === id);
      assert.deepEqual([p.name, p.envVar, p.connected, p.keySource, p.enabled, p.balance], [name, envVar, false, null, true, null], id);
    }
  });

  test('the text output names the variable to set for each', async (t) => {
    const r = await env(t, ['kie']).run(['providers']);
    assert.match(r.stdout, /openrouter\s+not connected \(set OPENROUTER_API_KEY\)/);
    assert.match(r.stdout, /krea\s+not connected \(set KREA_API_KEY\)/);
  });

  test('with both keys: connected from the environment; OpenRouter reports its balance, Krea has none', async (t) => {
    const e = env(t, ['openrouter', 'krea']);
    const r = await e.run(['providers', '--json']);
    assert.equal(r.code, 0, allText(r));
    const or = r.json.providers.find((p) => p.id === 'openrouter');
    const krea = r.json.providers.find((p) => p.id === 'krea');
    assert.deepEqual([or.connected, or.keySource, krea.connected, krea.keySource], [true, 'env', true, 'env']);
    approx(or.balance, 22.25);
    assert.equal(krea.balance, null);
    const text = await e.run(['providers']);
    assert.match(text.stdout, /openrouter\s+connected \(key from OPENROUTER_API_KEY\)[^\n]*balance \$22\.25/);
    assert.match(text.stdout, /krea\s+connected \(key from KREA_API_KEY\)[^\n]*balance unknown/);
  });

  test('no provider connected: the error names both variables', async (t) => {
    const r = await env(t).run(['run', 'seedance-2.0-mini', '--prompt', 'a calm lake', '--json']);
    assert.equal(r.code, 3, allText(r));
    assert.equal(r.error.code, 'no_keys');
    assert.ok(r.error.message.includes('OPENROUTER_API_KEY (OpenRouter)'), r.error.message);
    assert.ok(r.error.message.includes('KREA_API_KEY (Krea)'), r.error.message);
  });
});

describe('models', () => {
  test('every video model lists both providers (magi-2 only Krea), with whether each is connected; no image model does', async (t) => {
    const r = await env(t, ['openrouter']).run(['models', '--json']);
    assert.equal(r.code, 0, allText(r));
    for (const m of r.json.models) {
      const ids = m.providers.map((p) => p.id);
      const seedance = [...MODELS, 'seedance-2.6', 'seedance-2.6-flash'].includes(m.id);
      assert.equal(ids.includes('openrouter'), seedance, `${m.id} openrouter`);
      assert.equal(ids.includes('krea'), seedance || m.id === 'magi-2', `${m.id} krea`);
      if (seedance) assert.equal(m.providers.find((p) => p.id === 'openrouter').connected, true, m.id);
      if (ids.includes('krea')) assert.equal(m.providers.find((p) => p.id === 'krea').connected, false, m.id);
    }
  });

  test('the text table marks a connected one with a star', async (t) => {
    const r = await env(t, ['krea']).run(['models', '--search', 'seedance-2.5-flash']);
    assert.match(r.stdout, /seedance-2\.5-flash[^\n]*\bkrea\*/);
    assert.match(r.stdout, /seedance-2\.5-flash[^\n]*\bopenrouter(,|\s|$)/);
    assert.doesNotMatch(r.stdout, /openrouter\*/);
  });
});

describe('config set-key, get-key and list', () => {
  for (const [id, name, envVar] of NEW) {
    test(`${id}: set-key asks for the ${name} key, stores it, and get-key shows it masked from the config file`, async (t) => {
      const e = env(t);
      const asked = [];
      const r = await e.run(['config', 'set-key', id, '--json'], { promptSecret: async (...args) => { asked.push(args); return '  typed-secret-key-9876 \n'; } });
      assert.equal(r.code, 0, allText(r));
      assert.equal(asked.length, 1);
      assert.match(asked[0][0], new RegExp(name));
      assert.ok(!allText(r).includes('typed-secret-key-9876'), 'the key is never echoed');
      const got = await e.run(['config', 'get-key', id, '--json']);
      assert.deepEqual(got.json, { provider: id, envVar, set: true, source: 'file', masked: '****9876' });
      assert.equal(JSON.parse(fs.readFileSync(e.userConfigPath, 'utf8')).providers[id].key, 'typed-secret-key-9876');
    });

    test(`${id}: ${envVar} connects it, and a stored key is used when the variable is unset`, async (t) => {
      const fromEnv = env(t, [id]);
      const got = await fromEnv.run(['config', 'get-key', id, '--json']);
      assert.deepEqual(got.json, { provider: id, envVar, set: true, source: 'env', masked: mask(KEYS[envVar]) });
      const stored = createEnvironment(t, { dataDir: REAL_DATA_DIR, routes: routesFor({ [id]: {} }) });
      await stored.run(['config', 'set-key', id], { stdin: 'stored-secret-key-4321\n' });
      const list = await stored.run(['quote', 'seedance-2.0-mini', '--json']);
      assert.equal(list.json.quotes.find((q) => q.provider === id).connected, true);
    });

    test(`${id}: without a key, get-key and a run pinned to it say how to connect it (exit 3)`, async (t) => {
      const e = env(t, ['kie']);
      const got = await e.run(['config', 'get-key', id, '--json']);
      assert.equal(got.code, 3, allText(got));
      assert.equal(got.error.code, 'not_connected');
      assert.ok(got.error.message.includes(envVar), got.error.message);
      const pinned = await e.run(['run', 'seedance-2.0-mini', '--prompt', 'a calm lake', '--provider', id, '--dry-run', '--json']);
      assert.equal(pinned.code, 3, allText(pinned));
      assert.ok(pinned.error.message.includes(`config set-key ${id}`), pinned.error.message);
      assert.equal(e.calls.length, 0);
    });
  }

  test('config list shows all seven in order, and an unknown provider\'s error lists them', async (t) => {
    const e = env(t, ['openrouter']);
    const list = await e.run(['config', 'list', '--json']);
    assert.deepEqual(list.json.keys.map((k) => k.provider), ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield', 'openrouter', 'krea']);
    assert.deepEqual(list.json.keys.find((k) => k.provider === 'openrouter'),
      { provider: 'openrouter', envVar: 'OPENROUTER_API_KEY', set: true, source: 'env', masked: mask(KEYS.OPENROUTER_API_KEY) });
    assert.deepEqual(list.json.keys.find((k) => k.provider === 'krea'), { provider: 'krea', envVar: 'KREA_API_KEY', set: false, source: null, masked: null });
    const bad = await e.run(['config', 'set-key', 'nope'], { stdin: 'x\n' });
    assert.equal(bad.code, 2);
    assert.match(allText(bad), /openrouter, krea/);
  });

  test('a provider can be disabled and pinned in the config like any other', async (t) => {
    const e = env(t, ['openrouter', 'krea'], { userConfig: { providers: { krea: { enabled: false } } } });
    const r = await e.run(['quote', 'seedance-2.0-mini', '--json']);
    assert.equal(r.json.quotes.find((q) => q.provider === 'krea').enabled, false);
    assert.notEqual(r.json.chosen, 'krea');
  });
});

describe('quote', () => {
  test('lists both for a video model, connected or not, and --provider and --exclude take their ids', async (t) => {
    const e = env(t, ['openrouter']);
    const r = await e.run(['quote', 'seedance-2.0-mini', '--json']);
    assert.equal(r.code, 0, allText(r));
    for (const [id] of NEW) assert.ok(r.json.quotes.some((q) => q.provider === id), id);
    assert.equal(r.json.quotes.find((q) => q.provider === 'openrouter').connected, true);
    assert.equal(r.json.quotes.find((q) => q.provider === 'krea').connected, false);
    const pinned = await e.run(['quote', 'seedance-2.0-mini', '--provider', 'openrouter', '--json']);
    assert.equal(pinned.json.chosen, 'openrouter');
    const excluded = await createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor('openrouter', 'krea'),
      routes: routesFor({ openrouter: {}, krea: {} }) }).run(['quote', 'seedance-2.0-mini', '--exclude', 'openrouter,krea', '--json']);
    assert.equal(excluded.code, 0, allText(excluded));
    assert.equal(excluded.json.chosen, null, 'with both excluded nobody is chosen');
    assert.match(excluded.json.note, /no connected, enabled provider/);
    const unknown = await e.run(['quote', 'seedance-2.0-mini', '--provider', 'nope', '--json']);
    assert.equal(unknown.code, 2);
    assert.match(allText(unknown), /openrouter, krea/);
  });

  test('a provider that can\'t take the request is listed with its reason, and quote still succeeds', async (t) => {
    const e = env(t);
    const noAudio = await e.run(['quote', 'seedance-2.0', '--no-audio', '--json']);
    assert.equal(noAudio.code, 0, allText(noAudio));
    assert.ok(!noAudio.json.quotes.some((q) => q.provider === 'krea'));
    assert.equal(noAudio.json.unavailable.find((u) => u.provider === 'krea').reason, 'always adds audio to seedance-2.0 (it can\'t make a silent video)');
    assert.ok(noAudio.json.quotes.some((q) => q.provider === 'openrouter'));

    const fourK = await e.run(['quote', 'seedance-2.5', '--res', '4k', '--json']);
    assert.ok(fourK.json.quotes.some((q) => q.provider === 'krea'));
    assert.ok(fourK.json.unavailable.some((u) => u.provider === 'openrouter' && /4k/.test(u.reason)));

    const edit = await e.run(['quote', 'seedance-2.5', '--edit-video', 'https://media.cheapgen-test.example/in/a.mp4', '--input-seconds', '8', '--json']);
    assert.equal(edit.code, 0, allText(edit));
    for (const [id] of NEW) {
      assert.ok(!edit.json.quotes.some((q) => q.provider === id), `${id} has no video edit`);
      assert.ok(edit.json.unavailable.some((u) => u.provider === id && /video-edit/.test(u.reason)), id);
    }
  });

  test('a local video leaves OpenRouter out with the reason while Krea stays, and a run falls back to the providers that can take it', async (t) => {
    const e = env(t);
    const dir = e.cwd;
    writeClip(dir, 'clip.mp4', 5);
    const r = await e.run(['quote', 'seedance-2.0', '--ref-video', 'clip.mp4', '--json']);
    assert.equal(r.code, 0, allText(r));
    assert.ok(r.json.quotes.some((q) => q.provider === 'krea'));
    assert.ok(!r.json.quotes.some((q) => q.provider === 'openrouter'));
    assert.equal(r.json.unavailable.find((u) => u.provider === 'openrouter').reason,
      'can\'t take a local video file: it has no upload (give the file as an https URL)');
    const pinned = createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor('openrouter'), routes: routesFor({ openrouter: {} }) });
    writeClip(pinned.cwd, 'clip.mp4', 5);
    const refused = await pinned.run(['run', 'seedance-2.0', '--prompt', 'a calm lake', '--ref-video', 'clip.mp4', '--provider', 'openrouter', '--json', '--yes']);
    assert.equal(refused.code, 3, allText(refused));
    assert.equal(refused.error.code, 'unsupported');
    assert.equal(pinned.calls.length, 0, 'nothing is sent');
  });
});

describe('image-to-video on Krea, which has no "follow the image" ratio', () => {
  const IMG = 'https://x.test/portrait.png';
  const KREA_REASON = 'can\'t follow the first image\'s shape (give --aspect to use it)';

  test('without --aspect Krea is left out with the reason, and OpenRouter, which follows the image, stays', async (t) => {
    const e = env(t);
    for (const flags of [['--image', IMG], ['--image', IMG, '--last-image', 'https://x.test/end.png']]) {
      const r = await e.run(['quote', 'seedance-2.5', ...flags, '--json']);
      assert.equal(r.code, 0, allText(r));
      assert.ok(!r.json.quotes.some((q) => q.provider === 'krea'), flags.join(' '));
      assert.ok(r.json.quotes.some((q) => q.provider === 'openrouter'), flags.join(' '));
      assert.equal(r.json.unavailable.find((u) => u.provider === 'krea')?.reason, KREA_REASON, flags.join(' '));
    }
  });

  test('with --aspect, even the default 16:9, Krea is quoted; text-to-video and references are unaffected', async (t) => {
    const e = env(t);
    for (const flags of [['--image', IMG, '--aspect', '9:16'], ['--image', IMG, '--aspect', '16:9'], [],
      ['--ref-image', IMG]]) {
      const r = await e.run(['quote', 'seedance-2.5', ...flags, '--json']);
      assert.equal(r.code, 0, allText(r));
      assert.ok(r.json.quotes.some((q) => q.provider === 'krea'), flags.join(' ') || 'text-to-video');
    }
  });

  test('a run pinned to Krea without --aspect is refused before anything is sent', async (t) => {
    const e = env(t, ['krea']);
    const r = await e.run(['run', 'seedance-2.5', '--prompt', 'a calm lake', '--image', IMG, '--provider', 'krea', '--json', '--yes']);
    assert.equal(r.code, 3, allText(r));
    assert.equal(r.error.code, 'unsupported');
    assert.match(r.error.message, /krea can't follow the first image's shape \(give --aspect to use it\)/);
    assert.equal(e.calls.length, 0);
  });
});

describe('localInputs: the kinds of local file an adapter can send', () => {
  const only = (...kinds) => ({ localInputs: kinds });
  const why = (kind) => `can't take a local ${kind} file: it has no upload (give the file as an https URL)`;

  test('each kind of local file is found, wherever it is in the request', () => {
    for (const r of [{ imageIsLocal: true }, { lastImage: { isLocal: true } }, { refImages: [{ isLocal: false }, { isLocal: true }] },
      { images: [{ isLocal: true }] }]) {
      assert.equal(localKindProblem(r, only('video', 'audio')), why('image'), JSON.stringify(r));
      assert.equal(localKindProblem(r, only('image')), null, JSON.stringify(r));
    }
    for (const r of [{ sourceVideo: { isLocal: true } }, { refVideos: [{ isLocal: true }] }]) {
      assert.equal(localKindProblem(r, only('image', 'audio')), why('video'), JSON.stringify(r));
    }
    assert.equal(localKindProblem({ refAudio: [{ isLocal: true }] }, only('image', 'video')), why('audio'));
  });

  test('URLs always pass, and an adapter without localInputs takes every kind', () => {
    const urls = { imageIsLocal: false, lastImage: { isLocal: false }, refImages: [{ isLocal: false }],
      refVideos: [{ isLocal: false }], refAudio: [{ isLocal: false }], sourceVideo: { isLocal: false } };
    assert.equal(localKindProblem(urls, only()), null);
    const local = { imageIsLocal: true, refVideos: [{ isLocal: true }], refAudio: [{ isLocal: true }] };
    assert.equal(localKindProblem(local, {}), null);
    assert.equal(localKindProblem(local, undefined), null);
  });
});

describe('MCP tools', () => {
  const START = (t, providers = []) => startMcp(t, { dataDir: REAL_DATA_DIR, env: keysFor(...providers),
    routes: providers.length ? routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) : [] });

  test('the providers tool names both, and the provider argument of quote lists their ids', async (t) => {
    const h = await START(t);
    await h.useLegacy();
    const tools = (await h.request('tools/list')).result.tools;
    const providers = tools.find((x) => x.name === 'providers');
    assert.match(providers.description, /OpenRouter/);
    assert.match(providers.description, /Krea/);
    const text = tools.find((x) => x.name === 'quote').inputSchema.properties.provider.description;
    assert.match(text, /openrouter/);
    assert.match(text, /krea/);
  });

  test('providers returns both with their key state, as the CLI does', async (t) => {
    const h = await START(t, ['openrouter']);
    await h.useLegacy();
    const r = await h.call('providers', {});
    assert.deepEqual(r.structuredContent, (await h.e.run(['providers', '--json'])).json);
    const by = Object.fromEntries(r.structuredContent.providers.map((p) => [p.id, p]));
    assert.deepEqual([by.openrouter.name, by.openrouter.connected, by.krea.name, by.krea.connected], ['OpenRouter', true, 'Krea', false]);
    approx(by.openrouter.balance, 22.25);
  });

  test('quote prices both, and a pinned provider is the chosen one', async (t) => {
    const h = await START(t, ['openrouter', 'krea']);
    await h.useLegacy();
    const q = await h.quote({ model: 'seedance-2.5-flash', prompt: 'a calm lake at dawn', resolution: '720p', duration: 5 });
    for (const [id] of NEW) assert.ok(q.quotes.some((x) => x.provider === id && typeof x.usd === 'number'), id);
    const pinned = await h.quote({ model: 'seedance-2.5-flash', prompt: 'a calm lake at dawn', resolution: '720p', duration: 5, provider: 'openrouter' });
    assert.equal(pinned.chosen, 'openrouter');
  });

  test('cancel_job says which of the two can cancel, and on an OpenRouter job says OpenRouter has no way to', async (t) => {
    const h = await START(t, ['openrouter']);
    await h.useLegacy();
    const tool = (await h.request('tools/list')).result.tools.find((x) => x.name === 'cancel_job');
    assert.match(tool.description, /OpenRouter/);
    assert.match(tool.description, /Krea/);
    const r = await h.call('cancel_job', { job: 'openrouter:or-job-0001' });
    assert.match(JSON.stringify(r), /OpenRouter has no way to cancel a job/);
    assert.equal(h.e.calls.length, 0);
  });
});

describe('docs and manifests name both providers', () => {
  const both = (text, label) => {
    assert.match(text, /OpenRouter/, `${label} names OpenRouter`);
    assert.match(text, /Krea/, `${label} names Krea`);
  };

  test('docs/providers.md lists them in its table with their ids and key variables', () => {
    const text = read('docs/providers.md');
    both(text, 'docs/providers.md');
    assert.match(text, /\|[^|\n]*OpenRouter[^|\n]*\|\s*`openrouter`\s*\|\s*`OPENROUTER_API_KEY`\s*\|/);
    assert.match(text, /\|[^|\n]*Krea[^|\n]*\|\s*`krea`\s*\|\s*`KREA_API_KEY`\s*\|/);
  });

  test('docs/providers.md says neither has been run with a real key', () => {
    const paragraphs = read('docs/providers.md').split(/\n\s*\n/);
    const note = paragraphs.find((p) => /OpenRouter/.test(p) && /Krea/.test(p) && /real key/i.test(p));
    assert.ok(note, 'a paragraph names both providers and says "real key"');
    assert.match(note, /never|not (yet )?(been )?(run|tried|tested)|haven't|hasn't|no real/i);
  });

  test('README.md names them', () => {
    both(read('README.md'), 'README.md');
  });

  test('the cheapgen skill names them, and the variables that connect them', () => {
    const text = read('skills/cheapgen/SKILL.md');
    both(text, 'SKILL.md');
    assert.ok(text.includes('OPENROUTER_API_KEY'));
    assert.ok(text.includes('KREA_API_KEY'));
  });

  test('package.json names them in its description and keywords', () => {
    const pkg = JSON.parse(read('package.json'));
    both(pkg.description, 'the description');
    assert.ok(pkg.keywords.includes('openrouter'));
    assert.ok(pkg.keywords.includes('krea'));
  });

  test('gemini-extension.json names them in its description and has a secret setting for each key', () => {
    const gemini = JSON.parse(read('gemini-extension.json'));
    both(gemini.description, 'the description');
    for (const [id, , envVar] of NEW) {
      const setting = gemini.settings.find((s) => s.envVar === envVar);
      assert.ok(setting, `a setting for ${envVar}`);
      assert.equal(setting.sensitive, true);
      assert.match(setting.description, new RegExp(`config set-key ${id}`));
    }
  });
});
