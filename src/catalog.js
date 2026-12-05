// Loads the data files: models, prices and frame sizes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, EXIT } from './errors.js';

export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new CliError(EXIT.BUG, 'data', `can't read ${path.basename(file)} (${err.code ?? err.message}). `
      + 'The installation may be incomplete.');
  }
}

/**
 * A provider's entry for a model, as the request needs it: for an image edit the provider's edit
 * block (endpoint, image field, limits) is attached as `edit`. Null when the provider doesn't
 * list the model.
 */
export function entryFor(catalog, providerId, request) {
  const model = catalog.models[request.model];
  const entry = model?.providers?.[providerId];
  if (!entry) return null;
  if (request.mode !== 'image-edit') return entry;
  const edit = model.edit?.providers?.[providerId];
  return edit ? { ...entry, edit } : entry;
}

/**
 * The variant that sells `resolution` for a model which doesn't list it itself: something one
 * provider offers under the model's name that may differ in quality (an upscaled resolution,
 * for example). Null when the model lists the resolution, or no variant has it.
 * @returns {{ id: string, provider: string, resolutions: string[], label: string, note: string } | null}
 */
export function variantFor(model, resolution) {
  if (!resolution || model?.resolutions?.includes(resolution)) return null;
  for (const [id, v] of Object.entries(model?.variants ?? {})) {
    if (v.resolutions?.includes(resolution)) return { id, ...v };
  }
  return null;
}

/**
 * @param {string} [dataDir]
 * @returns {{ models: object, prices: { schemaVersion: number, entries: object[] }, frameSizes: object }}
 */
export function loadCatalog(dataDir = DEFAULT_DATA_DIR) {
  const models = readJson(path.join(dataDir, 'models.json'));
  const prices = readJson(path.join(dataDir, 'prices.json'));
  const frameSizes = readJson(path.join(dataDir, 'frame-sizes.json'));
  if (prices.schemaVersion !== 1) {
    throw new CliError(EXIT.BUG, 'data', `prices.json schemaVersion ${prices.schemaVersion} is not supported`);
  }
  return { models, prices, frameSizes };
}
