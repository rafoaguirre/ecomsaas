import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { InventoryFields } from './inventory-fields';
import type { Inventory } from '@/lib/inventory';

afterEach(() => vi.unstubAllGlobals());

function render(inventory: Inventory) {
  vi.stubGlobal('React', React);
  return renderToStaticMarkup(React.createElement(InventoryFields, { inventory }));
}
it('defaults new products to untracked and hides saved counts until tracking is enabled', () => {
  for (const value of [null, { trackQuantity: false, quantity: 8 }]) {
    const html = render(value);
    expect(html).toContain('Stock tracking');
    expect(html).not.toContain('name="quantity"');
    expect(html).not.toContain('name="lowStockThreshold"');
  }
});
it('renders zero for both stock inputs and lets vendors keep an existing count above the entry limit', () => {
  const html = render({ trackQuantity: true, quantity: 0, lowStockThreshold: 0 });
  expect(html).toMatch(/name="quantity"[^>]*value="0"/);
  expect(html).toMatch(/name="lowStockThreshold"[^>]*value="0"/);
  const high = render({ trackQuantity: true, quantity: 1_000_000_000 });
  expect(high).toContain('max="1000000000"');
});
