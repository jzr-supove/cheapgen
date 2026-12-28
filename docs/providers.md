# Providers and keys

cheapgen works with seven providers. You need a key from at least one; the more you connect, the
more often it finds a cheaper price.

[Back to the README](../README.md)

| Provider | Name in commands | Environment variable | Live prices | Reports a balance |
|---|---|---|---|---|
| [Kie](https://kie.ai) | `kie` | `KIE_API_KEY` | yes | yes |
| [Replicate](https://replicate.com) | `replicate` | `REPLICATE_API_TOKEN` | no | no |
| [WaveSpeed](https://wavespeed.ai) | `wavespeed` | `WAVESPEED_API_KEY` | yes | yes |
| [fal](https://fal.ai) | `fal` | `FAL_KEY` | for some models | yes |
| [Higgsfield](https://higgsfield.ai) | `higgsfield` | `HIGGSFIELD_API_KEY` | yes | no |
| [OpenRouter](https://openrouter.ai) | `openrouter` | `OPENROUTER_API_KEY` | yes | yes |
| [Krea](https://www.krea.ai) | `krea` | `KREA_API_KEY` | no | no |

Not every provider has every model. The [models table](../README.md#models) shows who offers
what, and `cheapgen models` shows it for your own keys.

## Store a key

This asks for the key and hides what you type:

```sh
cheapgen config set-key kie
```

The key is stored as plain text in `~/.cheapgen/config.json`, readable only by you on macOS and
Linux. Windows can't restrict the file the same way, so on Windows consider an environment
variable instead.

Environment variables win over stored keys.

```sh
cheapgen config list          # keys (last 4 characters only) and settings
cheapgen config get-key kie   # is this key set, and where does it come from?
cheapgen providers            # connected providers and their balances
```

cheapgen never prints a whole key, and the spend log never contains one.

## Higgsfield keys

- **Format.** A Higgsfield key is two values, the key id and the secret, joined by a colon:
  `KEY_ID:KEY_SECRET`. Give it in that form to `cheapgen config set-key higgsfield` or in
  `HIGGSFIELD_API_KEY`. The two variables Higgsfield's own docs use, `HF_API_KEY_ID` and
  `HF_API_KEY_SECRET`, work as well.
- **Where to get one.** Create it at [console.higgsfield.ai](https://console.higgsfield.ai). The
  secret is shown once.
- **API balance, not a subscription.** cheapgen uses the Higgsfield API, which has its own
  balance. A higgsfield.ai subscription and its plan credits are a separate product and don't
  pay for these requests.

## OpenRouter and Krea

Both sell the Seedance video models at ByteDance's own list price; Krea also sells MAGI-2. Neither
is used for images.

- **OpenRouter.**
  - **Key:** create one at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys).
    Credits are prepaid.
  - **Prices:** read live from OpenRouter's public model list.
  - **Balance:** read from OpenRouter's credits endpoint. Some organization keys can't read it, so
    the balance shows as unknown.
  - **What it can't do:**
    - It has no upload. A local image is sent inside the request, but a local video or audio file
      can't be, so those jobs go to another provider; an https URL works.
    - It sells Seedance 2.5 up to 1080p (2.6 up to 4k, 2.6 Flash up to 1080p). cheapgen doesn't
      edit or extend videos there, and it can't cancel a job.
  - **Charges:** `cheapgen spend` shows what OpenRouter reports it charged.
- **Krea.**
  - **Balance:** the API has its own balance, separate from a krea.ai subscription. Top it up
    ($5 minimum) at [krea.ai/app/api/billing](https://www.krea.ai/app/api/billing).
  - **Key:** create one at [krea.ai/app/api/keys](https://www.krea.ai/app/api/keys).
  - **Access:** Krea says API access must be enabled on the workspace.
  - **No balance or price API:** an empty balance shows up as a refusal when a job is sent.
    Prices come from cheapgen's table.
  - **Prompt and audio:** Krea's own prompt enhancement is turned off. Its Seedance 2.0, 2.0 Fast
    and Mini always add audio, so `--no-audio` skips them.
  - **No edit or extend.** With reference videos, Seedance 2.5, 2.6 and their Flash versions may
    treat a prompt that reads like an edit as one. The length and shape then come from the input
    video, and the estimate can be off.
  - **First frame:** Krea can't make the video follow the first image's shape. Without
    `--aspect`, image-to-video jobs go to another provider; with it, Krea is quoted too.
  - **Cancelling and billing:** `cheapgen cancel` stops an unfinished Krea job. A job that is
    almost done may still finish, and then it is billed. Krea doesn't bill failed or cancelled
    jobs.

## Prices and charges

Every price is an estimate and is shown with its source and date.

- **Live prices.** Kie, WaveSpeed, fal, Higgsfield and OpenRouter prices are read live when possible.
- **The price table.** When there is no live price, cheapgen uses its price table,
  `data/prices.json`. Each price has a source link and the date it was last set. `cheapgen prices`
  shows how old they are.
- **Daily updates.** The table is checked against the providers' live prices each day, Replicate
  included, and cheapgen downloads the latest copy at most once a day. OpenRouter and Krea aren't
  in the daily check yet; their prices in the table were set by hand. Neither are Kie's Seedance
  prices while Kie leaves them off its public list (see
  [below](#what-has-been-tried-with-real-runs)). See
  [Price updates](configuration.md#price-updates), including how to turn it off.
- **Sales.** When a provider says when a sale ends, the table has the end date and the regular price
  too. `cheapgen quote` shows `sale until <date>` next to a sale price, and cheapgen goes back to the
  regular price by itself when the sale is over.
- **Balances.** A provider whose reported balance can't cover a request is skipped. Replicate,
  Higgsfield and Krea don't report a balance, so a request they can't cover is only refused when
  it is sent.
- **What you were charged.** `cheapgen spend` shows the real charge where the provider reports it
  (Kie and OpenRouter), $0 for failed Replicate and Krea jobs, which those providers don't bill,
  and otherwise the estimate.

Your provider's bill is authoritative.

## What has been tried with real runs

cheapgen is an early version. This is what has been run for real, as of 2026-12-05:

| | Kie | Replicate | WaveSpeed | fal | Higgsfield | OpenRouter | Krea |
|---|---|---|---|---|---|---|---|
| Image | ✓ | ✓ | ✓ | not yet | ✓ | | |
| Image edit | ✓ | ✓ | ✓ | not yet | ✓ | | |
| Text-to-video | ✓ | ✓ | ✓ | not yet | not yet | not yet | not yet |
| Image-to-video | ✓ | ✓ | ✓ | not yet | not yet | not yet | not yet |
| First and last frame | ✓ | ✓ | ✓ | not yet | ✓ | not yet | not yet |
| Reference images and audio | ✓ | refused | ✓ | not yet | ✓ | not yet | not yet |

- **One model each.** An image and an image edit were tried on one model per provider, not on
  every model.
- **Replicate references.** Replicate accepted the request, but the model refused the result, so
  no reference video has been made there yet.
- **Last frame.** All four providers accept it. How closely each provider's video ends on it
  hasn't been measured.
- **Kie video.** The ticks in the table are from before 2026-12-19, when Seedance first left Kie's
  website for a few days. Since then, reference-to-video has worked there with Seedance 2.0 Mini and
  2.5, last on 2026-12-25. Edit and extend on Kie were built from its docs.
- **Seedance isn't on Kie's website.** Since 2026-12-25 its model pages and public price list leave
  Seedance out, but Kie's support says the API still sells it. Their API reference of that date has the
  endpoint, model names and prices that cheapgen uses. Price source links to those pages don't open.
- **Seedance 2.6, Nano Banana 3 and Seedream 5 Flash** haven't been run on any provider. They were
  added from the providers' docs on 2026-12-22.
- **Seedance 2.6 Flash and MAGI-2** haven't been run on any provider either. They were added from
  the providers' docs on 2026-12-24.
- **Drafts** (Seedance 2.5) have been made only on Kie. No provider has finished one yet: Kie accepted
  three finishing jobs on 2026-12-28, but failed each with "Internal Error" and charged nothing. The
  rest was built from the providers' docs on 2026-12-22.
- **OpenRouter and Krea** have not been run with a real key. Their requests, prices and
  answers were built from their docs on 2026-12-21; the first real runs may turn up differences.
- **fal** has been tried only for prices, balance and errors. Its generation requests were built
  from its docs and haven't been sent for real.
- **The MCP server and the plugins** are checked by tests and, for Claude Code and Codex, by the
  apps' own plugin tools, but haven't yet been used in every app.

cheapgen is not affiliated with Kie, Replicate, WaveSpeed, fal, Higgsfield, OpenRouter or Krea.
