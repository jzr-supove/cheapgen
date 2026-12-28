---
name: cheapgen
description: Generate AI videos (Seedance 2.0 / 2.5 / 2.6, MAGI-2) and images (Seedream 5, Nano Banana, FLUX 2 Pro) through the cheapest provider the user has a key for (Kie, Replicate, WaveSpeed, fal, Higgsfield, OpenRouter, Krea), using the cheapgen CLI. Use when the user asks to make, generate or price a video or image with one of these models, or asks what a generation would cost.
---

# cheapgen

`cheapgen` is a CLI that prices a request on every provider and sends it to the cheapest
connected one. Every real run spends the user's money, so follow these rules exactly.

If the `cheapgen` command isn't found (for example when it came with a plugin), run it as
`npx -y cheapgen@latest` with the same arguments. If cheapgen's MCP tools are available (`quote`,
`run`, `wait_job` and others), you can use them instead; the same rules apply.

## Rules

1. **Quote before every run.** Run `cheapgen quote <model> [params] --json` and tell the user
   the provider `run` would use (`chosen`), its price (`usd`) and where the price came from
   (`source`: live, cache or bundled, with `verifiedOn`; `sale` when it is a sale price, with its end). Mention any `warnings`.
2. **Get a yes before spending.** Start a run only after the user agrees to that price. Ask
   again if the request changes. If a price is unknown (`usd: null`) or above the cost limit,
   say so and offer a cheaper option: a cheaper model (`seedance-2.0-mini` or
   `seedance-2.0-fast` for video), 480p, or a shorter duration.
3. **Never pass `--yes` or raise `--max-cost` on your own.** Use them only when the user has
   agreed to that specific price for that specific run.
4. **Exit code 5 means the job may exist and may be billed.** Never resubmit, and never try
   another provider. Tell the user to check that provider's dashboard and let them decide.
5. **Keys are the user's.** Never ask for a key in the chat, and never put one in a command.
   If no provider is connected (exit 3, `no_keys`), tell the user to set `KIE_API_KEY`,
   `REPLICATE_API_TOKEN`, `WAVESPEED_API_KEY`, `FAL_KEY`, `HIGGSFIELD_API_KEY`,
   `OPENROUTER_API_KEY` or `KREA_API_KEY`, or to run
   `cheapgen config set-key <provider>` themselves in a terminal (it asks for
   the key and hides it). A Higgsfield key has the form `KEY_ID:KEY_SECRET` and is for the
   Higgsfield API, which has its own balance; a higgsfield.ai subscription doesn't pay for it.
6. **Don't change the user's config** (`cheapgen config set ...`) unless they ask.
7. **Don't update cheapgen on your own.** If it says a new version is available, tell the user, and
   run `cheapgen update` only when they ask.

## Models

Video: `seedance-2.0-mini` (cheapest), `seedance-2.0-fast`, `seedance-2.0`,
`seedance-2.5-flash`, `seedance-2.5`, `seedance-2.6-flash` (720p and 1080p only),
`seedance-2.6` (newest; no 480p), `magi-2` (Sand AI; 1080p only, at a low price for 1080p; no edit
or extend).
Image: `seedream-5.5`, `seedream-5-pro`, `seedream-5-lite`, `seedream-5-flash`,
`nano-banana-3` (up to 8K), `nano-banana-2.1`, `nano-banana-pro`, `flux-2-pro`.
`cheapgen models` lists them with their resolutions or sizes and providers.

## Parameters

- `--prompt TEXT`: what to generate. Quote it for the shell; prefer single quotes.
- `--image FILE|URL`: on a video model, the first frame, which makes it image-to-video (one
  only). On an image model, an image to edit; repeat it to combine several, in the order given.
  PNG, JPEG or WebP, up to 30 MB each. Local files are uploaded to the provider that runs the job,
  so tell the user before sending a file they haven't asked you to send.
