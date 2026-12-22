import { NotFoundError, OrderStatus, PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import {
  type IdGenerator,
  type OrderRepository,
  type PaymentGateway,
  type PaymentRepository,
  type CheckoutSnapshot,
} from '../../ports';

import { checkoutExpired } from './checkoutExpiry';

type RecoveryInput = CheckoutSnapshot &
  ({ mode: 'resume' } | { mode: 'approve'; previousApproval?: string });

// Recovery has no placement, intent creation, capture or inventory capabilities.
export class RecoverCheckout {
  constructor(
    private readonly orders: Pick<OrderRepository, 'findById'>,
    private readonly provider: Pick<PaymentGateway, 'provider' | 'readPaymentIntent'>,
    private readonly payments: Pick<PaymentRepository, 'checkCheckoutPayment'>,
    private readonly ids: Pick<IdGenerator, 'generate'>
  ) {}

  async execute(input: RecoveryInput) {
    const { orderId, userId, storeId, paymentIntentId, fingerprint, amount, currency } = input;
    const found = await this.orders.findById(orderId);
    if (
      found.isErr() ||
      found.value.id !== orderId ||
      found.value.userId !== userId ||
      found.value.storeId !== storeId
    )
      throw new NotFoundError('Order', orderId);
    const order = found.value;
    const { payment, total, metadata } = order;
    if (
      metadata.paymentSetup !== 'started' ||
      metadata.fingerprint !== fingerprint ||
      payment.method !== PaymentMethod.Stripe ||
      payment.provider !== this.provider.provider ||
      !payment.providerPaymentId ||
      payment.providerPaymentId !== paymentIntentId ||
      total.amount.toString() !== amount ||
      total.currency !== currency
    )
      return { kind: 'review' } as const;
    if (payment.status === PaymentStatus.Paid) return { kind: 'verify' } as const;
    if (order.status !== OrderStatus.Placed || payment.status !== PaymentStatus.Pending)
      return { kind: 'review' } as const;
    if (checkoutExpired(order)) return { kind: 'expired' } as const;

    const intent = await this.provider.readPaymentIntent({
      orderId,
      existingIntentId: paymentIntentId,
      amount: total,
      currency: total.currency,
    });
    if (
      !intent ||
      intent.paymentIntentId !== paymentIntentId ||
      intent.amount.amount !== total.amount ||
      intent.currency !== total.currency
    )
      return { kind: 'review' } as const;
    const approvalId = input.mode === 'approve' ? this.ids.generate() : undefined;
    // Recheck under the order row lock after the external read. Even two devices
    // that observed a payable intent cannot both claim the next submission.
    const state = await this.payments.checkCheckoutPayment(
      { orderId, userId, storeId, paymentIntentId, fingerprint, amount, currency },
      approvalId,
      input.mode === 'approve' ? input.previousApproval : undefined
    );
    if (state !== 'ready') return { kind: state };
    if (approvalId) return { kind: 'approved', approvalId } as const;
    return {
      kind: 'ready',
      session: { orderId, paymentIntentId, amount, currency, providerData: intent.providerData },
    } as const;
  }
}
