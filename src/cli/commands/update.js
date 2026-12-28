// `cheapgen update`: install the latest version with npm, then refresh the agent skill copies.
import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT, usageError } from '../../errors.js';
import { installedVersion, isNewer, isVersion, latestVersion, rememberLatest } from '../../updates.js';
import { noExtraArgs } from './shared.js';
import { refreshSkills } from './skill.js';

const TIMEOUT_MS = 10_000;
/** npm's last lines say what went wrong. */
const OUTPUT_LINES = 15;

const failed = (message) => new CliError(EXIT.BUG, 'update_failed', message);

const realPath = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

/** Whether `npm install -g` put this package where it is. A checkout linked there with `npm link` isn't such a copy. */
async function isNpmGlobal(io) {
  const root = await io.exec('npm', ['root', '-g'], { cwd: io.homedir });
  const dir = root.code === 0 && root.stdout.trim() ? realPath(root.stdout.trim()) : null;
  return dir !== null && path.join(dir, 'cheapgen') === realPath(io.packageDir);
}

export async function update(app) {
  noExtraArgs(app, 0, 'cheapgen update');
  const extra = Object.keys(app.flags).find((f) => f !== 'json');
  if (extra) throw usageError(`\`cheapgen update\` doesn't take --${extra}. Nothing was changed.`);
  const { io, out } = app;
  const from = installedVersion(io.packageDir);
  let latest;
  try {
    latest = await latestVersion(io, { timeoutMs: TIMEOUT_MS });
  } catch (err) {
    throw failed(`couldn't get the latest version from npm: ${err.message}. Nothing was changed.`);
  }

  if (!isVersion(from)) {
    throw failed(`can't tell whether cheapgen ${from ?? '(unknown version)'} is older than ${latest}. Nothing was changed. `
      + `To install ${latest}: npm install -g cheapgen@${latest}`);
  }
  const updated = isNewer(latest, from);
  if (updated) await install(app, latest);
  rememberLatest(io, latest);

  const { refreshed, failures } = refreshSkills(io.homedir, path.join(io.packageDir, 'skills', 'cheapgen'));
  for (const f of failures) out.warn(`couldn't refresh the skill in ${f.path}: ${f.reason}`);
  const version = updated ? latest : from;
  out.result({ from, version, updated, skills: refreshed },
    [updated ? `Updated cheapgen ${from} -> ${version}.` : `cheapgen ${version} is the latest version.`,
      ...refreshed.map((p) => `refreshed skill: ${p}`)].join('\n'));
  return EXIT.OK;
}

async function install(app, version) {
  const { io } = app;
  if (!(await isNpmGlobal(io))) {
    throw new CliError(EXIT.USAGE, 'not_npm_global', `cheapgen ${version} is available, but \`cheapgen update\` only updates a copy `
      + `installed with \`npm install -g cheapgen\` by the npm on your PATH. This one is in ${io.packageDir}. Update it the way you `
      + 'installed it. Nothing was changed.');
  }
  app.out.notice(`Installing cheapgen ${version} with npm...`);
  const args = ['install', '-g', `cheapgen@${version}`, '--no-fund', '--no-audit'];
  // In the home folder: a project's .npmrc must not decide where cheapgen comes from.
  const res = await io.exec('npm', args, { cwd: io.homedir });
  const byHand = `To do it by hand: npm install -g cheapgen@${version}`;
  if (res.code !== 0) {
    const output = `${res.stdout}\n${res.stderr}`.trim().split('\n').slice(-OUTPUT_LINES).join('\n');
    throw failed(`npm couldn't install cheapgen ${version}${res.code === null ? '' : ` (exit code ${res.code})`}. ${byHand}\n${output}`);
  }
  const now = installedVersion(io.packageDir);
  if (now !== version) throw failed(`npm finished, but ${io.packageDir} still has cheapgen ${now ?? 'with no version'}. ${byHand}`);
}
