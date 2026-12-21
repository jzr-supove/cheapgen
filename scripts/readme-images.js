#!/usr/bin/env node
// Draws the README's price images from data/prices.json, with cheapgen's own quote command:
//
//   docs/images/quote.svg            a real `cheapgen quote` for one request, as a terminal
//   docs/images/cheapest-video.svg   each video model and resolution on each provider
//   docs/images/cheapest-images.svg  each image model and size on each provider
//
//   node scripts/readme-images.js           write the images
//   node scripts/readme-images.js --check   exit 1 if an image doesn't match the data
//
// The output depends only on the data, never on today's date, so the images change only when a
// price does. The daily price-refresh workflow runs this after updating prices. Nothing is sent
// over the network: the quotes are made offline from the price table.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { main } from '../src/cli/main.js';
import { isInputVideoPrice } from '../src/pricing/check.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_DATA_DIR = path.join(ROOT, 'data');
export const IMAGES_DIR = path.join(ROOT, 'docs', 'images');

/** The request the terminal image shows: a Seedance model sold by every video provider. */
export const DEMO = ['seedance-2.5', '--res', '720p', '--duration', '5'];
export const PROVIDERS = [['kie', 'Kie'], ['replicate', 'Replicate'], ['wavespeed', 'WaveSpeed'], ['fal', 'fal'],
  ['higgsfield', 'Higgsfield'], ['openrouter', 'OpenRouter'], ['krea', 'Krea']];

// Obviously fake keys, so every provider counts as connected. They never leave this process.
const FAKE_KEYS = { KIE_API_KEY: 'readme-image-kie-key-000000', REPLICATE_API_TOKEN: 'r8_readmeimagereplicate000000',
  WAVESPEED_API_KEY: 'readme-image-wavespeed-key-000000', FAL_KEY: 'readme-image-fal-id:readme-image-fal-secret-000000',
  HIGGSFIELD_API_KEY: 'readme-image-hf-id-000000:readme-image-hf-secret-000000',
  OPENROUTER_API_KEY: 'readme-image-openrouter-key-000000', KREA_API_KEY: 'readme-image-krea-key-000000' };

const C = { bg: '#16110D', panel: '#1F1813', line: '#3A2C21', text: '#FBF1E6', muted: '#B8A696', dim: '#8A7767',
  accent: '#FF7A1A', accentSoft: '#FFB273', win: '#2E1D10' };
const SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The latest date among the prices the images can show (none has an input video): the images'
 * "as of" date, and the clock for the quotes.
 */
export function asOf(prices) {
  return prices.entries.filter((e) => !isInputVideoPrice(e)).map((e) => e.verifiedOn).sort().at(-1);
}

/** Runs the CLI offline on the data dir, with every provider connected and no price updates. */
async function cli(argv, dataDir, date) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-readme-'));
  let out = '';
  try {
    const code = await main(argv, {
      env: { ...FAKE_KEYS, CHEAPGEN_PRICE_UPDATES: '0' }, dataDir: `${dataDir}${path.sep}`,
      fetch: async () => { throw new TypeError('offline: README images use the price table only'); },
      sleep: async () => {}, now: () => new Date(`${date}T12:00:00Z`), homedir: home, cwd: home,
      stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} }, stdin: '',
    });
    return { code, out };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** Every model and option, priced on each provider: [{ kind, model, option, prices: { provider: usd } }]. */
export async function priceGrid(dataDir = DEFAULT_DATA_DIR) {
  const models = JSON.parse(fs.readFileSync(path.join(dataDir, 'models.json'), 'utf8'));
  const prices = JSON.parse(fs.readFileSync(path.join(dataDir, 'prices.json'), 'utf8'));
  const date = asOf(prices);
  const rows = [];
  for (const [model, m] of Object.entries(models)) {
    for (const option of (m.kind === 'video' ? m.resolutions : m.sizes) ?? []) {
      const flag = m.kind === 'video' ? ['--res', option, '--duration', '5'] : ['--size', option];
      const { out } = await cli(['quote', model, ...flag, '--aspect', '16:9', '--json'], dataDir, date);
      const quotes = JSON.parse(out).quotes ?? [];
      rows.push({ kind: m.kind, model, option,
        prices: Object.fromEntries(quotes.filter((q) => typeof q.usd === 'number').map((q) => [q.provider, q.usd])) });
    }
  }
  return { date, rows };
}

