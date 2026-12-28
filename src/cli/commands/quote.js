// `cheapgen quote <model> [params]`: price one request on every provider that offers it,
// sorted, marking the one `run` would choose.
import { CliError, EXIT } from '../../errors.js';
import { PROVIDER_IDS } from '../../config.js';
import { supports } from '../../providers/index.js';
import { rankCandidates, priceOf, compareQuotes, isEnabled } from '../../router.js';
import { staleWarnings } from '../../pricing/index.js';
import { saleText } from '../../pricing/sale.js';
import { describeRequest, logParams, variantWarning } from '../../request.js';
import { finishRequest } from '../../drafts.js';
import { usd, table } from '../output.js';
import { requestFrom, excludeList, providerFlag } from './shared.js';

export async function quote(app) {
  const request = requestFrom(app, { requirePrompt: false });
  const provider = providerFlag(app);
  const exclude = excludeList(app);

  let chosen = null;
  let note = null;
  try {
    const { ranked } = await rankCandidates(app, request, { provider, exclude });
    chosen = ranked[0]?.provider ?? null;
  } catch (err) {
    if (!(err instanceof CliError) || err.exitCode !== EXIT.NO_PROVIDER) throw err;
    note = err.message;
  }

  const quotes = [];
  // Providers that carry the model but can't take this request, with the reason.
  const unavailable = [];
  for (const id of PROVIDER_IDS) {
    const connected = Boolean(app.keys[id]);
    const s = supports(app.catalog, id, request);
    if (!s.ok) {
      const listed = Boolean(app.catalog.models[request.model].providers?.[id]);
      if (listed && (connected || app.config.showUnconnected)) {
        unavailable.push({ provider: id, reason: s.reason.replace(`${id} `, '') });
      }
      continue;
    }
    if (!connected && !app.config.showUnconnected) continue;
    const p = await priceOf(app, id, request);
    const finishUsd = request.draft ? await finishPrices(app, id, request) : null;
    quotes.push({ provider: id, usd: p.usd, source: p.source, verifiedOn: p.verifiedOn ?? null, ageDays: p.ageDays ?? null,
      connected, enabled: isEnabled(app, id), chosen: id === chosen, ...(p.reason ? { reason: p.reason } : {}), ...(p.sale ? { sale: p.sale } : {}),
      ...(request.variant ? { variant: request.variant.id } : {}), ...(finishUsd ? { finishUsd } : {}) });
  }
  quotes.sort((a, b) => compareQuotes(a, b, { prefer: app.config.prefer }));
  const warnings = staleWarnings(quotes, { tableFetchedAt: app.priceTableFetchedAt, now: app.io.now() });
  if (request.variant) warnings.push(variantWarning(request));
  if (request.autoDuration) warnings.push(`auto duration: prices assume the maximum of ${request.maxDuration} seconds`);
  for (const w of warnings) app.out.warn(w);

  const rows = quotes.map((q) => [
    `  ${q.provider}`,
    usd(q.usd),
    [q.source ? `${q.source} ${q.verifiedOn}` : '', q.sale ? saleText(q.sale) : ''].filter(Boolean).join(', '),
    ...(q.finishUsd ? [`finish: ${Object.entries(q.finishUsd).map(([res, x]) => `${res} ${usd(x)}`).join(', ')}`] : []),
    [q.chosen ? '← run would use this' : '', !q.connected ? '(not connected)' : '', q.connected && !q.enabled ? '(disabled)' : '',
      q.variant ? `(${request.variant.label})` : '']
      .filter(Boolean).join(' '),
  ]);
  const text = [describeRequest(request), quotes.length ? table(rows) : '  no provider offers this request',
    ...unavailable.map((u) => `  ${u.provider} can't take this request: it ${u.reason}`),
    ...(note && !chosen ? [`  ${note}`] : [])].join('\n');

  app.out.result({ model: request.model, mode: request.mode, params: logParams(request), quotes, chosen, warnings,
    ...(unavailable.length ? { unavailable } : {}), ...(note ? { note } : {}) }, text);
  return EXIT.OK;
}

/** What the provider charges to finish this draft, by resolution. Billed on top of the draft. */
async function finishPrices(app, id, request) {
  const prices = {};
  for (const resolution of app.catalog.models[request.model].draft.finishResolutions) {
    const finishing = finishRequest(app.catalog, { model: request.model, mode: request.mode, params: logParams(request) },
      { resolution, job: null, draftId: null });
    prices[resolution] = (await priceOf(app, id, finishing)).usd;
  }
  return prices;
}
