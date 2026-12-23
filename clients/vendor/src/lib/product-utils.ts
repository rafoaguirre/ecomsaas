import type { Inventory } from './inventory';
import type { UpdateProductRequest } from '@ecomsaas/contracts';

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

export interface ProductData {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  price_amount: number;
  price_currency: string;
  availability: string;
  is_active: boolean;
  inventory?: Inventory;
  tags: string[];
}

// Send only intentional edits. Compare against the values rendered for this tab.
export function productPatch(
  product: ProductData,
  fields: {
    name: string;
    description: string;
    price: { amount: string; currency: string };
    availability: string;
    tags: string[];
    isActive: boolean;
    inventory?: UpdateProductRequest['inventory'];
  }
) {
  const expected = {
    name: product.name,
    description: product.description,
    price: { amount: String(product.price_amount), currency: product.price_currency },
    availability: product.availability,
    tags: product.tags,
    isActive: product.is_active,
    ...(fields.inventory && { inventory: product.inventory ?? null }),
  };
  // Match how the form renders empty descriptions and comma-separated tags.
  // Preserve the stored values in the baseline even if the controls normalize them.
  const renderedTags = parseTags(product.tags.join(', '));
  return {
    expected,
    ...(fields.inventory && { inventory: fields.inventory }),
    ...(fields.name !== expected.name && { name: fields.name }),
    ...(fields.description !== (expected.description ?? '') && { description: fields.description }),
    ...((fields.price.amount !== expected.price.amount ||
      fields.price.currency !== expected.price.currency) && { price: fields.price }),
    ...(fields.availability !== expected.availability && { availability: fields.availability }),
    ...(JSON.stringify(fields.tags) !== JSON.stringify(renderedTags) && { tags: fields.tags }),
    ...(fields.isActive !== expected.isActive && { isActive: fields.isActive }),
  };
}
