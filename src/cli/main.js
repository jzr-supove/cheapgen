// CLI entry point. `main(argv, io)` returns the exit code and never calls process.exit, so the
// whole CLI runs in-process in tests with everything injected.
import { parseArgs } from 'node:util';
import { CliError, EXIT, usageError } from '../errors.js';
import { loadCatalog, DEFAULT_DATA_DIR } from '../catalog.js';
import { loadConfig, keyParts } from '../config.js';
import { createPriceCache } from '../pricing/cache.js';
import { applyPriceUpdates } from '../pricing/remote.js';
import { redact } from '../http.js';
import { PACKAGE_DIR, exec, installedVersion, npmFetch, startUpdateCheck } from '../updates.js';
import { createOutput } from './output.js';
import { readSecret } from './prompt.js';
import { COMMANDS, HELP } from './commands/index.js';

/** The commands that price a request, and so use the daily price updates. */
const PRICED_COMMANDS = new Set(['quote', 'run', 'finish', 'prices']);
/** The commands that use the network anyway, and so may also ask npm for a new cheapgen version. */
const ONLINE_COMMANDS = new Set([...PRICED_COMMANDS, 'status', 'wait', 'cancel', 'providers']);

const OPTIONS = {
  prompt: { type: 'string' },
  image: { type: 'string', multiple: true },
  'last-image': { type: 'string', multiple: true },
  'ref-image': { type: 'string', multiple: true },
  'ref-audio': { type: 'string', multiple: true },
  'ref-video': { type: 'string', multiple: true },
  'edit-video': { type: 'string', multiple: true },
  'extend-video': { type: 'string', multiple: true },
  'input-seconds': { type: 'string' },
  seed: { type: 'string' },
  draft: { type: 'boolean' },
  res: { type: 'string' },
  size: { type: 'string' },
  duration: { type: 'string' },
  aspect: { type: 'string' },
  audio: { type: 'boolean' },
  'no-audio': { type: 'boolean' },
  provider: { type: 'string' },
  exclude: { type: 'string', multiple: true },
  'max-cost': { type: 'string' },
  'dry-run': { type: 'boolean' },
  wait: { type: 'boolean' },
  download: { type: 'string' },
  'no-download': { type: 'boolean' },
  timeout: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  'allow-auto-duration': { type: 'boolean' },
  json: { type: 'boolean' },
  search: { type: 'string' },
  since: { type: 'string' },
  check: { type: 'boolean' },
  agent: { type: 'string', multiple: true },
  project: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

/**
 * @param {string[]} argv  arguments after the program name
 * @param {object} [io]    { env, fetch, stdout, stderr, stdin, promptSecret, homedir, cwd, now, sleep,
 *                         dataDir, packageDir, exec, updateCheck, platform }
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  io = await withDefaults(io);
  // Every byte written to the terminal goes through redaction. Keys are added once loaded.
  const secrets = [];
  const scrub = (s) => redact(s, secrets);
  const stdout = { write: (s) => io.stdout.write(scrub(s)) };
  const stderr = { write: (s) => io.stderr.write(scrub(s)) };

  let json = argv.includes('--json');
  const out = createOutput({ stdout, stderr, json });
  let finishUpdateCheck = () => {};
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (err) {
      throw usageError(String(err.message).replace(/^TypeError \[[A-Z_]+\]: /, '').split('\n')[0]);
    }
    const { values: flags, positionals } = parsed;
    json = Boolean(flags.json);
    out.setJson(json);

    const [name, ...args] = positionals;
    if (flags.version) { out.text(`${installedVersion(io.packageDir) ?? 'unknown'}\n`); return EXIT.OK; }
    if (!name || flags.help || name === 'help') { out.text(HELP); return name || flags.help ? EXIT.OK : EXIT.USAGE; }
    const command = COMMANDS[name];
    if (!command) throw usageError(`unknown command "${name}". Run \`cheapgen --help\` for the list.`);

    const loaded = loadConfig(io);
    for (const [id, key] of Object.entries(loaded.keys)) secrets.push(key, ...keyParts(id, key));
    for (const w of loaded.warnings) out.warn(w);

    const app = {
      io, out, flags, args, secrets,
      config: loaded.config, keys: loaded.keys, keySources: loaded.keySources, keyEnvVars: loaded.keyEnvVars,
      configFiles: loaded.files,
      get catalog() { return (this._catalog ??= loadCatalog(io.dataDir)); },
      priceCache: createPriceCache(io.homedir),
      priceMemo: new Map(),
      liveMemo: new Map(),
      balanceMemo: new Map(),
      redact: scrub,
    };
    if (ONLINE_COMMANDS.has(name) && io.updateCheck) finishUpdateCheck = startUpdateCheck(app);
    if (PRICED_COMMANDS.has(name)) await applyPriceUpdates(app);
    return (await command(app)) ?? EXIT.OK;
  } catch (err) {
    if (err instanceof CliError) {
      out.error(err);
      return err.exitCode;
    }
    out.error(new CliError(EXIT.BUG, 'bug', `unexpected error: ${err?.stack ?? err}`));
    return EXIT.BUG;
  } finally {
    finishUpdateCheck();
  }
}

async function withDefaults(io) {
  const os = await import('node:os');
  return {
    env: io.env ?? process.env,
    fetch: io.fetch ?? globalThis.fetch,
    stdout: io.stdout ?? process.stdout,
    stderr: io.stderr ?? process.stderr,
    stdin: io.stdin,
    readStdin: io.readStdin ?? (io.stdin === undefined ? readProcessStdin : async () => io.stdin),
    // Only set when a person is at the terminal. The prompt goes to stderr, so stdout stays clean.
    promptSecret: io.promptSecret ?? (io.stdin === undefined && process.stdin.isTTY
      ? (label) => readSecret({ input: process.stdin, output: process.stderr, label }) : null),
    homedir: io.homedir ?? os.homedir(),
    cwd: io.cwd ?? process.cwd(),
    now: io.now ?? (() => new Date()),
    sleep: io.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    dataDir: io.dataDir ?? DEFAULT_DATA_DIR,
    packageDir: io.packageDir ?? PACKAGE_DIR,
    exec: io.exec ?? exec,
    npmFetch: io.fetch ?? npmFetch,
    // Off for the MCP server, which runs commands through here: its answers are for an agent.
    updateCheck: io.updateCheck ?? true,
    platform: io.platform ?? process.platform,
    mcpInput: io.mcpInput,
  };
}

async function readProcessStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
