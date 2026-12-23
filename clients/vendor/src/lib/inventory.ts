import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  MAX_INVENTORY_INPUT,
  stockLevel,
  type Product,
} from '@ecomsaas/domain';
import type { UpdateProductRequest } from '@ecomsaas/contracts';

export type Inventory = Product['inventory'] | null;

type StockChange = { inventory?: UpdateProductRequest['inventory'] } | { error: string };

function count(value: FormDataEntryValue | null, original?: number) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  // Returns can raise a stored count above the entry limit. Never rewrite it
  // or block a different edit just because the vendor left that field alone.
  return number <= MAX_INVENTORY_INPUT || number === original ? number : null;
}

export function readInventory(form: FormData, original?: Inventory): StockChange {
  const mode = form.get('tracking');
  // A form reset can leave stock inputs visible while the selector says "off".
  const hasCounts = form.has('quantity') || form.has('lowStockThreshold');
  const hasDuplicates = ['tracking', 'quantity', 'lowStockThreshold'].some(
    (key) => form.getAll(key).length > 1
  );
  if (hasDuplicates || (mode !== 'on' && hasCounts))
    return { error: 'Check stock tracking, quantity, and low stock threshold, then try again.' };

  if (mode === null) return {};
  if (mode === 'off') return original?.trackQuantity ? { inventory: { trackQuantity: false } } : {};
  if (mode !== 'on') return { error: 'Choose a stock tracking option.' };

  const quantity = count(form.get('quantity'), original?.quantity);
  if (quantity === null)
    return { error: 'Enter a nonnegative whole quantity of up to nine digits.' };
  const raw = form.get('lowStockThreshold');
  const threshold =
    raw === null
      ? original?.lowStockThreshold
      : raw === ''
        ? undefined
        : count(raw, original?.lowStockThreshold);
  if (threshold === null)
    return { error: 'Enter a nonnegative whole threshold of up to nine digits or leave it blank.' };

  const changes: UpdateProductRequest['inventory'] = {};
  if (!original?.trackQuantity) changes.trackQuantity = true;
  if (quantity !== original?.quantity) changes.quantity = quantity;
  if (threshold !== original?.lowStockThreshold) changes.lowStockThreshold = threshold ?? null;
  return Object.keys(changes).length ? { inventory: changes } : {};
}

export function stockSummary(availability: string, inventory: Inventory) {
  if (!inventory?.trackQuantity) return { availability, label: 'Not tracked' };
  const { quantity, lowStockThreshold = DEFAULT_LOW_STOCK_THRESHOLD } = inventory;
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    return {
      availability: availability === 'AVAILABLE' ? 'OUT_OF_STOCK' : availability,
      label: 'Check inventory',
    };
  }
  const level = stockLevel(quantity, lowStockThreshold);
  return {
    availability: availability === 'AVAILABLE' && level === 'empty' ? 'OUT_OF_STOCK' : availability,
    label: level === 'low' ? quantity + ' in stock · Low stock' : quantity + ' in stock',
  };
}
