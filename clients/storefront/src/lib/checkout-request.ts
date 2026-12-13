import type { OrderResponse } from '@ecomsaas/contracts';
import { PaymentOutcomeError } from './checkout-access';
import type { ShippingInfo } from '@/components/shipping-form';
import type { StoreGroup } from './cart-store';
import { lines, type Attempt } from './checkout-receipt';

export function sameBasket(group: Pick<StoreGroup, 'items'> | undefined, attempt: Attempt) {
  return (
    !!group &&
    JSON.stringify(lines(group)) === attempt.basket &&
    group.items.every((i) => attempt.lineIds[i.productId] === (i.lineId ?? null))
  );
}
export function purchase(items: ReturnType<typeof lines>, shipping: ShippingInfo) {
  return {
    items,
    payment: { method: 'STRIPE' },
    fulfillment: {
      type: 'SHIPPING',
      recipientName: shipping.fullName.trim(),
      address: {
        street: shipping.street,
        city: shipping.city,
        province: shipping.state,
        postalCode: shipping.postalCode,
        country: shipping.country,
      },
    },
  };
}

export function requireMatch(matches: unknown): asserts matches {
  if (!matches)
    throw new PaymentOutcomeError('Check the original order before trying another payment.');
}

// Reconstruct the server's original shipping request in memory only.
export async function originalPurchase(order: OrderResponse) {
  const { type, recipientName, address } = order.fulfillment;
  requireMatch(type === 'SHIPPING' && recipientName && address && !address.street2);
  const { street, city, province, postalCode, country } = address;
  const shipping: ShippingInfo = {
    fullName: recipientName,
    street,
    city,
    state: province,
    postalCode,
    country,
  };
  requireMatch(Object.values(shipping).every((v) => typeof v === 'string' && v.trim()));
  const body = purchase(lines(order), shipping);
  const hash = await fingerprint(body);
  requireMatch(order.metadata?.paymentSetup === 'started' && hash === order.metadata.fingerprint);
  return { shipping, body, hash };
}

// The API fingerprints the validated purchase. AddressSchema emits country before postalCode.
export async function fingerprint(body: ReturnType<typeof purchase>) {
  const { postalCode, ...address } = body.fulfillment.address;
  const normalized = {
    ...body,
    fulfillment: { ...body.fulfillment, address: { ...address, postalCode } },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
