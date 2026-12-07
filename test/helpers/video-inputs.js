// Shared pieces for the tests of last frames, reference images and reference audio on video
// models: the model and provider tables, the field names each provider documents, the standard
// input files, and a recorder for what each provider's upload call is given.
import { loadCatalog } from '../../src/catalog.js';
import { SNAPSHOT_DATA_DIR } from './snapshot.js';
import { dry, inputOf } from './image-edit.js';
import { writeImage, pngBytes, jpegBytes, webpLossyBytes } from './images.js';
import { writeAudio, wavBytes, mp3Bytes } from './audio.js';
import assert from 'node:assert/strict';

export const catalog = loadCatalog(SNAPSHOT_DATA_DIR);

export const VIDEO_MODELS = ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.0', 'seedance-2.5-flash', 'seedance-2.5'];
export const PROVIDER_IDS = ['kie', 'replicate', 'wavespeed', 'fal', 'higgsfield'];
export const is25 = (model) => model.startsWith('seedance-2.5');

/** Which providers carry which model, as the catalog says. */
export const carriers = (model) => PROVIDER_IDS.filter((p) => catalog.models[model].providers[p]);
export const idOf = (model, provider) => catalog.models[model].providers[provider].id;

/** Every (model, provider) pair that exists. */
export const PAIRS = VIDEO_MODELS.flatMap((model) => carriers(model).map((provider) => ({ model, provider })));

/** [first-frame field, last-frame field] of each provider's image-to-video request. */
export const FRAME_FIELDS = {
  kie: ['first_frame_url', 'last_frame_url'],
  replicate: ['image', 'last_frame_image'],
  wavespeed: ['image', 'last_image'],
  fal: ['image_url', 'end_image_url'],
  higgsfield: ['image_url', 'end_image_url'],
};

/** The fields that carry reference images and reference audio. */
export const REF_FIELDS = {
  kie: { images: 'reference_image_urls', audio: 'reference_audio_urls' },
  replicate: { images: 'reference_images', audio: 'reference_audios' },
  wavespeed: { images: 'reference_images', audio: 'reference_audios' },
  fal: { images: 'image_urls', audio: 'audio_urls' },
  higgsfield: { images: 'image_urls', audio: 'audio_urls' },
};

/** Where a reference-to-video request is posted. */
export function referenceUrl(model, provider, textToVideoUrl) {
  const id = idOf(model, provider);
  switch (provider) {
    case 'wavespeed': return `https://api.wavespeed.ai/api/v3/${id}/reference-to-video`;
    case 'fal': return `https://queue.fal.run/${id}/reference-to-video`;
    case 'higgsfield': return `https://api.higgsfield.ai/${id}/reference-to-video`;
    default: return textToVideoUrl; // Kie and Replicate keep the text-to-video address
  }
}

/** How each provider writes the name of an input in the prompt, e.g. nameForm('wavespeed', 'image', 2) is "@Image 2". */
export function nameForm(provider, kind, n) {
  const word = kind === 'image' ? 'Image' : 'Audio';
  if (provider === 'replicate') return `[${word}${n}]`;
  if (provider === 'wavespeed') return `@${word} ${n}`;
  return `@${word}${n}`;
}

export const promptOf = (r) => inputOf(r).prompt;

// ---- addresses and flags ----------------------------------------------------------------------

export const IMG = (name) => `https://img.cheapgen-test.example/in/${name}.png`;
export const AUD = (name) => `https://audio.cheapgen-test.example/in/${name}.wav`;
export const UP = (n, ext = 'png') => `https://files.cheapgen-test.example/up/${n}.${ext}`;

export const refImageFlags = (...inputs) => inputs.flatMap((x) => ['--ref-image', x]);
export const refAudioFlags = (...inputs) => inputs.flatMap((x) => ['--ref-audio', x]);

// ---- input files --------------------------------------------------------------------------------

