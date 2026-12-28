// Price updates between releases. The price table on GitHub is checked against every provider each
// day; the commands that price download it at most once a day and take each price that is newer
// than the installed one. One plain GET, with no key and nothing about the user. Any failure
// leaves the installed table in use, silently.
import fs from 'node:fs';
import path from 'node:path';
import { http } from '../http.js';
import { usableSale } from './sale.js';

export const PRICES_URL = 'https://raw.githubusercontent.com/jzr-supove/cheapgen/main/data/prices.json';
export const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;
export const RETRY_AFTER_MS = 60 * 60 * 1000;
export const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 3_000;
const OFF = new Set(['0', 'false', 'off']);

const isPlainObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** JSON with object keys sorted, so two `when`s with the same options compare equal. */
function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (isPlainObject(x)) return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
  return JSON.stringify(x);
}

/** A price entry's identity: provider, model, mode and `when` (key order ignored). */
export const identity = (e) => [e.provider, e.model, e.mode, canonical(e.when ?? {})].join('|');

/** On unless CHEAPGEN_PRICE_UPDATES is 0/false/off, or, without the variable, config priceUpdates is false. */
export function priceUpdatesEnabled(env, config) {
  const v = env?.CHEAPGEN_PRICE_UPDATES;
  if (typeof v === 'string' && v.trim()) return !OFF.has(v.trim().toLowerCase());
  return config?.priceUpdates !== false;
}

const usableTable = (t) => isPlainObject(t) && t.schemaVersion === 1 && Array.isArray(t.entries);

/** A real calendar date in YYYY-MM-DD form. */
function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** Fields that divide a price: zero would make the cost NaN or infinite. */
const DIVISORS = new Set(['mpDefinition', 'fps']);
/** Text fields inside a price that may differ; all other text (such as a Kie row name) must stay. */
const FREE_TEXT = new Set(['sourceUrl', 'verifiedOn']);

/**
 * Same keys at every level. Numbers finite and >= 0 (> 0 for divisors); other values (text,
 * true/false, null) unchanged, except a nested source link and date.
 */
function sameShape(bundled, remote, key = null) {
  if (typeof bundled === 'number') {
    return typeof remote === 'number' && Number.isFinite(remote) && (DIVISORS.has(key) ? remote > 0 : remote >= 0);
  }
  if (Array.isArray(bundled)) {
    return Array.isArray(remote) && remote.length === bundled.length && bundled.every((b, i) => sameShape(b, remote[i]));
  }
  if (isPlainObject(bundled)) {
    if (!isPlainObject(remote)) return false;
    const keys = Object.keys(bundled);
    return keys.length === Object.keys(remote).length
      && keys.every((k) => Object.hasOwn(remote, k) && sameShape(bundled[k], remote[k], k));
  }
  if (typeof bundled === 'string' && FREE_TEXT.has(key)) return typeof remote === 'string';
  return remote === bundled;
}

function acceptable(bundled, remote, today) {
  return isDate(remote.verifiedOn) && remote.verifiedOn > bundled.verifiedOn && remote.verifiedOn <= today
    && isPlainObject(remote.pricing) && remote.pricing.type === bundled.pricing.type
    && sameShape(bundled.pricing, remote.pricing)
    && (remote.sale === undefined || usableSale(remote) !== null);
}

/**
 * The bundled table with each price that the remote table has newer, for a row the bundled table
 * already has. Only `pricing`, its `sale` and `verifiedOn` change. Neither input is changed.
 * @param {{ schemaVersion: number, entries: object[] }} bundled
 * @param {unknown} remote
 * @param {Date} now
 */
export function mergePriceUpdates(bundled, remote, now) {
  const entries = bundled.entries.map((e) => structuredClone(e));
  const out = { ...bundled, entries };
  if (!usableTable(remote)) return out;
  const byId = new Map();
  for (const r of remote.entries) {
    if (!isPlainObject(r) || typeof r.provider !== 'string' || typeof r.model !== 'string' || typeof r.mode !== 'string') continue;
    const id = identity(r);
    if (!byId.has(id)) byId.set(id, r);
  }
  const today = now.toISOString().slice(0, 10);
  entries.forEach((e, i) => {
    const r = byId.get(identity(e));
    if (!r || !acceptable(e, r, today)) return;
    // The sale belongs to the price: it comes with the new one, or goes with the old one.
    const { sale, ...rest } = e;
    entries[i] = { ...rest, pricing: structuredClone(r.pricing), verifiedOn: r.verifiedOn, ...(r.sale ? { sale: structuredClone(r.sale) } : {}) };
  });
  return out;
}

const cacheFile = (homedir) => path.join(homedir, '.cheapgen', 'cache', 'prices.json');

function readCache(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(c) ? c : null;
  } catch {
    return null;
  }
}

function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch { /* a cache that can't be written is just a slower cache */ }
}

/** The last failed download per home folder, in case the cache can't record it. */
const failures = new Map();

const ageOf = (at, now) => now.getTime() - Date.parse(at);
const within = (at, ms, now) => typeof at === 'string' && ageOf(at, now) >= 0 && ageOf(at, now) < ms;

/**
 * The latest remote price table: from the cache when it is younger than a day, else downloaded.
 * After a failed download, the cached table of any age, and no new attempt for an hour.
 * @param {{ fetch, sleep, now, homedir }} io
 * @returns {Promise<{ prices: object, fetchedAt: string } | null>} null when there is no usable table
 */
export async function loadPriceUpdates(io) {
  const now = io.now();
  const file = cacheFile(io.homedir);
  const cache = readCache(file);
  const cached = usableTable(cache?.prices) ? cache.prices : null;
  const fromCache = cached ? { prices: cached, fetchedAt: cache.fetchedAt } : null;
  if (cached && within(cache.fetchedAt, UPDATE_TTL_MS, now)) return fromCache;
  if (within(cache?.failedAt, RETRY_AFTER_MS, now) || within(failures.get(file), RETRY_AFTER_MS, now)) return fromCache;

  let table = null;
  try {
    const res = await http({ fetch: io.fetch, sleep: io.sleep }, { url: PRICES_URL, timeoutMs: TIMEOUT_MS, retries: 0 });
    if (res.status === 200 && Buffer.byteLength(res.text, 'utf8') <= MAX_BYTES && usableTable(res.json)) table = res.json;
  } catch { /* offline, or no answer in time */ }

  if (table) {
    failures.delete(file);
    writeCache(file, { fetchedAt: now.toISOString(), prices: table });
    return { prices: table, fetchedAt: now.toISOString() };
  }
  failures.set(file, now.toISOString());
  writeCache(file, { ...(cached ? { fetchedAt: cache.fetchedAt, prices: cached } : {}), failedAt: now.toISOString() });
  return fromCache;
}

/**
 * Merges the latest remote prices into the app's catalog, when updates are on, and sets
 * `app.priceTableFetchedAt` to when that table was downloaded. Never throws.
 */
export async function applyPriceUpdates(app) {
  if (!priceUpdatesEnabled(app.io.env, app.config)) return;
  try {
    const remote = await loadPriceUpdates(app.io);
    if (!remote) return;
    app.catalog.prices = mergePriceUpdates(app.catalog.prices, remote.prices, app.io.now());
    app.priceTableFetchedAt = remote.fetchedAt;
  } catch { /* the installed table stays in use */ }
}
