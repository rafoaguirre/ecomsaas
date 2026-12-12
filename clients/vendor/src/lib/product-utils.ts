export const PRODUCT_AVAILABILITY = [
  { value: 'AVAILABLE', label: 'Available' },
  { value: 'OUT_OF_STOCK', label: 'Out of Stock' },
  { value: 'DISCONTINUED', label: 'Discontinued' },
  { value: 'COMING_SOON', label: 'Coming Soon' },
] as const;

export { CHECKOUT_CURRENCIES as CURRENCIES } from '@ecomsaas/domain';

export function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

export function parsePriceToCents(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return NaN;
  const [units, fraction = ''] = value.split('.');
  const cents = Number(units + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : NaN;
}
