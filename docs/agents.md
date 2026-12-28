# Use with AI agents

A coding agent can quote and run generations for you through a skill, an MCP server or a plugin.
Whichever you pick, it quotes first and asks before spending anything.

[Back to the README](../README.md)

![A coding agent reaches cheapgen through the skill, the MCP server or a plugin](images/agents.svg)

| Way | Good for | Needs cheapgen installed |
|---|---|---|
| [Skill](#skill) | Agents that can run commands | yes |
| [Plugin](#plugins) | One install that brings the skill and the MCP server | no |
| [MCP server](#mcp-server) | Apps that use MCP tools rather than skills | no, with `npx` |

## Skill

After installing cheapgen, add the skill:

```sh
cheapgen skill install
```

This finds the agents on your computer and copies the skill into their folders:

| Agent | Folder | Install for it alone |
|---|---|---|
| Claude Code | `~/.claude/skills/cheapgen` | `cheapgen skill install --agent claude` |
| Codex, OpenCode, Cursor and other [Agent Skills](https://agentskills.io) agents | `~/.agents/skills/cheapgen` | `cheapgen skill install --agent codex` |
| GitHub Copilot (CLI and VS Code) | `~/.copilot/skills/cheapgen` | `cheapgen skill install --agent copilot` |
| Cursor only | `~/.cursor/skills/cheapgen` | `cheapgen skill install --agent cursor` |

- `--project` installs into the current folder instead (`.claude/skills`, `.agents/skills`), so
  you can commit it with a project. For VS Code, add `--agent copilot`, which uses
  `.github/skills`.
- `--agent opencode` is the same as `--agent codex`: OpenCode reads `~/.agents/skills`.
- [`cheapgen update`](commands.md#update-cheapgen) also refreshes these copies, except the ones in
  project folders. After updating with npm yourself, run `cheapgen skill install` again.
- `cheapgen skill uninstall` removes them. It only ever touches the `cheapgen` skill folder.
- For other agents, `npx skills add jzr-supove/cheapgen` installs the same skill from GitHub.

## Plugins

The plugins bundle the skill and the MCP server, and start the server with
`npx -y cheapgen@latest mcp`, so you don't need to install cheapgen first.

```sh
# Claude Code, inside a session (asks for your keys and keeps them in secure storage)
/plugin marketplace add jzr-supove/cheapgen
/plugin install cheapgen@cheapgen

# Codex
codex plugin marketplace add jzr-supove/cheapgen
codex plugin add cheapgen@cheapgen

# GitHub Copilot CLI
copilot plugin install jzr-supove/cheapgen

# Antigravity CLI
agy plugin install https://github.com/jzr-supove/cheapgen

# Cursor: Customize, then import a plugin from the GitHub repository jzr-supove/cheapgen

# Gemini CLI, where you still have it
gemini extensions install https://github.com/jzr-supove/cheapgen
```

Every key setting is optional. Keys stored with `npx cheapgen config set-key <provider>` work
everywhere. Only Claude Code and Gemini CLI ask for keys, and Codex and Copilot don't pass your
environment variables to plugin servers, so with the others, store your keys that way.

## MCP server

`cheapgen mcp` runs an [MCP](https://modelcontextprotocol.io) server on stdin and stdout. With
cheapgen installed, add it with the lines below. Without installing it, use
`npx -y cheapgen@latest mcp` as the command instead.

```sh
claude mcp add cheapgen -- cheapgen mcp     # Claude Code
codex mcp add cheapgen -- cheapgen mcp      # Codex
copilot mcp add cheapgen -- cheapgen mcp    # GitHub Copilot CLI, also used by VS Code
```

For OpenCode, add it to `~/.config/opencode/opencode.json`:

```json
{ "mcp": { "servers": { "cheapgen": { "type": "local", "command": ["cheapgen", "mcp"] } } } }
```

For Cursor, this button adds it in one click (it runs `npx -y cheapgen@latest mcp`):

[![Add cheapgen to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=cheapgen&config=eyJjb21tYW5kIjoibnB4IC15IGNoZWFwZ2VuQGxhdGVzdCBtY3AifQ%3D%3D)

For Cursor by hand (`~/.cursor/mcp.json`), Claude Desktop and other apps, add this to their MCP
settings:

```json
{ "mcpServers": { "cheapgen": { "command": "cheapgen", "args": ["mcp"] } } }
```

Store your keys with `cheapgen config set-key`, since not every app passes environment variables
on to the servers it starts.

### Tools

It has nine tools: `models`, `providers`, `quote`, `quote_finish`, `run`, `job_status`, `cancel_job`, `wait_job` and `spend`.

- **`run` only takes a quote.** The agent calls `quote` first (or `quote_finish`, to finish a [draft](drafts.md)), and `run` starts exactly the
  request that was priced. A quote lasts 10 minutes and starts one job. If the price went up
  since the quote, `run` stops and asks for a new quote.
- **The cost limit stays yours.** No tool can raise it. Above the limit, apps that support it ask
  you directly to confirm the price; the agent can't answer for you. Other apps refuse the run,
  and you can raise `maxCostPerRun` or use the CLI.
- **Results.** `run` returns a job id at once. `wait_job` waits up to two minutes per call and
  saves the result to `./cheapgen-out` in the folder the app started the server in. If that is a
  plugin's own folder or a drive root, it uses `~/cheapgen-out` instead.
