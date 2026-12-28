// Sales with an end date. A price entry's `pricing` holds what a request costs today; its `sale`
// says when that stops and what the unit price is afterwards:
//   "sale": { "endsAt": "2027-01-31T16:00:00Z", "regular": 0.1375 }
// So a price goes back to normal by itself when the sale ends, also offline.

/** The unit price's field, for the pricing types that have one. */
export const UNIT_FIELD = { perSecond: 'usd', perImage: 'usd', perToken: 'usdPer1kTokens' };

/** A real moment written as YYYY-MM-DDTHH:MM:SSZ. */
function isTimestamp(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) return false;
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s.replace('Z', '.000Z');
}

/** The entry's sale, or null when it has none that can be used. */
export function usableSale(entry) {
  const sale = entry?.sale;
  if (!sale || typeof sale !== 'object' || !Object.hasOwn(UNIT_FIELD, entry.pricing?.type)) return null;
  return isTimestamp(sale.endsAt) && Number.isFinite(sale.regular) && sale.regular > 0 ? sale : null;
}

const hasEnded = (sale, now) => now.getTime() >= Date.parse(sale.endsAt);

/** The entry's sale while it is on, else null. */
export function saleAt(entry, now) {
  const sale = usableSale(entry);
  return sale && !hasEnded(sale, now) ? sale : null;
}

/** The entry with its regular unit price and no `sale`: a new object. */
export function withoutSale(entry) {
  const { sale, ...rest } = entry;
  return { ...rest, pricing: { ...entry.pricing, [UNIT_FIELD[entry.pricing.type]]: sale.regular } };
}

/** The entry as it is priced at `now`: itself, or at the regular price once its sale has ended. */
export function priceAt(entry, now) {
  const sale = usableSale(entry);
  return sale && hasEnded(sale, now) ? withoutSale(entry) : entry;
}

/** "sale until 2027-01-31" */
export const saleText = (sale) => `sale until ${sale.endsAt.slice(0, 10)}`;
