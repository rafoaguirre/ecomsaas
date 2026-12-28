export type RevenueQuery = { from?: string | string[]; to?: string | string[] };

function calendarDate(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? value
    : null;
}

export function revenueRange(query: RevenueQuery, today: string) {
  const from = calendarDate(query.from);
  const to = calendarDate(query.to);
  const allTime = query.from === undefined && query.to === undefined;
  const invalid = !allTime && (!from || !to || from > to || to > today);
  return { from, to, invalid };
}

export function daysBefore(day: string, days: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

// The ledger returns text so aggregates never pass through floating point.
export function formatRevenue(cents: bigint, change = false) {
  const sign = cents < 0 ? '−' : change && cents > 0 ? '+' : '';
  const units = cents < 0 ? -cents : cents;
  return (
    sign +
    (units / BigInt(100)).toLocaleString('en-US') +
    '.' +
    String(units % BigInt(100)).padStart(2, '0')
  );
}