- `--last-image FILE|URL`: video only, with `--image`: the last frame. The video runs from the
  first frame to the last.
- `--ref-image FILE|URL`, `--ref-video FILE|URL` and `--ref-audio FILE|URL`: video only, each
  repeatable: reference images (a character, product or style), reference videos (motion, a
  camera move) and reference audio (a voice or music), which makes it reference-to-video. They
  can't be combined with `--image` or `--last-image`.
  - Name them in the prompt by position: `@image1` is the first `--ref-image`, `@video1` the
    first `--ref-video`, `@audio1` the first `--ref-audio`. cheapgen rewrites the names for the
    provider that gets the job. No provider documents such names for `magi-2`: write "the first
    reference image" there.
  - Reference videos: MP4 or MOV, at least 2 seconds each, at most 15 seconds in total on the
    2.0 models (3 videos) or 30 on the other models (10 videos; 5 on
    `seedance-2.5-flash`, `seedance-2.6-flash` and `magi-2`).
- `--edit-video FILE|URL`: video only: a video to change, keeping its length and shape (no
  `--duration` or `--aspect`). 2 to 15 seconds on the 2.0 models, 4 to 30 on the 2.5
  and 2.6 models.
- `--extend-video FILE|URL`: video only: a video to continue; `--duration` is the length of the
  new part. Neither edit nor extend combines with other inputs.
