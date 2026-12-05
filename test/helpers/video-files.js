// Shared pieces for the tests of last frames, reference images and reference audio on the
// video models: addresses, the two commands that read a request, and a check that a request is
// refused before anything is sent.
import assert from 'node:assert/strict';
import { PROMPT } from './harness.js';

export { envFor, quote, unavailableIds, quoteBy } from './image-edit.js';

export const VIDEO_MODELS = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5'];
export const FAMILY_2_0 = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0'];

export const IMG = (name) => `https://media.cheapgen-test.example/in/${name}.png`;
export const AUD = (name) => `https://media.cheapgen-test.example/in/${name}.mp3`;
export const imgs = (n, flag = '--ref-image') => Array.from({ length: n }, (_, i) => [flag, IMG(`ref${i + 1}`)]).flat();
export const auds = (n) => Array.from({ length: n }, (_, i) => ['--ref-audio', AUD(`ref${i + 1}`)]).flat();

/** The two commands that read a request. Each takes a model and flags and returns argv. */
export const COMMANDS = {
  quote: (model, ...flags) => ['quote', model, '--json', ...flags],
  'run --dry-run': (model, ...flags) => ['run', model, '--prompt', PROMPT, '--json', '--dry-run', ...flags],
};

/**
 * Runs `argv` and checks it is a usage error (exit 2) that sent no request of any kind, with
 * every string in `parts` in the message. Returns the result.
 */
export async function refuse(e, argv, parts = []) {
  const before = e.calls.length;
  const r = await e.run(argv);
  assert.equal(r.code, 2, `expected exit 2: ${r.stdout}${r.stderr}`);
  assert.equal(e.calls.length, before, 'no request of any kind, not even a price lookup');
  const message = r.error?.message ?? `${r.stdout}${r.stderr}`;
  for (const part of parts) assert.ok(message.includes(part), `the message should contain "${part}": ${message}`);
  return r;
}

/** Runs `argv` and checks it succeeded. */
export async function accept(e, argv) {
  const r = await e.run(argv);
  assert.equal(r.code, 0, `expected exit 0: ${r.stdout}${r.stderr}`);
  return r;
}