/**
 * Writes the standard input files into `dir`. The names say nothing about the content where that
 * is the point of the test: clip.mp3 is a WAV file and voice-note.wav is an MP3 file.
 * All images are 1280x720, all audio 3 seconds.
 */
export function writeInputs(dir) {
  writeImage(dir, 'frame.png', pngBytes(1280, 720));
  writeImage(dir, 'last.jpg', jpegBytes(1280, 720));
  writeImage(dir, 'ref1.png', pngBytes(1280, 720));
  writeImage(dir, 'ref2.jpg', jpegBytes(1280, 720));
  writeImage(dir, 'ref3.webp', webpLossyBytes(1280, 720));
  writeAudio(dir, 'plain.wav', wavBytes(3));
  writeAudio(dir, 'plain.mp3', mp3Bytes(3));
  writeAudio(dir, 'clip.mp3', wavBytes(3)); // WAV bytes under an .mp3 name
  writeAudio(dir, 'voice-note.wav', mp3Bytes(3)); // MP3 bytes under a .wav name
}

// ---- running ------------------------------------------------------------------------------------

/** run --dry-run pinned to a provider, which must succeed. Returns the result with the request pulled out. */
export async function dryOk(e, model, provider, ...flags) {
  const r = await dry(e, model, provider, ...flags);
  assert.equal(r.code, 0, `${model} on ${provider} ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
  return { r, url: r.json.request.url, method: r.json.request.method, body: r.json.request.body, input: inputOf(r) };
}

/** Like dryOk, with the prompt given. */
export async function dryPrompt(e, model, provider, prompt, ...flags) {
  const r = await e.run(['run', model, '--prompt', prompt, '--json', '--dry-run', '--provider', provider, ...flags]);
  assert.equal(r.code, 0, `${model} on ${provider}: ${r.stdout}${r.stderr}`);
  return { r, url: r.json.request.url, input: inputOf(r) };
}

/** A copy of a request body with one field removed from where the provider keeps its inputs. */
export function withoutField(body, field) {
  const copy = structuredClone(body);
  const holder = copy.input && typeof copy.input === 'object' && !Array.isArray(copy.input) ? copy.input : copy;
  delete holder[field];
  return copy;
}

// ---- what the upload calls were given ------------------------------------------------------------

const UPLOAD_URLS = {
  kie: 'https://kieai.redpandaai.co/api/file-stream-upload',
  replicate: 'https://api.replicate.com/v1/files',
  wavespeed: 'https://api.wavespeed.ai/api/v3/media/upload/binary',
  fal: 'https://rest.fal.ai/storage/upload/initiate',
  higgsfield: 'https://api.higgsfield.ai/files/generate-upload-url',
};

/**
 * Records, in order, what every upload call was given: { provider, name, type }. `type` is the
 * content type the provider's own upload states (the Blob type of the multipart file for Kie
 * and WaveSpeed, the "type" form field for Replicate, the JSON content_type for fal and
 * Higgsfield). `name` is the file name where the call carries one (not for Higgsfield; Kie gets a generated
 * name, not the local one).
 * Wraps the environment's fake fetch, so call it before the first run.
 */
export function captureUploads(e) {
  const seen = [];
  const original = e.fake.fetch;
  e.fake.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = String(init.method ?? 'GET').toUpperCase();
    const provider = method === 'POST' ? PROVIDER_IDS.find((p) => url.split('?')[0] === UPLOAD_URLS[p]) : undefined;
    if (provider) {
      const body = init.body;
      if (provider === 'kie' || provider === 'wavespeed') {
        const file = body.get('file');
        seen.push({ provider, name: file.name, type: file.type });
      } else if (provider === 'replicate') {
        seen.push({ provider, name: String(body.get('filename')), type: String(body.get('type')), blobType: body.get('content').type });
      } else {
        const json = JSON.parse(body);
        seen.push({ provider, name: json.file_name ?? null, type: json.content_type });
      }
    }
    return original(input, init);
  };
  return seen;
}
