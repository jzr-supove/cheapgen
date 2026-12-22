// Shared pieces for the tests of input videos at the providers (reference video, video edit, video
// extend): an environment on the real data directory, the fields and prompt names each provider
// uses for videos, and the files the tests need.
//
// These tests use the REAL data/ files (DEFAULT_DATA_DIR), not the frozen price snapshot: the
// with-video, edit and extend prices exist only in data/prices.json. Everything asserted from
// those files is a rate the daily refresh never rewrites, except Replicate's, which the tests
// read from data/prices.json instead of writing it down.
import { DEFAULT_DATA_DIR, loadCatalog } from '../../src/catalog.js';
import { createEnvironment, keysFor } from './harness.js';
import { routesFor } from './providers.js';
import { mp4Bytes, writeVideo } from './video-files.js';

export const REAL_DATA_DIR = DEFAULT_DATA_DIR;
export const realCatalog = loadCatalog(DEFAULT_DATA_DIR);

/** An environment on the real data directory, with `providers` connected and their usual routes in place. */
export function realEnv(t, providers = [], extra = {}) {
  const routes = providers.length ? routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) : [];
  return createEnvironment(t, { dataDir: REAL_DATA_DIR, env: keysFor(...providers), routes, ...extra });
}

export const VID = (name) => `https://media.cheapgen-test.example/in/${name}.mp4`;
export const refVideoFlags = (...inputs) => inputs.flatMap((x) => ['--ref-video', x]);

/** The field that carries the reference videos, per provider that takes them. */
export const REF_VIDEO_FIELD = { kie: 'reference_video_urls', replicate: 'reference_videos', wavespeed: 'reference_videos', fal: 'video_urls', higgsfield: 'video_urls' };

/** How each provider writes the name of a video in the prompt, e.g. "@Video 2" on WaveSpeed. */
export function videoName(provider, n) {
  if (provider === 'replicate') return `[Video${n}]`;
  if (provider === 'wavespeed') return `@Video ${n}`;
  return `@Video${n}`;
}

/** Writes a valid MP4 of the given length into `dir` and returns its name. */
export const writeClip = (dir, name, seconds = 5, opts = {}) => writeVideo(dir, name, mp4Bytes({ seconds, ...opts }));

/** The providers that take reference videos, edits and extensions of each model. */
export const OFFERS = {
  'reference-to-video': {
    'seedance-2.0-mini': ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'],
    'seedance-2.0-fast': ['fal', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'],
    'seedance-2.0': ['fal', 'higgsfield', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'],
    'seedance-2.5-flash': ['fal', 'kie', 'krea', 'openrouter', 'wavespeed'],
    'seedance-2.5': ['fal', 'higgsfield', 'kie', 'krea', 'openrouter', 'replicate', 'wavespeed'],
  },
  edit: {
    'seedance-2.0-mini': ['wavespeed'],
    'seedance-2.0-fast': ['wavespeed'],
    'seedance-2.0': ['wavespeed'],
    'seedance-2.5-flash': ['fal', 'kie', 'wavespeed'],
    'seedance-2.5': ['fal', 'higgsfield', 'kie', 'wavespeed'],
  },
};
OFFERS.extend = OFFERS.edit;

export const providersOf = (r) => r.json.quotes.map((q) => q.provider).sort();
