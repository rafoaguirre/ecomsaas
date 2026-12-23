import { expect, it } from 'vitest';
import { stockSummary } from './inventory';

it('reflects depletion without overriding a manual availability choice', () => {
  const empty = { quantity: 0, trackQuantity: true };
  expect(stockSummary('AVAILABLE', empty)).toEqual({
    availability: 'OUT_OF_STOCK',
    label: '0 in stock',
  });
  for (const setting of ['COMING_SOON', 'DISCONTINUED', 'OUT_OF_STOCK']) {
    expect(stockSummary(setting, empty).availability).toBe(setting);
    expect(stockSummary(setting, { ...empty, quantity: 12 }).availability).toBe(setting);
  }
  expect(stockSummary('AVAILABLE', { ...empty, trackQuantity: false })).toEqual({
    availability: 'AVAILABLE',
    label: 'Not tracked',
  });
  expect(stockSummary('AVAILABLE', null).availability).toBe('AVAILABLE');
});

it('uses inclusive low-stock limits, including an explicit threshold of zero', () => {
  const item = { trackQuantity: true, quantity: 5 };
  expect(stockSummary('AVAILABLE', item).label).toMatch(/Low stock/);
  expect(stockSummary('AVAILABLE', { ...item, lowStockThreshold: 0 }).label).toBe('5 in stock');
  expect(stockSummary('AVAILABLE', { ...item, quantity: 10, lowStockThreshold: 10 }).label).toMatch(
    /Low stock/
  );
});
