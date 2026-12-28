// Pieces for the tests of the new-version notice and `cheapgen update`
// (docs/features/self-update/spec.md): a temp "global npm root" holding a fake cheapgen package, a
// fake npm registry in front of the fake fetch, a fake `npm` for io.exec, and the version cache.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEnvironment, keysFor, walkFiles } from './harness.js';
import { routesFor } from './providers.js';
import { buildIo } from './mcp.js';

export const REGISTRY_URL = 'https://registry.npmjs.org/cheapgen/latest';
export const OLD = '0.7.0';
export const NEW = '0.7.1';
export const noticeFor = (latest, have = OLD) => `cheapgen ${latest} is available (you have ${have}). Run: cheapgen update`;
export const NOTICE = `${noticeFor(NEW)}\n`;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// the registry

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const answers = {
  version: (version) => () => json({ name: 'cheapgen', version }),
  json: (body, status) => () => json(body, status),
  text: (body, status = 200) => () => new Response(body, { status }),
  fails: (error) => () => { throw error; },
  later: (ms, answer) => async (init) => { await pause(ms); return answer(init); },
  /** Settles only when the caller aborts. The guard stops a test from hanging for ever. */
  never: (init) => new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error('the registry request was never aborted')), 8_000);
    const abort = () => { clearTimeout(guard); reject(init.signal.reason); };
    if (init.signal.aborted) abort();
    else init.signal.addEventListener('abort', abort, { once: true });
  }),
  /** The status and headers arrive at once; the body only ends when the caller aborts. */
  neverBody: (init) => new Response(new ReadableStream({
    start(controller) {
      const guard = setTimeout(() => controller.error(new Error('the registry request was never aborted')), 8_000);
      init.signal.addEventListener('abort', () => { clearTimeout(guard); controller.error(init.signal.reason); }, { once: true });
    },
  }), { status: 200 }),
};

/**
 * Answers registry requests itself and passes every other request to the fake fetch after
 * `delayMs`, so that a command with a provider request is still running when the check is done.
 * `reg.answer` is one answer, or a list used in order (the last one repeats).
 */
export function intercept(e, { answer = answers.version(NEW), delayMs = 40 } = {}) {
  const reg = { calls: [], answer };
  const next = e.fake.fetch;
  e.fake.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith('https://registry.npmjs.org/')) {
      await pause(delayMs);
      return next(input, init);
    }
    reg.calls.push({ url, method: String(init.method ?? 'GET').toUpperCase(), signal: init.signal, body: init.body,
      headers: Object.fromEntries(new Headers(init.headers ?? {})) });
    const a = Array.isArray(reg.answer) ? reg.answer[Math.min(reg.calls.length, reg.answer.length) - 1] : reg.answer;
    return a(init);
  };
  return reg;
}

// ---------------------------------------------------------------------------------------------
// the installed package

export const skillFiles = (version, name = 'cheapgen') => ({
  'SKILL.md': `---\nname: ${name}\ndescription: test skill\n---\n\nSkill of ${version}.\n`,
  'references/models.md': `models of ${version}\n`,
});

export function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

export const readTree = (dir) => Object.fromEntries(walkFiles(dir)
  .map((f) => [path.relative(dir, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]));

/** `<prefix>/lib/node_modules/cheapgen` with package.json and skills/cheapgen/. */
export function makePackage(t, version = OLD) {
  const prefix = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-prefix-')));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const root = path.join(prefix, 'lib', 'node_modules');
  const dir = path.join(root, 'cheapgen');
  const pkg = {
    prefix, root, dir,
    /** What npm leaves behind: the package.json and skill files of `v`. */
    release(v) {
      pkg.setVersion(v);
      fs.rmSync(path.join(dir, 'skills'), { recursive: true, force: true });
      writeTree(path.join(dir, 'skills', 'cheapgen'), skillFiles(v));
    },
    setVersion(v) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'cheapgen', version: v }));
    },
    version: () => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version,
  };
  pkg.release(version);
  return pkg;
}

