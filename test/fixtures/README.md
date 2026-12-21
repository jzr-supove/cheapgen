# Test fixtures

- `data/`: small fixture catalog (models, prices, frame sizes) with made-up but realistic prices.
  Tests pass this directory as `io.dataDir`, so they don't break when the real `data/` changes.
- `prices-snapshot.json`: `data/prices.json` frozen at v0.2.0. `test/helpers/snapshot.js` puts it next to the real
  `models.json` and `frame-sizes.json` (`SNAPSHOT_DATA_DIR`, `snapshotCatalog`). Tests that assert a specific price,
  price ordering or `verifiedOn` use it, because a scheduled job rewrites the real `data/prices.json`. Don't edit it
  to follow price changes. OpenRouter and Krea came after the snapshot, so the helper takes them out of the snapshot
  catalog; their tests read the real `data/` files.
- `kie-seedance-providers.json`: Kie's Seedance blocks from `data/models.json` before Kie stopped selling Seedance
  (2026-12-19). `test/helpers/snapshot.js` adds them back to the snapshot catalog, to match the snapshot prices and
  keep the Kie video request code tested.
- `kie/`, `replicate/`, `wavespeed/`, `fal/`, `higgsfield/`, `openrouter/`, `krea/`: provider responses. Files with a `_recorded` field
  are real responses, with ids, URLs, balances and account details replaced where the field says
  so. Files with a `_synthetic` field were built from each provider's docs (the field names the page); replace them with recorded responses.
  Header values such as Higgsfield's `X-Correlation-ID` and `Retry-After` live in `test/helpers/providers.js`, not in the JSON.
  Every URL and field assumption lives in `test/helpers/providers.js` (routes) and these files.
- `data-live/`: tiny catalog for the Kie live-price and `prices --check` tests: Kie entries with
  `live.kieDescription`, one entry each for the other providers, one stale entry. Don't change
  the numbers without updating `test/kie-live-price.test.js` and `test/prices-check.test.js`.
- `kie/price-list-page.json`: one page of Kie's public price list, cut to a single row.
- `replicate/page-*.html`: cut-down Replicate model pages for the `prices --check` tests. Each keeps the real
  `"billingConfig": {...}` object inside a small HTML wrapper.
  `_recorded`: seedance-2.0-mini (all four tiers; one price description was edited to contain braces, an escaped
  quote and a backslash, so a naive brace matcher fails; the object appears twice, as on the real page),
  seedance-2.0 (only the 4k tiers, which includes the price `"$1"`), seedream-5-pro (tiers with `null` criterion
  values) and seedream-5-lite (a tier without criteria). `_synthetic`: google_nano-banana-2.1 (no
  `billingConfig`) and seedance-2.0-fast (a `billingConfig` cut off in the middle, so it isn't valid JSON).
  Pages for the remaining models (an HTTP 503 and a network error) are made in `test/replicate-prices.test.js`.
- `data-replicate/`: catalog for those tests: only Replicate entries, 16 prices, 14 with `live.replicate` hints (and two
  FLUX 2 Pro prices without), all verified 2026-11-20. Don't change the numbers without updating
  `test/replicate-prices.test.js`.
