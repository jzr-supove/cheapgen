# Contributing to cheapgen

Bug reports, price corrections, fixes and new models are welcome. Open an issue before you write a
new provider or change how something behaves, so we can agree on it first.

## Report a problem

- **A wrong price.** Give the provider, the model and options, the price cheapgen showed and the
  price you were billed or can link to. `cheapgen quote <model> --json` has the details.
- **A failed run.** Give the command, the error and the output of `cheapgen --version`.
  `--dry-run` shows the request without sending it.
- **A provider that hasn't been tried.** The README lists
  [what has been tried](README.md#what-has-been-tried). If you have run something marked
  "not yet", say what you ran and whether it worked.

Never post an API key. Check logs and screenshots for one before you share them.

## Set up

You need [Node.js](https://nodejs.org) 22 or newer. There is nothing to install.

```sh
git clone https://github.com/jzr-supove/cheapgen.git
cd cheapgen
node bin/cheapgen.js --help
npm test
```

The tests make no network calls, need no keys and spend no credits. CI runs them on Node.js 22 and
24. To run one file: `node --test test/quote.test.js`.

## How the code is laid out

- `src/cli/`: the commands and their output. `src/mcp/`: the MCP server.
- `src/request.js`: turns options into a checked request.
- `src/router.js`: picks the cheapest provider and decides when to try the next one.
- `src/providers/`: one adapter per provider, with shared helpers in `common.js`.
- `src/pricing/`: price formulas, live prices and the price table.
- `data/models.json`: what each model can do and which providers sell it. `data/prices.json`: the
  price table.
- `skills/`: the skill that coding agents read.

## Rules to keep

- **Never risk a second charge.** An adapter throws `SubmitRejected` only when the provider
  definitely did not create a job; cheapgen then tries the next provider. In any other case it
  throws `SubmitUnknown`, and cheapgen stops. If you aren't sure, use `SubmitUnknown`.
- **Keep keys and prompts private.** Neither may appear in the spend log, and keys may not appear in
  errors or other output.
- **No dependencies.** cheapgen uses only what Node.js includes.

## Change a price

Edit the entry in `data/prices.json`, set `verifiedOn` to the day you checked it and `sourceUrl` to
the page that shows it. Then redraw the README's price images:

```sh
node scripts/readme-images.js
```

A daily job checks most prices, so look at the current file on `main` first. Installed copies of
cheapgen download this file from `main`, so a mistake here reaches users without a release.

## Add a provider

Open an issue first. It should say who runs the models, who receives prompts and files, how failed
jobs are billed, and where the API and its prices are documented. If you work for the provider, say so.

Once we agree, [the change that added OpenRouter and Krea](https://github.com/jzr-supove/cheapgen/pull/5)
shows every file involved. The main ones are:

1. The adapter in `src/providers/<id>.js`, registered in `src/providers/index.js`.
2. Its id and key variable in `src/config.js`.
3. Its models in `data/models.json` and prices in `data/prices.json`.
4. Responses in `test/fixtures/<id>/`, and tests. Mark each fixture `_recorded` (a real response, with
   account details replaced) or `_synthetic` (built from the docs).
   [The fixtures guide](test/fixtures/README.md) explains both.
5. `README.md`, `docs/providers.md` and the skill. Mark anything you haven't run for real as
   "not yet".

## Pull requests

- Keep each one to a single fix, model or provider.
- Add tests for what you change. A test for a bug fix should fail without the fix.
- Run `npm test` before you open it.
- Say what you ran against a real provider, and what you only tested with fixtures.
- Start the commit subject with a verb, as in "Add MAGI-2".

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