// ---------------------------------------------------------------------------------------------
// environments

/** The check on, Kie connected, a fake package of `version`, and a registry that answers NEW. */
export function make(t, { version = OLD, answer, delayMs, env = {}, routes = routesFor({ kie: {} }), ...opts } = {}) {
  const pkg = makePackage(t, version);
  const e = createEnvironment(t, { env: { CHEAPGEN_UPDATE_CHECK: '1', ...keysFor('kie'), ...env }, routes, packageDir: pkg.dir, ...opts });
  return Object.assign(e, { pkg, reg: intercept(e, { answer, delayMs }) });
}

/** A command that asks a provider for something, so it takes long enough for the check to finish. */
export const slow = (e, ...flags) => e.run(['providers', ...flags]);

/**
 * A fake `npm`. `root` is what `npm root -g` prints; `rootResult` and `installResult` replace the
 * results; `onInstall` is what a successful install does to the disk.
 */
export function fakeNpm(pkg, { root, rootResult, installResult, onInstall } = {}) {
  const npm = { calls: [] };
  npm.installs = () => npm.calls.filter((c) => c.args[0] === 'install');
  npm.exec = async (command, args, options) => {
    npm.calls.push({ command, args: [...args], cwd: options?.cwd });
    if (args[0] === 'root') return rootResult ?? { code: 0, stdout: `${root ?? pkg.root}\n`, stderr: '' };
    const result = installResult ?? { code: 0, stdout: 'changed 1 package\n', stderr: '' };
    if (onInstall) onInstall(pkg);
    else if (result.code === 0) pkg.release(args.find((a) => a.startsWith('cheapgen@')).slice('cheapgen@'.length));
    return result;
  };
  return npm;
}

/** An environment for `cheapgen update`: the check off (the harness default), a fake package and npm. */
export function makeUpdate(t, { version = OLD, latest = NEW, answer, npm: npmOptions, env = {}, ...opts } = {}) {
  const pkg = makePackage(t, version);
  const npm = fakeNpm(pkg, npmOptions);
  const e = createEnvironment(t, { env: { ...env }, packageDir: pkg.dir, exec: npm.exec, ...opts });
  return Object.assign(e, { pkg, npm, reg: intercept(e, { answer: answer ?? answers.version(latest) }) });
}

/** Runs main() without the harness. Writes go to one list, so their order can be checked. */
export async function runDirect(e, argv, extra = {}) {
  const { main } = await import('../../src/cli/main.js');
  const { io } = buildIo(e);
  const log = [];
  io.stdout = { write(s) { log.push(['stdout', s]); return true; } };
  io.stderr = { write(s) { log.push(['stderr', s]); return true; } };
  Object.assign(io, { packageDir: e.pkg.dir }, typeof extra === 'function' ? extra(log) : extra);
  const code = await main(argv, io);
  e.fake.assertClean();
  const text = (stream) => log.filter(([s]) => s === stream).map(([, s]) => s).join('');
  return { code, log, stdout: text('stdout'), stderr: text('stderr') };
}

// ---------------------------------------------------------------------------------------------
// the version cache

export const statePath = (e) => path.join(e.home, '.cheapgen', 'cache', 'version.json');
/** The time `offset` ms from the fake clock, as the cache stores it. */
export const iso = (e, offset = 0) => new Date(e.clock.ms + offset).toISOString();

export function writeState(e, state) {
  fs.mkdirSync(path.dirname(statePath(e)), { recursive: true });
  fs.writeFileSync(statePath(e), typeof state === 'string' ? state : JSON.stringify(state));
}

export const readState = (e) => (fs.existsSync(statePath(e)) ? JSON.parse(fs.readFileSync(statePath(e), 'utf8')) : {});
export const advance = (e, ms) => e.setNow(e.clock.ms + ms);
