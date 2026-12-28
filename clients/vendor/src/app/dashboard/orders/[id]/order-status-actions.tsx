'use client';

import { useActionState, useState } from 'react';
import { ShadcnButton, ShadcnInput, ShadcnLabel } from '@ecomsaas/ui/shadcn';
import { updateOrderStatus } from '../actions';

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

function fulfillmentMessage(status: string) {
  switch (status) {
    case 'COMPLETED':
      return 'Fulfillment is complete.';
    case 'CANCELLED':
    case 'REFUNDED':
    case 'PARTIALLY_REFUNDED':
      return 'Fulfillment is closed for this order.';
    default:
      return 'Fulfillment is on hold. Check the payment and order status before shipping.';
  }
}

export function OrderStatusActions({ orderId, currentStatus, allowed }: OrderStatusActionsProps) {
  const [state, formAction, pending] = useActionState(updateOrderStatus, null);
  const [shipping, setShipping] = useState(false);
  // React resets uncontrolled fields even when the action returns a validation error.
  const [trackingNumber, setTrackingNumber] = useState('');
  const [carrier, setCarrier] = useState('');

  return (
    <div className="space-y-3">
      {state?.error && (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      )}
      {state?.success && (
        <p role="status" className="text-sm text-green-700">
          {state.success}
        </p>
      )}
      {allowed.length === 0 && (
        <p className="text-sm text-gray-700">{fulfillmentMessage(currentStatus)}</p>
      )}
      {allowed.map((status) => {
        const shipment = status === 'IN_TRANSIT';
        if (shipment && !shipping) {
          return (
            <ShadcnButton
              key={status}
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => setShipping(true)}
            >
              {labels[status]}
            </ShadcnButton>
          );
        }
        return (
          <form key={status} action={formAction} className="space-y-3">
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="status" value={status} />
            {shipment && (
              <>
                <div>
                  <ShadcnLabel htmlFor="trackingNumber">Tracking number (optional)</ShadcnLabel>
                  <ShadcnInput
                    id="trackingNumber"
                    name="trackingNumber"
                    className="mt-1"
                    value={trackingNumber}
                    onChange={(event) => setTrackingNumber(event.target.value)}
                    readOnly={pending}
                  />
                </div>
                <div>
                  <ShadcnLabel htmlFor="carrier">Carrier (optional)</ShadcnLabel>
                  <ShadcnInput
                    id="carrier"
                    name="carrier"
                    className="mt-1"
                    value={carrier}
                    onChange={(event) => setCarrier(event.target.value)}
                    readOnly={pending}
                  />
                </div>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <ShadcnButton type="submit" size="sm" disabled={pending}>
                {pending ? 'Updating…' : shipment ? 'Confirm shipment' : labels[status]}
              </ShadcnButton>
              {shipment && (
                <ShadcnButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => setShipping(false)}
                >
                  Cancel
                </ShadcnButton>
              )}
            </div>
          </form>
        );
      })}
    </div>
  );
}
