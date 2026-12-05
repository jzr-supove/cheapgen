# Configuration

Settings live in `~/.cheapgen/config.json`. A `.cheapgen.json` in the current folder overrides
them, so a project can have its own.

[Back to the README](../README.md)

```json
{
  "strategy": "cheapest",
  "prefer": ["kie", "replicate"],
  "maxCostPerRun": 1.0,
  "providers": { "fal": { "enabled": false } },
  "models": { "seedance-2.5": { "provider": "replicate" } }
}
```

Change one setting from the command line:

```sh
cheapgen config set maxCostPerRun 0.5
cheapgen config show    # the settings in use, without keys
cheapgen config path    # where the config files are
```

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `strategy` | `cheapest` | `cheapest` sends each run to the lowest price. `preferred` uses the first provider in `prefer` that supports the request |
| `prefer` | `[]` | Provider ids in the order you prefer them. With `cheapest`, it decides between equal prices |
| `maxCostPerRun` | `1.0` | In US dollars. A run that costs more, or whose price is unknown, stops until you confirm it |
| `providers.<id>.enabled` | `true` | Set `false` to turn a provider off without removing its key |
| `models.<id>.provider` | none | Always use one provider for a model |
| `allowVariants` | `false` | Allows WaveSpeed's upscaled 1080p and 4K, see below |
| `retryFailedJobs` | `false` | When a job fails on the provider's side and that provider doesn't charge for failed jobs, try the next cheapest provider |
| `showUnconnected` | `true` | Quotes also list providers you have no key for, marked `(not connected)`. Set `false` to hide them |

For one run, `--provider ID`, `--exclude ID` and `--max-cost USD` override the settings.

A setting cheapgen doesn't know is ignored with a warning.

## Upscaled resolutions

WaveSpeed also sells 1080p and 4K for `seedance-2.0-mini`, `seedance-2.0-fast` and
`seedance-2.5-flash`, upscaled from 720p. That isn't the output the other providers give for
these models, so it is off by default. To allow it:

```sh
cheapgen config set allowVariants true
```

Quotes then mark it `(upscaled 720p)`, and WaveSpeed is the only provider for those resolutions.

## Where keys come from

Keys are read from environment variables first, then from the config files. See
[Providers and keys](providers.md).

To use another config file in place of `~/.cheapgen/config.json`, set `CHEAPGEN_CONFIG` to its
path.
