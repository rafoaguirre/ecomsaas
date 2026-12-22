import type {
  PaymentReconciliationGateway,
  PaymentCancellationGateway,
  ReconciledPaymentStatus,
} from '@ecomsaas/application/ports';

interface StripePaymentIntent {
  id: string;
  status: string;
  amount: number;
  amount_received: number;
  amount_capturable: number;
  metadata?: { orderId?: string };
  currency: string;
  last_payment_error?: {
    message?: string | null;
  } | null;
}

interface StripePaymentClient {
  paymentIntents: {
    retrieve(paymentIntentId: string): Promise<StripePaymentIntent>;
    cancel(paymentIntentId: string): Promise<StripePaymentIntent>;
  };
}

export function stripeCancellationOrder(intent: StripePaymentIntent) {
  if (
    (intent.status === 'requires_payment_method' || intent.status === 'canceled') &&
    intent.amount_received === 0 &&
    intent.amount_capturable === 0
  )
    return intent.metadata?.orderId;
  return undefined;
}

export class StripePaymentReconciliationGateway
  implements PaymentReconciliationGateway, PaymentCancellationGateway
{
  readonly provider = 'stripe';
  constructor(private readonly stripe: StripePaymentClient) {}

  async lookupPaymentStatus(providerPaymentId: string): Promise<ReconciledPaymentStatus> {
    const paymentIntent = await this.stripe.paymentIntents.retrieve(providerPaymentId);

    return {
      providerPaymentId: paymentIntent.id,
      rawStatus: paymentIntent.status,
      cancellationOrderId: stripeCancellationOrder(paymentIntent),
      amount:
        paymentIntent.status === 'succeeded' ? paymentIntent.amount_received : paymentIntent.amount,
      currency: paymentIntent.currency,
      failureReason: paymentIntent.last_payment_error?.message ?? undefined,
      state: mapStripePaymentState(paymentIntent.status),
    };
  }

  async cancelPayment(providerPaymentId: string): Promise<ReconciledPaymentStatus> {
    const payment = await this.stripe.paymentIntents.cancel(providerPaymentId);
    return {
      providerPaymentId: payment.id,
      rawStatus: payment.status,
      cancellationOrderId: stripeCancellationOrder(payment),
      state: mapStripePaymentState(payment.status),
      amount: payment.amount,
      currency: payment.currency,
    };
  }
}

export function mapStripePaymentState(status: string): ReconciledPaymentStatus['state'] {
  switch (status) {
    case 'succeeded':
      return 'paid';
    case 'processing':
    case 'requires_action':
    case 'requires_capture':
    case 'requires_confirmation':
      return 'processing';
    case 'requires_payment_method':
      return 'pending';
    case 'canceled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}
