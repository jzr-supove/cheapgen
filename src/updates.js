// New versions of cheapgen on npm. The commands that use the network anyway ask npm for the
// latest version at most once a day, beside their own work and never waiting for the answer, and
// name a newer one in one line on stderr. Installing it is left to the user: `cheapgen update`.
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { Resolver } from 'node:dns';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { http } from './http.js';

export const VERSION_URL = 'https://registry.npmjs.org/cheapgen/latest';
export const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url)).replace(/[\\/]$/, '');
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 3_000;
const OFF = new Set(['0', 'false', 'off']);
const NOT_CI = new Set(['', '0', 'false']);

const PLAIN = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
export const isVersion = (v) => typeof v === 'string' && PLAIN.test(v);

/** Whether version `a` is newer than `b`. False when either isn't plain X.Y.Z. */
export function isNewer(a, b) {
  if (!isVersion(a) || !isVersion(b)) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] > y[i];
}

/** The version in the package folder's package.json, or null. */
export function installedVersion(packageDir) {
  try { return JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).version ?? null; } catch { return null; }
}

/** CHEAPGEN_UPDATE_CHECK decides when set; without it, no check on a CI machine or with config updateCheck false. */
export function updateCheckEnabled(env, config) {
  const v = env?.CHEAPGEN_UPDATE_CHECK?.trim().toLowerCase();
  if (v) return !OFF.has(v);
  if (!NOT_CI.has((env?.CI ?? '').trim().toLowerCase())) return false;
  return config?.updateCheck !== false;
}

/**
 * A `fetch` for the GET to npm that leaves nothing behind when it is aborted. The built-in fetch
 * keeps a connection attempt open for up to 10 seconds after an abort, and the system's name
 * lookup can't be stopped at all; either would keep the finished command from exiting.
 */
export function npmFetch(url, { headers, signal } = {}) {
  return new Promise((resolve, reject) => {
    const resolver = new Resolver();
    signal?.addEventListener('abort', () => resolver.cancel(), { once: true });
    const lookup = (host, opts, done) => resolver.resolve4(host, (err, found) => {
      if (err) done(err);
      else if (opts.all) done(null, found.map((address) => ({ address, family: 4 })));
      else done(null, found[0], 4);
    });
    https.get(url, { headers, signal, lookup, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c)).on('error', reject)
        .on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
    }).on('error', reject);
  });
}

/** The latest version on npm. Throws when npm gives no usable answer. */
export async function latestVersion(io, { timeoutMs = TIMEOUT_MS, signal } = {}) {
  const res = await http({ fetch: io.npmFetch, sleep: io.sleep }, { url: VERSION_URL, timeoutMs, retries: 0, signal });
  if (res.status !== 200 || !isVersion(res.json?.version)) throw new Error(`npm gave no usable version (HTTP ${res.status})`);
  return res.json.version;
}

const cacheFile = (homedir) => path.join(homedir, '.cheapgen', 'cache', 'version.json');

function readCache(homedir) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(homedir), 'utf8'));
    return c !== null && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
}

/** Adds `fields` to the cache as it is now: another command may have written it meanwhile. Whether that worked. */
function updateCache(homedir, fields) {
  try {
    const file = cacheFile(homedir);
    const temp = `${file}.${process.pid}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify({ ...readCache(homedir), ...fields }));
    fs.renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/** Records the latest version, so no notice about an older one follows. */
export const rememberLatest = (io, latest) =>
  updateCache(io.homedir, { latest, checkedAt: io.now().toISOString(), failedAt: undefined });

function within(at, ms, now) {
  const age = typeof at === 'string' ? now.getTime() - Date.parse(at) : NaN;
  return age >= 0 && age < ms;
}

/**
 * Starts the check, when one is due. Call the returned function when the command is done: it stops
 * a check that is still running, and prints the notice when a newer version is known.
 */
export function startUpdateCheck(app) {
  const { io } = app;
  if (!updateCheckEnabled(io.env, app.config)) return () => {};
  const cache = readCache(io.homedir);
  const now = io.now();
  const stop = new AbortController();
  let stopped = false;
  if (!within(cache.checkedAt, DAY_MS, now) && !within(cache.failedAt, RETRY_AFTER_MS, now)) {
    latestVersion(io, { signal: stop.signal }).then(
      (latest) => { if (!stopped) rememberLatest(io, latest); },
      () => { if (!stopped) updateCache(io.homedir, { failedAt: io.now().toISOString() }); },
    ).catch(() => {});
  }
  return () => {
    stopped = true;
    stop.abort();
    const { latest, notifiedAt } = readCache(io.homedir);
    const installed = installedVersion(io.packageDir);
    if (!isNewer(latest, installed) || within(notifiedAt, DAY_MS, io.now())) return;
    // Not recorded means it would show after every command.
    if (!updateCache(io.homedir, { notifiedAt: io.now().toISOString() })) return;
    app.out.notice(`cheapgen ${latest} is available (you have ${installed}). Run: cheapgen update`);
  };
}

/**
 * Runs a program and collects its output. On Windows npm is a .cmd file, which only the shell can
 * start; the arguments are cheapgen's own and need no quoting.
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string }>} code null: it couldn't start
 */
export function exec(command, args, { cwd } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const opts = { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };
    const child = process.platform === 'win32' ? spawn([command, ...args].join(' '), { ...opts, shell: true }) : spawn(command, args, opts);
    child.stdout.setEncoding('utf8').on('data', (s) => { stdout += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { stderr += s; });
    child.on('error', (err) => resolve({ code: null, stdout, stderr: stderr || err.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
