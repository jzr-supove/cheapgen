# Commands

Every command, its options and the exit codes. `cheapgen --help` prints a short version of this
page. Add `--json` to any command for scripts.

[Back to the README](../README.md)

| Command | What it does |
|---|---|
| `cheapgen providers` | Lists the providers, which have a key, and their balances |
| `cheapgen models [--search TEXT]` | Lists the models, their resolutions or sizes, and who offers them |
| `cheapgen quote <model> [parameters]` | Prices a request on every provider. Sends nothing to generate |
| `cheapgen run <model> --prompt TEXT [parameters] [options]` | Sends the request to the cheapest provider |
| `cheapgen finish <job> [--res 1080p\|4k] [options]` | Turns a finished draft into a full-quality video, see [Drafts](drafts.md) |
| `cheapgen status <job>` | Checks a job |
| `cheapgen wait <job>` | Waits for a job, then downloads the result |
| `cheapgen cancel <job>` | Stops a job: on Replicate, fal and Krea, or on Higgsfield while it is queued |
| `cheapgen spend [--since DATE]` | Summarizes your runs from the local spend log |
| `cheapgen prices [model] [--check]` | Shows the bundled prices and how old they are |
| `cheapgen config ...` | Keys and settings, see [below](#keys-and-settings) |
| `cheapgen skill ...` | Adds the agent skill, see [Use with AI agents](agents.md) |
| `cheapgen mcp` | Runs the MCP server, see [Use with AI agents](agents.md) |
| `cheapgen update` | Installs the latest version with npm, see [below](#update-cheapgen) |

## Quote, then run

```sh
# What would it cost, and where? Sends nothing to generate.
cheapgen quote seedance-2.0 --res 720p --duration 5

# See the exact request without sending it.
cheapgen run seedance-2.0 --prompt "a paper boat on a pond" --dry-run

# Generate, wait, and save the result to ./cheapgen-out
cheapgen run seedance-2.0 --prompt "a paper boat on a pond" --wait
```

A quote lists every provider that offers the model, cheapest first, with where each price comes
from and its date. Providers that can't take the request are listed with the reason.

## Start now, collect later

Without `--wait`, `run` prints a job id and returns at once. A job id is the provider and the
provider's own id, such as `kie:task_123`.

```sh
cheapgen run seedance-2.0-fast --prompt "a lighthouse at night"
cheapgen status kie:task_123
cheapgen wait kie:task_123
cheapgen cancel fal:9f3c...
```

## Parameters

These describe what to generate. `quote` and `run` take the same ones.

| Parameter | Meaning | Default |
|---|---|---|
| `--prompt TEXT` | What to generate | |
| `--res 480p\|720p\|1080p\|4k` | Video resolution | `720p`, or `1080p` for `magi-2` |
| `--duration SECONDS` | Video length | `5` |
| `--size 1K\|2K\|4K\|...` | Image size | `1K`, or the model's smallest |
| `--aspect 16:9\|9:16\|1:1\|...` | Shape. `auto` follows the first input image | `16:9`, or `auto` when editing an image |
| `--audio`, `--no-audio` | Video sound | on |
| `--image FILE\|URL` | Video: the first frame. Image: a picture to edit; repeat it to combine several | |
| `--last-image FILE\|URL` | Video: the last frame, together with `--image` | |
| `--ref-image FILE\|URL` | Video: a reference image; repeat it | |
| `--ref-audio FILE\|URL` | Video: reference audio; repeat it | |
| `--ref-video FILE\|URL` | Video: a reference video; repeat it | |
| `--edit-video FILE\|URL` | Video: a video to edit | |
| `--extend-video FILE\|URL` | Video: a video to extend by `--duration` seconds | |
| `--input-seconds SECONDS` | The total length of input videos given as URLs, for the price | |
| `--draft` | Video: a 480p draft that `cheapgen finish` can turn into 1080p or 4k (`seedance-2.5`), see [Drafts](drafts.md) | off |
| `--seed N` | A seed (0 to 2147483647), to repeat a result. Only providers that take one are used | |
| `--allow-auto-duration` | Allows `--duration auto`, where the provider picks the length. The price then assumes the longest video | off |

Input files are covered in [Editing images](image-editing.md) and
[Video from frames, references and other videos](video-inputs.md).

## Run options

`finish` takes the same options except `--provider` and `--exclude`.

| Option | Meaning |
|---|---|
| `--provider ID` | Use this provider only |
| `--exclude ID` | Skip a provider for this run |
| `--max-cost USD` | Cost limit for this run |
| `--yes` | Start even if the run is over the limit |
| `--dry-run` | Show the request and the estimate, send nothing |
| `--wait` | Wait for the result |
| `--timeout SECONDS` | How long to wait |
| `--download DIR` | Where to save results. The default is `./cheapgen-out` |
| `--no-download` | Don't save the result |
| `--json` | Machine-readable output |

## Prices

```sh
cheapgen prices                    # every price in the table and the date it was checked
cheapgen prices seedance-2.0       # one model
cheapgen prices --check            # compare the table with the providers' live prices
```

`--check` only looks prices up. It spends no credits. It reports each price as the same, changed,
missing, unavailable or unchecked. Replicate prices are read from its model pages. Prices billed
by a formula, such as FLUX 2 Pro's per megapixel, stay unchecked.

A sale price with a known end shows `sale until <date>` here and in `cheapgen quote`. In `quote --json`
it is `sale: { endsAt, regularUsd }`, where `regularUsd` is what the request costs after the sale.

The table includes the [daily price updates](configuration.md#price-updates) unless they are
turned off.

## Spend

```sh
cheapgen spend
cheapgen spend --since 2026-12-01
```

The spend log stays on your computer and never contains prompts or keys. It shows the real charge
where the provider reports it, and otherwise the estimate.

## Keys and settings

| Command | What it does |
|---|---|
| `cheapgen config set-key <provider>` | Stores a key. It asks for it and hides what you type |
| `cheapgen config get-key <provider>` | Shows whether a key is set, and its last 4 characters |
| `cheapgen config list` | Lists keys (last 4 characters only) and settings |
| `cheapgen config show` | Prints the settings in use, without keys |
| `cheapgen config path` | Prints where the config files are |
| `cheapgen config set <key> <value>` | Changes one setting |

See [Providers and keys](providers.md) and [Configuration](configuration.md).

## Update cheapgen

```sh
cheapgen update
```

This installs the latest version and refreshes the cheapgen skill in your agents' folders, where
you have installed it. It works for a copy installed with `npm install -g cheapgen`; update any
other copy the way you installed it. Skills in project folders stay as they are.

When a new version is out, cheapgen says so once a day, on stderr:
`cheapgen 0.7.1 is available (you have 0.7.0). Run: cheapgen update`. It never installs one by
itself. To turn the check off, see [Settings](configuration.md#new-versions).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | Unexpected error, or `cheapgen update` failed |
| 2 | Bad arguments or configuration, or a copy that `cheapgen update` can't update |
| 3 | No provider can take the request |
| 4 | Needs confirmation: over the cost limit, or the price is unknown |
| 5 | Unknown outcome: a job may exist. Check the provider before trying again |
| 6 | The job failed |
| 7 | Timed out waiting; the job may still finish |
