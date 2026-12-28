// `cheapgen skill install|uninstall|path`: copy the bundled agent skill into the folders that
// Claude Code, Codex, Cursor, GitHub Copilot, OpenCode and other Agent Skills clients read.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, usageError } from '../../errors.js';

export const BUNDLED_SKILL = fileURLToPath(new URL('../../../skills/cheapgen/', import.meta.url)).replace(/[\\/]$/, '');
const NAME = 'cheapgen';

/** Where each agent reads skills, relative to the home folder and to the project folder. */
const TARGETS = {
  claude: { home: path.join('.claude', 'skills'), project: path.join('.claude', 'skills') },
  codex: { home: path.join('.agents', 'skills'), project: path.join('.agents', 'skills') },
  cursor: { home: path.join('.cursor', 'skills'), project: path.join('.cursor', 'skills') },
  // VS Code reads project skills only from .github/skills; the Copilot CLI reads that too.
  copilot: { home: path.join('.copilot', 'skills'), project: path.join('.github', 'skills') },
  // OpenCode reads the shared .agents/skills folder, the same one as Codex.
  opencode: { home: path.join('.agents', 'skills'), project: path.join('.agents', 'skills') },
};
const AGENTS = Object.keys(TARGETS);
const CHOICES = `--agent ${AGENTS.join('|')}`;
const USAGE = `cheapgen skill install|uninstall|path [${CHOICES}] [--project]`;

export async function skill(app) {
  const [sub, ...rest] = app.args;
  if (rest.length) throw usageError(`too many arguments. Usage: ${USAGE}`);
  if (sub === 'path') return showPath(app);
  if (sub === 'install') return install(app);
  if (sub === 'uninstall') return uninstall(app);
  throw usageError(`${sub ? `unknown skill command "${sub}"` : 'missing a skill command'}. Usage: ${USAGE}`);
}

function showPath(app) {
  app.out.result({ path: BUNDLED_SKILL }, BUNDLED_SKILL);
  return EXIT.OK;
}

/** The agents named with --agent (repeatable, comma-separated), or null when none were given. */
function namedAgents(app) {
  const raw = [app.flags.agent ?? []].flat();
  if (!raw.length) return null;
  const names = raw.flatMap((v) => String(v).split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = names.filter((n) => !AGENTS.includes(n));
  if (bad.length || !names.length) {
    throw usageError(`unknown agent "${bad[0] ?? ''}". Choose ${AGENTS.join(', ')} (${CHOICES}).`);
  }
  return [...new Set(names)];
}

/** Agents to act on: the named ones, or the ones whose folders exist. */
function chosenAgents(app) {
  const named = namedAgents(app);
  if (named) return named;
  if (app.flags.project) return ['claude', 'codex'];
  const home = app.io.homedir;
  const has = (dir) => fs.existsSync(path.join(home, dir));
  const found = [];
  if (has('.claude')) found.push('claude');
  if (has('.codex') || has('.agents') || has('.cursor')) found.push('codex');
  if (has('.copilot')) found.push('copilot');
  if (has(path.join('.config', 'opencode'))) found.push('opencode');
  if (!found.length) {
    throw usageError('no agent folder found (~/.claude, ~/.codex, ~/.agents, ~/.cursor, ~/.copilot or ~/.config/opencode). '
      + `Choose one with ${CHOICES}.`);
  }
  return found;
}

const targetOf = (app, agent) => (app.flags.project
  ? path.join(app.io.cwd, TARGETS[agent].project, NAME)
  : path.join(app.io.homedir, TARGETS[agent].home, NAME));

/** Each chosen agent's folder, once: agents that share a folder get one entry, named after the first. */
function planFor(app) {
  const seen = new Set();
  const plan = [];
  for (const agent of chosenAgents(app)) {
    const dir = targetOf(app, agent);
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    plan.push({ agent, dir, state: inspect(dir) });
  }
  return plan;
}

/** 'missing' | 'link' | 'ours' | 'other' */
function inspect(dir) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return 'missing'; }
  if (st.isSymbolicLink()) return 'link';
  if (!st.isDirectory()) return 'other';
  return isCheapgenSkill(path.join(dir, 'SKILL.md')) ? 'ours' : 'other';
}

function isCheapgenSkill(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  return /^name:\s*["']?cheapgen["']?\s*$/m.test(front);
}

function refuse(dir, state) {
  const why = state === 'link' ? 'is a link, which cheapgen won\'t follow or replace'
    : 'already exists and isn\'t a cheapgen skill';
  return usageError(`${dir} ${why}. Nothing was changed; move it away first.`);
}

function install(app) {
  const plan = planFor(app);
  // All or nothing: check every target before writing any.
  for (const p of plan) if (p.state === 'link' || p.state === 'other') throw refuse(p.dir, p.state);

  const installed = [];
  for (const { agent, dir, state } of plan) {
    replace(dir, BUNDLED_SKILL);
    installed.push({ agent, path: dir, replaced: state === 'ours' });
  }
  const text = installed.map((i) => `${i.replaced ? 'replaced' : 'installed'} ${i.agent} skill: ${i.path}`).join('\n');
  app.out.result({ installed }, text);
  return EXIT.OK;
}

/** Every file under `dir` with its content, to compare two copies. */
function contents(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory())
    .map((f) => path.join(f.parentPath, f.name)).sort()
    .map((file) => [path.relative(dir, file), fs.readFileSync(file).toString('base64')]);
}

/**
 * Brings the cheapgen skills already installed in the user's agent folders up to date with `source`.
 * @returns {{ refreshed: string[], failures: { path: string, reason: string }[] }}
 */
export function refreshSkills(homedir, source) {
  const refreshed = [];
  const failures = [];
  for (const dir of new Set(Object.values(TARGETS).map((t) => path.join(homedir, t.home, NAME)))) {
    try {
      if (inspect(dir) !== 'ours' || JSON.stringify(contents(dir)) === JSON.stringify(contents(source))) continue;
      replace(dir, source);
      refreshed.push(dir);
    } catch (err) {
      failures.push({ path: dir, reason: err.code ?? err.message });
    }
  }
  return { refreshed, failures };
}

/** Puts a copy of `source` at `dir`. The old copy goes only once the new one is complete. */
function replace(dir, source) {
  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true });
  const temp = fs.mkdtempSync(path.join(parent, '.cheapgen-'));
  const [fresh, old] = [path.join(temp, 'new'), path.join(temp, 'old')];
  try {
    fs.cpSync(source, fresh, { recursive: true });
    const had = fs.existsSync(dir);
    if (had) fs.renameSync(dir, old);
    try {
      fs.renameSync(fresh, dir);
    } catch (err) {
      if (had) fs.renameSync(old, dir);
      throw err;
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function uninstall(app) {
  const plan = planFor(app);
  for (const p of plan) if (p.state === 'link' || p.state === 'other') throw refuse(p.dir, p.state);

  const removed = [];
  for (const { agent, dir, state } of plan) {
    if (state !== 'ours') continue;
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push({ agent, path: dir });
  }
  const text = removed.length ? removed.map((r) => `removed ${r.agent} skill: ${r.path}`).join('\n')
    : 'No cheapgen skill was installed there.';
  app.out.result({ removed }, text);
  return EXIT.OK;
}
