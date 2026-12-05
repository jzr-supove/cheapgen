// Shared pieces for the image-editing tests: an environment on the real model and price data,
// command shortcuts, and fake upload endpoints for every provider.
//
// The upload routes are built from each adapter's documented upload call and the recorded or
// synthetic fixtures in test/fixtures. They hand out the addresses given, one per upload, in
// the order the uploads arrive.
import assert from 'node:assert/strict';
import { DEFAULT_DATA_DIR } from '../../src/catalog.js';
import { createEnvironment, keysFor, PROMPT } from './harness.js';
import { routesFor, fixture } from './providers.js';

export const IN = (name) => `https://img.cheapgen-test.example/in/${name}.png`;
export const placeholder = (name) => `(local file ${name}, uploaded at run time)`;

/** An environment on the real data directory, with `providers` connected and their routes in place. */
export function envFor(t, providers = [], extra = {}) {
  const routes = providers.length ? routesFor(Object.fromEntries(providers.map((p) => [p, {}]))) : [];
  return createEnvironment(t, { dataDir: DEFAULT_DATA_DIR, env: keysFor(...providers), routes, ...extra });
}

export const imageFlags = (...inputs) => inputs.flatMap((x) => ['--image', x]);

/** run ... --dry-run --json, pinned to one provider. */
export const dry = (e, model, provider, ...flags) =>
  e.run(['run', model, '--prompt', PROMPT, '--json', '--dry-run', '--provider', provider, ...flags]);

export const quote = (e, model, ...flags) => e.run(['quote', model, '--json', ...flags]);

/** The fields a provider receives, whether or not it wraps them in `input`. */
export const inputOf = (r) => (['kie', 'replicate'].includes(r.json.provider) ? r.json.request.body.input : r.json.request.body);

export const usdBy = (r) => Object.fromEntries(r.json.quotes.map((q) => [q.provider, q.usd]));
export const quoteBy = (r) => Object.fromEntries(r.json.quotes.map((q) => [q.provider, q]));
/** Providers listed as unavailable by a quote that succeeded (a failed quote is never read as "none"). */
export const unavailableIds = (r) => {
  assert.equal(r.code, 0, `the quote failed: ${r.stdout}${r.stderr}`);
  return (r.json.unavailable ?? []).map((u) => u.provider).sort();
};

const UPLOAD_HOSTS = [
  'https://kieai.redpandaai.co/api/file-stream-upload',
  'https://api.replicate.com/v1/files',
  'https://api.wavespeed.ai/api/v3/media/upload/binary',
  'https://rest.fal.ai/storage/upload/initiate',
  'https://api.higgsfield.ai/files/generate-upload-url',
];

/** True for any request that stores a file at a provider (the upload call or the follow-up PUT). */
export const isUploadCall = (c) => UPLOAD_HOSTS.some((u) => c.url.startsWith(u))
  || (c.method === 'PUT' && /v3\.fal\.media|upload\.higgsfield-test\.example/.test(c.url));

/** The calls that start an upload (not the PUT that follows for fal and Higgsfield). */
export const uploadStarts = (calls) => calls.filter((c) => c.method === 'POST' && UPLOAD_HOSTS.some((u) => c.url.startsWith(u)));

/**
 * Routes for uploads to `provider`; the n-th upload answers with urls[n] (the last repeats).
 * `failing` answers every upload with an HTTP error instead.
 */
export function uploadRoutes(provider, urls, { failing = false } = {}) {
  const answers = (make) => ({ responses: urls.map((u, i) => (failing ? { status: 403, json: { error: 'forbidden' } } : make(u, i))) });
  switch (provider) {
    case 'kie': {
      const fx = fixture('kie', 'upload');
      return [{ method: 'POST', url: UPLOAD_HOSTS[0], ...answers((u) => ({ status: 200, json: { ...fx, data: { ...fx.data, downloadUrl: u } } })) }];
    }
    case 'replicate': {
      const fx = fixture('replicate', 'file-upload');
      return [{ method: 'POST', url: UPLOAD_HOSTS[1], ...answers((u) => ({ status: 201, json: { ...fx, urls: { get: u } } })) }];
    }
    case 'wavespeed': {
      const fx = fixture('wavespeed', 'upload');
      return [{ method: 'POST', url: UPLOAD_HOSTS[2], ...answers((u) => ({ status: 200, json: { ...fx, data: { ...fx.data, download_url: u } } })) }];
    }
    case 'fal':
      return [
        { method: 'POST', url: UPLOAD_HOSTS[3], ...answers((u, i) => ({ status: 200,
          json: { upload_url: `https://v3.fal.media/upload/slot-${i}`, file_url: u } })) },
        { method: 'PUT', url: /^https:\/\/v3\.fal\.media\/upload\//, status: 200, body: '' },
      ];
    case 'higgsfield': {
      const fx = fixture('higgsfield', 'upload-url');
      return [{ method: 'POST', url: UPLOAD_HOSTS[4], ...answers((u, i) => ({ status: 200,
        json: { ...fx, public_url: u, upload_url: `https://upload.higgsfield-test.example/presigned/slot-${i}.png?X-Amz-Signature=test` } })) }];
    }
    default: throw new Error(`unknown provider ${provider}`);
  }
}

/**
 * Routes for a real run: the providers' usual routes, minus the one fixed-answer Higgsfield
 * upload route (replaced by the numbered uploads), plus uploads for each `uploads` entry
 * ({ provider: [addresses] }).
 */
export function runRoutes(providers, uploads = {}, { failing = [] } = {}) {
  const base = routesFor(Object.fromEntries(providers.map((p) => [p, {}])))
    .filter((r) => r.url !== 'https://api.higgsfield.ai/files/generate-upload-url');
  const extra = Object.entries(uploads).flatMap(([p, urls]) => uploadRoutes(p, urls, { failing: failing.includes(p) }));
  // Uploads first: some providers' catch-all job routes would otherwise answer them.
  return [...extra, ...base];
}
