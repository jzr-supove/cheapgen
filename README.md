# cheapgen

Several API providers sell the same AI video and image models at different prices. `cheapgen`
prices your request on each provider you have a key for and sends it to the cheapest one.

It works with [Kie](https://kie.ai), [Replicate](https://replicate.com),
[WaveSpeed](https://wavespeed.ai), [fal](https://fal.ai) and the
[Higgsfield](https://higgsfield.ai) API. Coding agents such as Claude Code, Codex, GitHub Copilot
and Cursor can use it too, through a skill, an MCP server or a plugin
([Use with AI agents](#use-with-ai-agents)).

```console
$ cheapgen quote seedance-2.0-mini --res 480p --duration 4
seedance-2.0-mini · text-to-video · 480p · 4s · 16:9 · audio on
  kie        $0.0760  live 2026-11-22     ← run would use this
  replicate  $0.160   bundled 2026-11-21
  wavespeed  $0.192   bundled 2026-12-05  (not connected)
  fal        $0.281   bundled 2026-11-21  (not connected)
```

> **Early version.** Not everything has been tried with a real run yet:
>
> - **Kie, WaveSpeed, Replicate and Higgsfield:** tried with real runs for an image, an image
>   edit (one model on each) and a video from a first and a last frame. Text-to-video and
>   image-to-video have been tried on the first three.
> - **Reference images and audio:** tried with a real run on Kie, WaveSpeed and Higgsfield. On
>   Replicate the request was accepted but the model refused the result, so no reference video
>   has been made there yet.
> - **A last frame** is accepted by all four. How closely each provider's video ends on it hasn't
>   been measured.
> - **fal:** tried only for prices, balance and errors. Its generation requests were built from
>   its docs.
> - **The MCP server and the plugins** are checked by tests and, for Claude Code and Codex, by the
>   apps' own plugin tools, but haven't yet been used in every app.

## Install

You need [Node.js](https://nodejs.org) 22 or newer. There are no other dependencies.

```sh
npm install -g cheapgen
```

## Add your keys

You need a key from at least one provider. This asks for it and hides what you type:

```sh
cheapgen config set-key kie
```

Use `replicate`, `wavespeed`, `fal` or `higgsfield` for the others. The key is stored as plain
text in `~/.cheapgen/config.json`, readable only by you on macOS and Linux. Windows can't restrict
it the same way.

Environment variables work too, and win over stored keys: `KIE_API_KEY`, `REPLICATE_API_TOKEN`,
`WAVESPEED_API_KEY`, `FAL_KEY`, `HIGGSFIELD_API_KEY`.

### Higgsfield keys

- **Format.** A Higgsfield key is two values, the key id and the secret, joined by a colon:
  `KEY_ID:KEY_SECRET`. Give it in that form to `cheapgen config set-key higgsfield` or in
  `HIGGSFIELD_API_KEY`. The two variables Higgsfield's own docs use, `HF_API_KEY_ID` and
  `HF_API_KEY_SECRET`, work as well.
- **Where to get one.** Create it at [console.higgsfield.ai](https://console.higgsfield.ai). The
  secret is shown once.
- **API balance, not a subscription.** cheapgen uses the Higgsfield API, which has its own
  balance. A higgsfield.ai subscription and its plan credits are a separate product and don't
  pay for these requests.

```sh
cheapgen config list          # keys (last 4 characters only) and settings
cheapgen config get-key kie   # is this key set, and where does it come from?
cheapgen providers            # connected providers and their balances
```

## Use

```sh
# What would it cost, and where? Sends nothing to generate.
cheapgen quote seedance-2.0-mini --res 480p --duration 4

# See the exact request without sending it.
cheapgen run seedance-2.0-mini --prompt "a paper boat on a pond" --res 480p --duration 4 --dry-run

# Generate, wait, and save the result to ./cheapgen-out
cheapgen run seedance-2.0-mini --prompt "a paper boat on a pond" --res 480p --duration 4 --wait

# An image
cheapgen run seedream-5.5 --prompt "a red bicycle" --size 1K --aspect 1:1 --wait

# Image to video, from a local file or a URL
cheapgen run seedance-2.0-mini --prompt "the boat drifts away" --image boat.png --wait

# A video between a first and a last frame
cheapgen run seedance-2.0 --prompt "day turns to night" --image day.png --last-image night.png --wait

# A video from reference images and audio, named in the prompt
cheapgen run seedance-2.0 --prompt "@image1 walks through @image2" --ref-image hero.png --ref-image street.jpg --wait
cheapgen run seedance-2.0 --prompt "@image1 speaks with the voice of @audio1" --ref-image hero.png --ref-audio voice.wav --wait

# Edit an image, or combine several: repeat --image
cheapgen run seedream-5.5 --prompt "make it night" --image photo.png --wait
cheapgen run nano-banana-2.1 --prompt "put the cat on the sofa" --image cat.png --image sofa.jpg --wait

# Start now, collect later
cheapgen run seedance-2.0-fast --prompt "a lighthouse at night"
cheapgen wait kie:task_123
```

`cheapgen --help` lists every option. Add `--json` to any command for scripts.

### Editing images

Every image model takes input images: give `--image` once to edit a picture, or several times to
combine pictures. Inputs are PNG, JPEG or WebP files of up to 30 MB each, or URLs. A local file is
uploaded to the provider that runs the job, and to no other.

- **Shape.** The result follows the first input's shape unless you set `--aspect`. Some providers
  can't follow an image given as a URL; `quote` says so, and `--aspect 1:1` (or any other ratio)
  brings them back.
- **Price.** Some providers charge for each input image and some don't. The quote includes it, so
  the cheapest provider for an edit isn't always the cheapest one for a plain image.
- **Limits.** Providers differ in how many inputs they take and how large each may be. `quote`
  lists the providers that can't take a request, with the reason, and `run` skips them.

### Video from frames and references

A video model takes input files in one of three ways. They can't be mixed in one request.

- **First frame:** `--image`. The video starts from it (image-to-video).
- **First and last frame:** `--image` with `--last-image`. The video runs from one to the other.
- **References:** `--ref-image` and `--ref-audio`, each repeatable. The model uses them as
  characters, products, styles or voices (reference-to-video).

Name a reference in the prompt by its position: `@image1` is the first `--ref-image`, `@audio1`
the first `--ref-audio`. Providers spell these names differently, and cheapgen rewrites them for
the provider that gets the job.

| Model | Reference images | Reference audio | Audio with no image |
|---|---|---|---|
| seedance-2.0, -fast, -mini | up to 9 | up to 3, 15 seconds in total | no |
| seedance-2.5 | up to 30 | up to 10, 30 seconds in total | yes, on some providers |
| seedance-2.5-flash | up to 10 | up to 5, 30 seconds in total | yes, on some providers |

- **Images** are PNG, JPEG or WebP, up to 30 MB, with each side between 300 and 6000 pixels and
  a width-to-height ratio between 0.4 and 2.5.
- **Audio** is WAV or MP3, up to 15 MB and at least 2 seconds long. Higgsfield's upload takes
  WAV but not MP3, so a local MP3 leaves it out of the quote.
- **Files** can be local or URLs. cheapgen checks a local file before it sends anything, and
  uploads it to the provider that runs the job, and to no other. It doesn't fetch URLs.
- **Price.** A last frame or references don't change the price: no provider charges for each
  image or for audio.
- **Real people.** The model rejects reference images that show a real person's face.

## Models

| Video | Image |
|---|---|
| `seedance-2.0-mini` | `seedream-5.5` |
| `seedance-2.0-fast` | `seedream-5-pro` |
| `seedance-2.0` | `seedream-5-lite` |
| `seedance-2.5-flash` | `nano-banana-2.1` |
| `seedance-2.5` | `nano-banana-pro` |
| | `flux-2-pro` |

`cheapgen models` shows each model's resolutions or sizes, and which providers offer it. Not
every provider has every model: Higgsfield, for example, offers `seedance-2.0`, `seedance-2.5`
and `seedream-5-pro`.

`seedance-2.0` and `seedance-2.5` also come in 4K (`--res 4k`), about $1 to $1.10 a second at the
cheapest provider. The file is 10-bit H.265/HEVC, which some players can't open; VLC and mpv can.

WaveSpeed also sells 1080p and 4K for `seedance-2.0-mini`, `seedance-2.0-fast` and
`seedance-2.5-flash`, upscaled from 720p. That isn't the output the other providers give for
these models, so it is off by default. To allow it:

```sh
cheapgen config set allowVariants true
```

Quotes then mark it `(upscaled 720p)`, and WaveSpeed is the only provider for those resolutions.

## Spending safely

- **Cost limit.** A run that costs more than $1, or whose price is unknown, stops until you confirm
  it. Change the limit with `cheapgen config set maxCostPerRun 0.5`, or for one run with
  `--max-cost`. `--yes` starts a run even if it is over the limit.
- **No double billing.** If a provider clearly rejects a request, cheapgen tries the next cheapest
  one. If it can't tell whether the job was created, it stops and says so (exit code 5) instead of
  risking a second charge.
- **Balances.** Providers whose reported balance can't cover the request are skipped. Replicate and
  Higgsfield have no balance API, so a request they can't cover is only refused when it is sent.
- **Spend log.** `cheapgen spend` summarizes your runs: the actual charge where the provider reports
  it (Kie), $0 for failed Replicate jobs, which Replicate doesn't bill, and otherwise the estimate.
  The log stays on your computer and never contains prompts or keys.

Every price is an estimate and is shown with its source and date. Kie, WaveSpeed, fal and
Higgsfield prices are read live when possible; otherwise cheapgen uses the prices bundled in
`data/prices.json`. Your provider's bill is authoritative.

## Configuration

Settings live in `~/.cheapgen/config.json`. A `.cheapgen.json` in the current folder overrides them.

```json
{
  "strategy": "cheapest",
  "prefer": ["kie", "replicate"],
  "maxCostPerRun": 1.0,
  "providers": { "fal": { "enabled": false } },
  "models": { "seedance-2.5": { "provider": "replicate" } }
}
```

- `strategy`: `cheapest`, or `preferred` to use the first provider in `prefer` that supports the
  request.
- `providers.<id>.enabled`: turn a provider off without removing its key.
- `models.<id>.provider`: always use one provider for a model.

For one run, use `--provider ID` or `--exclude ID`.

## Use with AI agents

The package includes a skill that lets a coding agent quote and run generations for you. It
quotes first and asks before spending anything. After installing cheapgen, add the skill:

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
- After `npm update -g cheapgen`, run `cheapgen skill install` again to refresh the copies.
- `cheapgen skill uninstall` removes them. It only ever touches the `cheapgen` skill folder.
- For other agents, `npx skills add jzr-supove/cheapgen` installs the same skill from GitHub.

### Plugins

The plugins bundle the skill and the MCP server below, and start it with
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

### MCP server

`cheapgen mcp` runs an [MCP](https://modelcontextprotocol.io) server on stdin and stdout, for
apps that use MCP tools rather than skills. With cheapgen installed, add it with the lines below.
Without installing it, use `npx -y cheapgen@latest mcp` as the command instead.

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

It has seven tools: `models`, `providers`, `quote`, `run`, `job_status`, `wait_job` and `spend`.

- **`run` only takes a quote.** The agent calls `quote` first, and `run` starts exactly the
  request that was priced. A quote lasts 10 minutes and starts one job. If the price went up
  since the quote, `run` stops and asks for a new quote.
- **The cost limit stays yours.** No tool can raise it. Above the limit, apps that support it ask
  you directly to confirm the price; the agent can't answer for you. Other apps refuse the run,
  and you can raise `maxCostPerRun` or use the CLI.
- `run` returns a job id at once. `wait_job` waits up to two minutes per call and saves the result
  to `./cheapgen-out` in the folder the app started the server in. If that is a plugin's own
  folder or a drive root, it uses `~/cheapgen-out` instead.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | Unexpected error |
| 2 | Bad arguments or configuration |
| 3 | No provider can take the request |
| 4 | Needs confirmation: over the cost limit, or the price is unknown |
| 5 | Unknown outcome: a job may exist. Check the provider before trying again |
| 6 | The job failed |
| 7 | Timed out waiting; the job may still finish |

## Development

```sh
npm test
```

Tests make no network calls and spend no credits.

## License

[MIT](LICENSE). cheapgen is not affiliated with Kie, Replicate, WaveSpeed, fal or Higgsfield.
