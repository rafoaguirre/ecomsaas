import type { Payment } from '@ecomsaas/domain';

type DatabaseWriteError = {
  code?: string | null;
  message: string;
};

export function serializePaymentForInsert(payment: Payment): Record<string, unknown> {
  return {
    id: payment.id,
    order_id: payment.orderId,
    store_id: payment.storeId,
    provider: payment.provider,
    provider_payment_id: payment.providerPaymentId ?? null,
    provider_event_id: payment.providerEventId ?? null,
    method: payment.method,
    status: payment.status,
    amount: payment.amount.amount.toString(),
    currency: payment.amount.currency,
    metadata: payment.metadata,
  };
}

export function isDuplicateProviderEventError(
  payment: Payment,
  error: DatabaseWriteError | null | undefined
): boolean {
  if (!payment.providerEventId || error?.code !== '23505') {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('payments_provider_event_id_idx') ||
    message.includes('provider_event_id') ||
    message.includes('provider, provider_event_id')
  );
}
