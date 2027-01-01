<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/banner.webp" alt="cheapgen" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/cheapgen"><img src="https://img.shields.io/npm/v/cheapgen?label=npm&color=FF7A1A" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/cheapgen"><img src="https://img.shields.io/npm/dm/cheapgen?label=downloads&color=FF7A1A" alt="npm downloads a month"></a>
  <a href="https://github.com/jzr-supove/cheapgen/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/jzr-supove/cheapgen/test.yml?branch=main&label=tests" alt="Tests"></a>
  <a href="https://github.com/jzr-supove/cheapgen/actions/workflows/price-refresh.yml"><img src="https://img.shields.io/github/actions/workflow/status/jzr-supove/cheapgen/price-refresh.yml?branch=main&label=prices%20checked%20daily" alt="Prices checked daily"></a>
  <a href="https://github.com/jzr-supove/cheapgen/stargazers"><img src="https://img.shields.io/github/stars/jzr-supove/cheapgen?color=FF7A1A" alt="GitHub stars"></a>
  <a href="https://github.com/jzr-supove/cheapgen/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-FF7A1A" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-22%2B-FF7A1A" alt="Node.js 22 or newer">
  <img src="https://img.shields.io/badge/dependencies-0-FF7A1A" alt="No dependencies">
</p>

Several API providers sell the same AI video and image models at different prices. `cheapgen`
prices your request on each provider you have a key for and sends it to the cheapest one.

<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/quote.svg" alt="cheapgen quote seedance-2.5 at 720p for 5 seconds lists every provider, cheapest first, and marks the one a run would use" width="100%">
</p>

Same model, same request, seven prices. Which provider is cheapest depends on the model and the
resolution, so cheapgen checks every time.