/** The demo quote's text, as the CLI prints it. */
export async function demoQuote(dataDir = DEFAULT_DATA_DIR) {
  const prices = JSON.parse(fs.readFileSync(path.join(dataDir, 'prices.json'), 'utf8'));
  const { code, out } = await cli(['quote', ...DEMO], dataDir, asOf(prices));
  if (code !== 0) throw new Error(`the demo quote failed with exit code ${code}`);
  return out.trimEnd().split('\n');
}

const money = (usd) => `$${usd.toFixed(3)}`;

export function terminalSvg(lines) {
  const W = 960;
  const lineH = 26;
  const top = 78;
  const H = top + (lines.length + 1) * lineH + 28;
  const body = [];
  body.push(`<text x="40" y="${top}"><tspan fill="${C.accent}">$</tspan> cheapgen quote ${esc(DEMO.join(' '))}</text>`);
  lines.forEach((line, i) => {
    const y = top + (i + 1) * lineH;
    if (i === 0) { body.push(`<text x="40" y="${y}" fill="${C.muted}">${esc(line)}</text>`); return; }
    const m = /^(\s*)(\S+)(\s+)(\$\S+)(\s+)(\S+ \S+)?(.*)$/.exec(line);
    if (!m) { body.push(`<text x="40" y="${y}">${esc(line)}</text>`); return; }
    const chosen = m[7].includes('←');
    const fill = chosen ? C.accent : C.text;
    body.push(`<text x="40" y="${y}" xml:space="preserve">${esc(m[1])}<tspan fill="${fill}"${chosen ? ' font-weight="700"' : ''}>${esc(m[2])}</tspan>`
      + `${esc(m[3])}<tspan fill="${fill}"${chosen ? ' font-weight="700"' : ''}>${esc(m[4])}</tspan>${esc(m[5])}`
      + `<tspan fill="${C.dim}">${esc(m[6] ?? '')}</tspan><tspan fill="${C.accentSoft}">${esc(m[7])}</tspan></text>`);
  });
  const winner = lines.slice(1).find((l) => l.includes('←'))?.trim().split(/\s+/)[0] ?? 'the cheapest provider';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="quote-title quote-desc">
  <title id="quote-title">cheapgen quote ${esc(DEMO.join(' '))}</title>
  <desc id="quote-desc">${esc(lines.join('. '))}. A run would use ${esc(winner)}.</desc>
  <rect width="${W}" height="${H}" rx="16" fill="${C.bg}"/>
  <rect x="16" y="16" width="${W - 32}" height="${H - 32}" rx="10" fill="${C.panel}" stroke="${C.line}"/>
  <circle cx="40" cy="38" r="6" fill="${C.line}"/><circle cx="60" cy="38" r="6" fill="${C.line}"/><circle cx="80" cy="38" r="6" fill="${C.line}"/>
  <g font-family="${MONO}" font-size="16" fill="${C.text}">
    ${body.join('\n    ')}
  </g>
</svg>
`;
}

export function gridSvg({ kind, title, note, date, rows }) {
  const W = 960;
  const modelX = 40;
  const optX = 250;
  // Only the providers that offer something of this kind get a column, spread between x 370 and 834.
  const providers = PROVIDERS.filter(([id]) => rows.some((r) => r.prices[id] !== undefined));
  const step = providers.length > 1 ? 464 / (providers.length - 1) : 0;
  const colX = providers.map((_, c) => Math.round(370 + c * step)); // centres of the provider columns
  const cell = providers.length > 1 ? Math.min(100, Math.floor(step) - 10) : 100;
  const rowH = 30;
  const head = 104;
  const H = head + rows.length * rowH + 64;
  const out = [];
  let prevModel = null;
  rows.forEach((r, i) => {
    const y = head + i * rowH;
    const values = Object.values(r.prices);
    const best = values.length ? Math.min(...values) : null;
    if (r.model !== prevModel && i > 0) out.push(`<line x1="32" x2="${W - 32}" y1="${y - 2}" y2="${y - 2}" stroke="${C.line}"/>`);
    if (r.model !== prevModel) out.push(`<text x="${modelX}" y="${y + 19}" font-family="${MONO}" fill="${C.text}">${esc(r.model)}</text>`);
    prevModel = r.model;
    out.push(`<text x="${optX}" y="${y + 19}" fill="${C.muted}">${esc(r.option)}</text>`);
    providers.forEach(([id], c) => {
      const usd = r.prices[id];
      if (usd === undefined) {
        out.push(`<text x="${colX[c]}" y="${y + 19}" text-anchor="middle" fill="${C.dim}">—</text>`);
        return;
      }
      const win = usd === best;
      if (win) out.push(`<rect x="${colX[c] - cell / 2}" y="${y + 2}" width="${cell}" height="${rowH - 4}" rx="6" fill="${C.win}" stroke="${C.accent}"/>`);
      out.push(`<text x="${colX[c]}" y="${y + 19}" text-anchor="middle" font-family="${MONO}" fill="${win ? C.accent : C.text}"`
        + `${win ? ' font-weight="700"' : ''}>${money(usd)}</text>`);
    });
  });
  const wins = Object.fromEntries(providers.map(([id]) => [id, 0]));
  for (const r of rows) {
    const best = Math.min(...Object.values(r.prices));
    for (const [id, usd] of Object.entries(r.prices)) if (usd === best) wins[id] += 1;
  }
  const desc = `${title}, ${note}, as of ${date}. Cheapest: ${providers.map(([id, name]) => `${name} ${wins[id]}`).join(', ')} of ${rows.length}.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="${kind}-title ${kind}-desc">
  <title id="${kind}-title">${esc(title)}</title>
  <desc id="${kind}-desc">${esc(desc)}</desc>
  <rect width="${W}" height="${H}" rx="16" fill="${C.bg}"/>
  <g font-family="${SANS}" font-size="14">
    <text x="40" y="46" font-size="18" font-weight="700" fill="${C.text}">${esc(title)}</text>
    <text x="${W - 40}" y="46" text-anchor="end" fill="${C.muted}">${esc(note)}</text>
    <text x="${modelX}" y="88" font-weight="600" fill="${C.muted}">Model</text>
    <text x="${optX}" y="88" font-weight="600" fill="${C.muted}">${kind === 'video' ? 'Resolution' : 'Size'}</text>
    ${providers.map(([, name], c) => `<text x="${colX[c]}" y="88" text-anchor="middle" font-weight="600" fill="${C.muted}">${name}</text>`).join('\n    ')}
    <line x1="32" x2="${W - 32}" y1="${head - 6}" y2="${head - 6}" stroke="${C.line}"/>
    ${out.join('\n    ')}
    <text x="40" y="${H - 26}" fill="${C.dim}">Cheapest highlighted. — means not offered. From the daily-checked price table, as of ${esc(date)}. Your account's price may differ.</text>
  </g>
</svg>
`;
}

/** Every image, by file name. */
export async function renderAll(dataDir = DEFAULT_DATA_DIR) {
  const { date, rows } = await priceGrid(dataDir);
  return {
    'quote.svg': terminalSvg(await demoQuote(dataDir)),
    'cheapest-video.svg': gridSvg({ kind: 'video', title: 'Video: price of a 5-second clip', note: '16:9, text-to-video, with audio',
      date, rows: rows.filter((r) => r.kind === 'video') }),
    'cheapest-images.svg': gridSvg({ kind: 'images', title: 'Images: price of one image', note: '16:9, text-to-image',
      date, rows: rows.filter((r) => r.kind === 'image') }),
  };
}

async function run(argv) {
  const check = argv.includes('--check');
  const images = await renderAll();
  const stale = [];
  for (const [name, svg] of Object.entries(images)) {
    const file = path.join(IMAGES_DIR, name);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current === svg) continue;
    if (check) stale.push(name);
    else fs.writeFileSync(file, svg);
  }
  if (check && stale.length) {
    process.stderr.write(`out of date: ${stale.join(', ')}. Run \`node scripts/readme-images.js\`.\n`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2));
}
