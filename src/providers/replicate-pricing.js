// Replicate's prices, read from its public model pages. No key is needed. A page embeds
// `"billingConfig": { "current_tiers": [ { "criteria": [...], "prices": [...] } ] }`; a price row
// in prices.json names its tier and metric in `live.replicate`. Used by `prices --check` only.
import { http } from '../http.js';

export const REPLICATE_SITE = 'https://replicate.com';

/** The JSON value that starts at `start` (an opening brace), or null. Strings may hold braces. */
function objectAt(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth += 1;
    } else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/** The first parseable `billingConfig` object on a model page, or null. */
export function billingConfigOf(html) {
  const marker = /"billingConfig"\s*:\s*\{/g;
  for (let m = marker.exec(html); m; m = marker.exec(html)) {
    const config = objectAt(html, m.index + m[0].length - 1);
    if (config && typeof config === 'object' && Array.isArray(config.current_tiers)) return config;
  }
  return null;
}

/** "$0.09" -> 0.09, "$1" -> 1; null when it isn't a dollar amount. */
export function dollars(text) {
  const m = /^\s*\$\s*([0-9]+(?:\.[0-9]+)?)\s*$/.exec(String(text ?? ''));
  return m ? Number(m[1]) : null;
}

const criteriaOf = (tier) => Object.fromEntries((tier.criteria ?? []).map((c) => [c.title, c.value ?? null]));

function sameCriteria(a, b) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && (a[k] ?? null) === (b[k] ?? null));
}

/**
 * The unit price for a `live.replicate` hint: the tier whose criteria equal `tier` exactly, and its
 * price row with `metric`. Null when no tier or metric matches.
 */
export function replicateUnitPrice(config, { tier, metric }) {
  const match = config.current_tiers.find((t) => sameCriteria(criteriaOf(t), tier ?? {}));
  const row = match?.prices?.find((p) => p.metric === metric);
  return row ? dollars(row.price) : null;
}

/**
 * A model's billingConfig, read once per command. Resolves to `{ config }`, or `{ error }` with a
 * reason when the page didn't answer or holds no pricing.
 */
export function loadReplicatePricing(ctx, modelId) {
  const memoKey = `replicate-page:${modelId}`;
  if (ctx.memo?.has(memoKey)) return ctx.memo.get(memoKey);
  const pending = (async () => {
    let res;
    try {
      res = await http(ctx, { url: `${REPLICATE_SITE}/${modelId}`, timeoutMs: 20_000, retries: 0 });
    } catch {
      return { error: 'Replicate\'s model page didn\'t answer' };
    }
    if (!res.ok) return { error: `Replicate's model page answered HTTP ${res.status}` };
    const config = billingConfigOf(res.text);
    return config ? { config } : { error: 'no pricing on Replicate\'s model page' };
  })();
  ctx.memo?.set(memoKey, pending);
  return pending;
}