- `--draft`: `seedance-2.5` only, always 480p: a draft that the same provider can later turn into the
  same shot at 1080p or 4k. See [Drafts](#drafts).
- `--seed N`: a seed, to repeat a result. Only providers that take a seed for the model are
  used: Replicate, OpenRouter and Krea for Seedance, fal for Seedance 2.5 and 2.6 with references,
  every provider for MAGI-2, Replicate, WaveSpeed and fal for FLUX 2 Pro, fal for Nano Banana. It
  can rule out the cheapest provider; check the quote.
- `--input-seconds SECONDS`: the total length of input videos given as URLs (at least 2 seconds
  for each reference video). An input video changes the price on most providers; without it those
  providers show "price unknown" and a run on one of them needs `--yes`. A local video's length is
  read from the file.
  - Limits: 9 images and 3 audio files on the `seedance-2.0` models, 30 and 10 on
    `seedance-2.5` and `seedance-2.6`, 10 and 5 on `seedance-2.5-flash`,
    `seedance-2.6-flash` and `magi-2` (`cheapgen models --json` has them under `references`). Audio is
    WAV or MP3, at least 2 seconds, and at most 15 seconds in total on the 2.0 models or 30 on the
    others. The 2.0 models need at least one image with audio.
  - Frames and reference images are PNG, JPEG or WebP, up to 30 MB, 300 to 6000 pixels a side.
  - The model rejects reference images that show a real person's face. Tell the user before
    they pay for a run that is likely to be rejected.
  - A last frame or references don't change the price. If a provider's price for references is
    unknown (`usd: null`), rule 2 applies.
  - The quote lists providers that can't take the inputs under `unavailable`, with the reason
    (for example, reference audio with no image).
- Video: `--res 480p|720p|1080p|4k` (default 720p, or 1080p for `magi-2`; 4k only on
  `seedance-2.0`, `seedance-2.5` and `seedance-2.6`, as a 10-bit H.265/HEVC file that some players can't open), `--duration SECONDS` (default 5),
  `--aspect 16:9|9:16|1:1|4:3|3:4|21:9` (default 16:9), `--audio` / `--no-audio` (default on).
- 1080p and 4k on `seedance-2.0-mini`, `seedance-2.0-fast` and `seedance-2.5-flash` exist only as
  WaveSpeed's upscaled 720p, and only when the user has turned on the `allowVariants` setting.
  Without it they are a usage error that says so. Don't turn the setting on yourself (rule 6):
  tell the user what it means and let them decide. When it is on, the quote has
  `"variant": "wavespeed-upscaled"` and a warning; pass that on to the user.
- Image: `--size` (default 1K, or the model's smallest; `cheapgen models` lists each model's
  sizes, such as 1.5K or 3K), `--aspect`. With `--image` the result follows the first input's
  shape (`--aspect auto`, the default when editing); set a ratio to change it.
- Editing: input images can add to the price and providers differ in how many they take. The
  quote already includes this. In `--json` it lists providers that can't take the request under
  `unavailable` (`provider`, `reason`); if a reason says the provider needs `--aspect`, adding
  one brings it back.
- Don't use `--duration auto`: the cost is only known afterwards. If the user insists, it needs
  `--allow-auto-duration`, and the quote shows the maximum cost.

## Workflow

1. `cheapgen quote <model> [params] --json` (rule 1). Quote and run take the same parameters.
2. Optional: `cheapgen run <model> --prompt '...' [params] --dry-run --json` shows the exact
   request and estimate and sends nothing. Use it when the user wants to check first, or when
   `needsConfirmation` matters.
3. After the user agrees: `cheapgen run <model> --prompt '...' [params] --wait --json`.
   Results are saved to `./cheapgen-out` (or `--download DIR`). Report the `files` paths, the
   `job` id, and what it cost: `actualUsd` (the charge) if present, otherwise the estimate.
4. Long video jobs: run without `--wait`, tell the user the job id, and later run
   `cheapgen wait <job> --json`.

## Drafts

Offer a draft when the user wants 1080p or 4k from `seedance-2.5` and expects to try more than once.
A draft costs the same as any 480p video, and finishing it is billed on top at the full 1080p or 4k
price, so for a single try it costs more, not less. Say so.

1. `cheapgen quote seedance-2.5 [params] --draft --json`: `finishUsd` in each quote is the price of
   finishing there. Tell the user both prices.
2. After a yes: `cheapgen run seedance-2.5 --prompt '...' [params] --draft --wait --json`. Show the
   user the draft and give them the `job` id and `draft.finishBefore`, the time limit.
3. If they like it: `cheapgen finish <job> --res 1080p --dry-run --json` (or `4k`) for the price, and
   after another yes (rule 2) `cheapgen finish <job> --res 1080p --wait --json`. It takes no prompt,
   inputs or length: they come from the draft. To change any of them, make a new draft.
4. A warning that the draft was already finished means it would be billed again. Ask first.

## Exit codes

| Code | Meaning | What to do |
|---|---|---|
| 0 | Done | Report the result |
| 2 | Bad parameters | Fix them from the message, or ask the user |
| 3 | No provider can take it (no key, balance too low, all rejected, or not offered) | Explain the message; don't retry blindly |
| 4 | Needs confirmation (over the limit or unknown price) | Ask the user (rule 2) |
| 5 | Unknown outcome | Rule 4: stop, don't resubmit |
| 6 | The job failed | Report the error; ask before trying again |
| 7 | Timed out while waiting | The job may still finish: `cheapgen wait <job>` |
| 1 | Unexpected error | Report it |

With `--json`, errors are `{ "error": { code, message, provider, job } }` on stdout.

## Other commands

- `cheapgen providers`: which providers are connected, enabled, and their balances.
- `cheapgen spend [--since YYYY-MM-DD]`: what past runs cost (`charged` where the provider
  reports it, otherwise `estimate`; the provider's bill is authoritative).
- `cheapgen status <job>`: one status check without waiting.
- `cheapgen cancel <job>`: stops a job the user no longer wants. Replicate and fal stop it
  (a running job may still be charged for the time it ran); Higgsfield cancels it only while it
  is queued, and refunds it; Krea cancels any unfinished job and doesn't bill it; Kie, WaveSpeed
  and OpenRouter can't cancel. `outcome` is `cancelled`,
  `requested` or `too_late`. Cancel only a job the user asked to stop.

Prices are estimates. Say so when it matters, and never promise an exact charge.
