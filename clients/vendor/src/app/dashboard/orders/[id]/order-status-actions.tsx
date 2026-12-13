'use client';

import { useActionState } from 'react';
import { ShadcnButton, ShadcnInput, ShadcnLabel } from '@ecomsaas/ui/shadcn';
import { updateOrderStatus, type OrderActionState } from '../actions';
import { useEffect, useState } from 'react';

const labels: Record<string, string> = {
  CONFIRMED: 'Confirm Order',
  PROCESSING: 'Start Processing',
  PACKED: 'Mark Packed',
  IN_TRANSIT: 'Ship Order',
  DELIVERED: 'Mark Delivered',
  COMPLETED: 'Complete Order',
};

interface OrderStatusActionsProps {
  orderId: string;
  currentStatus: string;
  allowed: string[];
}

export function OrderStatusActions({ orderId, currentStatus, allowed }: OrderStatusActionsProps) {
  const transitions = allowed.map((status) => ({
    status,
    label: labels[status],
    destructive: false,
  }));
  const [showShippingForm, setShowShippingForm] = useState(false);
  const [state, formAction, isPending] = useActionState<OrderActionState, FormData>(
    updateOrderStatus,
    null
  );

  // Reset shipping form when status changes (after a successful update)
  useEffect(() => {
    setShowShippingForm(false);
  }, [currentStatus]);

  if (!transitions || transitions.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium text-gray-700">Update Status</h3>

      {state?.error && (
        <p role="alert" className="text-sm text-red-600">
          {state.error}
        </p>
      )}
      {state?.success && (
        <p role="status" className="text-sm text-green-600">
          {state.success}
        </p>
      )}

      {/* Shipping form for IN_TRANSIT transition */}
      {showShippingForm && (
        <form action={formAction} className="space-y-3 rounded-lg border border-gray-200 p-4">
          <input type="hidden" name="orderId" value={orderId} />
          <input type="hidden" name="status" value="IN_TRANSIT" />
          <div>
            <ShadcnLabel htmlFor="trackingNumber">Tracking Number</ShadcnLabel>
            <ShadcnInput
              id="trackingNumber"
              name="trackingNumber"
              placeholder="e.g. 1Z999AA10123456784"
              className="mt-1"
            />
          </div>
          <div>
            <ShadcnLabel htmlFor="carrier">Carrier</ShadcnLabel>
            <ShadcnInput
              id="carrier"
              name="carrier"
              placeholder="e.g. UPS, FedEx, USPS"
              className="mt-1"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <ShadcnButton type="submit" disabled={isPending}>
              {isPending ? 'Updating…' : 'Ship Order'}
            </ShadcnButton>
            <ShadcnButton
              type="button"
              variant="secondary"
              onClick={() => setShowShippingForm(false)}
            >
              Cancel
            </ShadcnButton>
          </div>
        </form>
      )}

      {!showShippingForm && (
        <div className="flex flex-wrap gap-2">
          {transitions.map((t) => {
            // For shipping, show the form instead of submitting directly
            if (t.status === 'IN_TRANSIT') {
              return (
                <ShadcnButton
                  key={t.status}
                  variant={t.destructive ? 'ghost' : 'primary'}
                  size="sm"
                  className={
                    t.destructive ? 'text-red-600 hover:text-red-700 hover:bg-red-50' : undefined
                  }
                  onClick={() => setShowShippingForm(true)}
                  disabled={isPending}
                >
                  {t.label}
                </ShadcnButton>
              );
            }

            return (
              <form key={t.status} action={formAction}>
                <input type="hidden" name="orderId" value={orderId} />
                <input type="hidden" name="status" value={t.status} />
                <ShadcnButton
                  type="submit"
                  variant={t.destructive ? 'ghost' : 'primary'}
                  size="sm"
                  className={
                    t.destructive ? 'text-red-600 hover:text-red-700 hover:bg-red-50' : undefined
                  }
                  disabled={isPending}
                >
                  {isPending ? 'Updating…' : t.label}
                </ShadcnButton>
              </form>
            );
          })}
        </div>
      )}
    </div>
  );
}
