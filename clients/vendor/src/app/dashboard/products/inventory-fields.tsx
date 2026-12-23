'use client';

import { useState } from 'react';
import { DEFAULT_LOW_STOCK_THRESHOLD, MAX_INVENTORY_INPUT } from '@ecomsaas/domain';
import {
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardDescription,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnInput,
  ShadcnLabel,
  ShadcnSelect,
} from '@ecomsaas/ui/shadcn';
import type { Inventory } from '@/lib/inventory';

function inputLimit(value: string, saved?: number) {
  return saved !== undefined && saved > MAX_INVENTORY_INPUT && String(saved) === value
    ? saved
    : MAX_INVENTORY_INPUT;
}

export function InventoryFields({ inventory }: { inventory: Inventory }) {
  const [tracked, setTracked] = useState(inventory?.trackQuantity ?? false);
  const [quantity, setQuantity] = useState(String(inventory?.quantity ?? ''));
  const [threshold, setThreshold] = useState(String(inventory?.lowStockThreshold ?? ''));

  return (
    <ShadcnCard>
      <ShadcnCardHeader>
        <ShadcnCardTitle>Inventory</ShadcnCardTitle>
        <ShadcnCardDescription>
          Track units available to sell. Checkout reserves units and cancellation returns them.
        </ShadcnCardDescription>
      </ShadcnCardHeader>
      <ShadcnCardContent className="space-y-4">
        <div className="space-y-2">
          <ShadcnLabel htmlFor="tracking">Stock tracking</ShadcnLabel>
          <ShadcnSelect
            id="tracking"
            name="tracking"
            value={tracked ? 'on' : 'off'}
            onChange={(event) => setTracked(event.target.value === 'on')}
          >
            <option value="off">Do not track quantity</option>
            <option value="on">Track quantity</option>
          </ShadcnSelect>
        </div>
        {tracked ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <ShadcnLabel htmlFor="quantity">Available quantity</ShadcnLabel>
              <ShadcnInput
                id="quantity"
                name="quantity"
                type="number"
                inputMode="numeric"
                min={0}
                max={inputLimit(quantity, inventory?.quantity)}
                step={1}
                required
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                aria-describedby="quantity-hint"
              />
              <p id="quantity-hint" className="text-sm text-muted">
                Zero shows an available listing as out of stock. Restocking keeps your availability
                setting.
              </p>
            </div>
            <div className="space-y-2">
              <ShadcnLabel htmlFor="lowStockThreshold">Low stock threshold</ShadcnLabel>
              <ShadcnInput
                id="lowStockThreshold"
                name="lowStockThreshold"
                type="number"
                inputMode="numeric"
                min={0}
                max={inputLimit(threshold, inventory?.lowStockThreshold)}
                step={1}
                value={threshold}
                onChange={(event) => setThreshold(event.target.value)}
                aria-describedby="threshold-hint"
              />
              <p id="threshold-hint" className="text-sm text-muted">
                Set a limit for the dashboard and alerts. Zero means sold out only. Leave blank for
                the default dashboard limit of {DEFAULT_LOW_STOCK_THRESHOLD} and the scheduled alert
                default.
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">
            Purchases have no stock limit. Any saved quantity and threshold are retained.
          </p>
        )}
      </ShadcnCardContent>
    </ShadcnCard>
  );
}