It works with [Kie](https://kie.ai), [Replicate](https://replicate.com),
[WaveSpeed](https://wavespeed.ai), [fal](https://fal.ai), the [Higgsfield](https://higgsfield.ai) API,
[OpenRouter](https://openrouter.ai) and the [Krea](https://www.krea.ai) API, from the command line or from a coding agent such as
Claude Code, Codex, GitHub Copilot or Cursor.

> **Early version.** Not every feature has been run for real on every provider yet. See
> [what has been tried](#what-has-been-tried).

## Project status

- **Released often.** cheapgen has been on npm since November 2026. See the
  [releases](https://github.com/jzr-supove/cheapgen/releases) and the
  [npm page](https://www.npmjs.com/package/cheapgen), which shows weekly downloads.
- **Prices checked daily.** An [automated job](https://github.com/jzr-supove/cheapgen/actions/workflows/price-refresh.yml)
  compares the price table with every provider except OpenRouter and Krea, and updates it.
- **Listed in** [awesome-higgsfield](https://github.com/reopt-ai/awesome-higgsfield), a list of
  Higgsfield tools.

Using cheapgen? [Open an issue](https://github.com/jzr-supove/cheapgen/issues/new) and say what for.
Results from providers [not tried yet](#what-has-been-tried) help most.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/routing.svg" alt="Your request is priced on every provider and sent to the cheapest. If that provider refuses it, the next cheapest is tried. If it is unclear whether a job was created, cheapgen stops." width="100%">
</p>

## Installation

You need [Node.js](https://nodejs.org) 22 or newer. There are no other dependencies.

```sh
npm install -g cheapgen

# Add a key from at least one provider: kie, replicate, wavespeed, fal, higgsfield, openrouter or krea
cheapgen config set-key kie
```

`set-key` asks for the key and hides what you type. Environment variables work too. A Higgsfield
key has two parts. [Providers and keys](https://github.com/jzr-supove/cheapgen/blob/main/docs/providers.md)
has the details.

cheapgen tells you when a new version is out. Install it with `cheapgen update`.

## Use with AI agents

A coding agent can quote and run generations for you. It quotes first and asks before spending
anything.

```sh
# The skill, for the agents on your computer
cheapgen skill install

# Or the plugin for Claude Code, inside a session (no install needed)
/plugin marketplace add jzr-supove/cheapgen
/plugin install cheapgen@cheapgen
```

There are plugins for Codex, GitHub Copilot, Cursor, Antigravity and Gemini CLI too, and an MCP
server (`cheapgen mcp`) for apps that use MCP tools.
[Use with AI agents](https://github.com/jzr-supove/cheapgen/blob/main/docs/agents.md) covers all
three.

## Usage

```sh
# What would it cost, and where? Sends nothing to generate.
cheapgen quote seedance-2.0-mini --res 480p --duration 4

# Generate, wait, and save the result to ./cheapgen-out
cheapgen run seedance-2.0-mini --prompt "a paper boat on a pond" --res 480p --duration 4 --wait
```

## Who is cheapest

Each model and option on each provider, cheapest highlighted. No provider is cheapest for
everything, so connecting more than one pays off.

<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/cheapest-video.svg" alt="Price of a 5-second clip for each Seedance video model and resolution on each provider, cheapest highlighted" width="100%">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/cheapest-images.svg" alt="Price of one image for each image model and size on each provider, cheapest highlighted" width="100%">
</p>

- **Kept current.** These come from cheapgen's price table, which is checked against the
  providers each day (OpenRouter and Krea not yet: their prices were set by hand). The images are redrawn whenever a price changes.
- **Your price may differ.** Some providers give account discounts, and inputs such as a first
  frame or reference images change some prices. `cheapgen quote` prices your exact request.

## What it can do

Start from `cheapgen run <model> --prompt "..."` and add:

| To make | Add | Guide |
|---|---|---|
| An image or a video from text | nothing | [Commands](https://github.com/jzr-supove/cheapgen/blob/main/docs/commands.md) |
| An edited image, or several combined | `--image photo.png`, repeated to combine | [Editing images](https://github.com/jzr-supove/cheapgen/blob/main/docs/image-editing.md) |
| A video that starts from an image | `--image boat.png` | [Video inputs](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md) |
| A video between two frames | `--image day.png --last-image night.png` | [Video inputs](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md) |
| A video from reference images and audio | `--ref-image hero.png --ref-audio voice.wav` | [Video inputs](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md) |
| A video from a reference video | `--ref-video dance.mp4` | [Video inputs](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md) |
| An edited video, or a longer one | `--edit-video drive.mp4`, or `--extend-video drive.mp4 --duration 5` | [Video inputs](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md) |
| A cheap 480p draft to finish at 1080p or 4k | `--draft`, then `cheapgen finish <job>` | [Drafts](https://github.com/jzr-supove/cheapgen/blob/main/docs/drafts.md) |

<p align="center">
  <img src="https://raw.githubusercontent.com/jzr-supove/cheapgen/main/docs/images/video-inputs.svg" alt="Three ways to steer a video: a first frame, a first and a last frame, or reference images and audio" width="100%">
</p>

- **Local files or URLs.** A local file is uploaded to the provider that runs the job, and to no
  other.
- **Start now, collect later.** Without `--wait`, `run` prints a job id. `cheapgen wait <job>`
  collects the result.
- **See before you send.** `--dry-run` shows the exact request and the estimate, and sends
  nothing.

`cheapgen --help` lists every option. Add `--json` to any command for scripts.

## Models

| Video model | Resolutions | Kie | Replicate | WaveSpeed | fal | Higgsfield | OpenRouter | Krea |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `seedance-2.0-mini` | 480p, 720p | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ |
| `seedance-2.0-fast` | 480p, 720p | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ |
| `seedance-2.0` | 480p, 720p, 1080p, 4k | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `seedance-2.5-flash` | 480p, 720p | ✓ | | ✓ | ✓ | | ✓ | ✓ |
| `seedance-2.5` | 480p, 720p, 1080p, 4k | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `seedance-2.6-flash` | 720p, 1080p | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ |
| `seedance-2.6` | 720p, 1080p, 4k | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ |
| `magi-2` | 1080p | ✓ | | ✓ | ✓ | ✓ | | ✓ |

Not every provider sells every resolution of a model; `cheapgen quote` shows who does. OpenRouter
and Krea sell no image model cheaper than Kie, so neither is used for images.

| Image model | Sizes | Kie | Replicate | WaveSpeed | fal | Higgsfield |
|---|---|:-:|:-:|:-:|:-:|:-:|
| `seedream-5.5` | 1K, 1.5K, 2K | ✓ | | ✓ | ✓ | |
| `seedream-5-pro` | 1K, 2K | ✓ | ✓ | ✓ | ✓ | ✓ |
| `seedream-5-lite` | 2K, 3K, 4K | ✓ | ✓ | ✓ | ✓ | |
| `seedream-5-flash` | 1K, 1.5K, 2K | ✓ | | ✓ | ✓ | |
| `nano-banana-3` | 1K, 2K, 4K, 8K | ✓ | ✓ | ✓ | ✓ | |
| `nano-banana-2.1` | 1K, 2K, 4K | ✓ | ✓ | ✓ | ✓ | |
| `nano-banana-pro` | 1K, 2K, 4K | ✓ | ✓ | ✓ | ✓ | |
| `flux-2-pro` | 1K, 2K | ✓ | ✓ | ✓ | ✓ | |

`cheapgen models` shows the same list, with the providers you have a key for marked.

- **4K video** (`--res 4k`) is the dearest option; [Who is cheapest](#who-is-cheapest) has today's
  prices. The file is 10-bit H.265/HEVC, which some players can't open; VLC and mpv can.
- **Upscaled 1080p and 4K.** WaveSpeed also sells these for the mini, fast and flash models,
  upscaled from 720p. They are off by default; see
  [Configuration](https://github.com/jzr-supove/cheapgen/blob/main/docs/configuration.md#upscaled-resolutions).

## Spending safely

- **Cost limit.** A run that costs more than $1, or whose price is unknown, stops until you
  confirm it. Change the limit with `cheapgen config set maxCostPerRun 0.5`, or for one run with
  `--max-cost`. `--yes` starts a run even if it is over the limit.
- **No double billing.** If a provider clearly rejects a request, cheapgen tries the next cheapest
  one. If it can't tell whether the job was created, it stops and says so (exit code 5) instead of
  risking a second charge.
- **Balances.** Providers whose reported balance can't cover the request are skipped. Replicate,
  Higgsfield and Krea have no balance API, so a request they can't cover is only refused when it
  is sent.
- **Spend log.** `cheapgen spend` summarizes your runs. The log stays on your computer and never
  contains prompts or keys.

Every price is an estimate and is shown with its source and date. Kie, WaveSpeed, fal,
Higgsfield and OpenRouter prices are read live when possible. Otherwise cheapgen uses its price table, which is
checked against the providers' live prices daily and downloaded at most once a day, so you get
current prices without upgrading
([turn it off](https://github.com/jzr-supove/cheapgen/blob/main/docs/configuration.md#price-updates)).
Your provider's bill is authoritative.

## What has been tried

Real runs so far, as of 2026-12-05:

| | Kie | Replicate | WaveSpeed | fal | Higgsfield | OpenRouter | Krea |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Image | ✓ | ✓ | ✓ | not yet | ✓ | | |
| Image edit | ✓ | ✓ | ✓ | not yet | ✓ | | |
| Text-to-video | ✓ | ✓ | ✓ | not yet | not yet | not yet | not yet |
| Image-to-video | ✓ | ✓ | ✓ | not yet | not yet | not yet | not yet |
| First and last frame | ✓ | ✓ | ✓ | not yet | ✓ | not yet | not yet |
| Reference images and audio | ✓ | refused | ✓ | not yet | ✓ | not yet | not yet |

fal has been tried for prices, balance and errors; its generation requests were built from its
docs. OpenRouter and Krea haven't been run with a real key yet: everything they do was built from
their docs. The Kie video runs were made before 2026-12-19, when Seedance first left Kie's website;
none has been made since. Seedance 2.6, Seedance 2.6 Flash, MAGI-2, Nano Banana 3 and
Seedream 5 Flash haven't been run on any provider. On Replicate the reference request was accepted,
but the model refused the result.
[Providers and keys](https://github.com/jzr-supove/cheapgen/blob/main/docs/providers.md#what-has-been-tried-with-real-runs)
has the full notes.

## Guides

- [Providers and keys](https://github.com/jzr-supove/cheapgen/blob/main/docs/providers.md): keys, prices, balances, what has been tried
- [Commands](https://github.com/jzr-supove/cheapgen/blob/main/docs/commands.md): every command and option, exit codes
- [Editing images](https://github.com/jzr-supove/cheapgen/blob/main/docs/image-editing.md): edit one picture or combine several
- [Video from frames and references](https://github.com/jzr-supove/cheapgen/blob/main/docs/video-inputs.md): first frame, last frame, reference images and audio
- [Drafts](https://github.com/jzr-supove/cheapgen/blob/main/docs/drafts.md): a cheap 480p preview, finished at 1080p or 4k
- [Configuration](https://github.com/jzr-supove/cheapgen/blob/main/docs/configuration.md): every setting
- [Use with AI agents](https://github.com/jzr-supove/cheapgen/blob/main/docs/agents.md): the skill, the plugins and the MCP server

## Development

```sh
npm test
node scripts/readme-images.js   # redraw the price images after editing data/prices.json
```

Tests make no network calls and spend no credits.
[Contributing](https://github.com/jzr-supove/cheapgen/blob/main/CONTRIBUTING.md) covers reporting
problems, changing prices and adding a provider.

## License

[MIT](https://github.com/jzr-supove/cheapgen/blob/main/LICENSE). cheapgen is not affiliated with
Kie, Replicate, WaveSpeed, fal, Higgsfield, OpenRouter or Krea.
