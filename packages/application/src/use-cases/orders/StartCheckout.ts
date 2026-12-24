import {
  ValidationError,
  NotFoundError,
  FulfillmentType,
  InvariantError,
  PaymentStatus,
  OrderStatus,
} from '@ecomsaas/domain';
import type {
  CheckoutConflictStore,
  OrderRepository,
  PaymentGateway,
  PaymentRepository,
} from '../../ports';
import type { PlaceOrder, PlaceOrderInput } from './PlaceOrder';

import { checkoutExpired } from './checkoutExpiry';

export class StartCheckout {
  constructor(
    private readonly place: PlaceOrder,
    private readonly orders: Pick<OrderRepository, 'findById'> &
      Pick<CheckoutConflictStore, 'recordShippingConflict'>,
    private readonly provider: Pick<PaymentGateway, 'provider' | 'createPaymentIntent'>,
    private readonly payments: Pick<PaymentRepository, 'attachIntent' | 'checkCheckoutPayment'>
  ) {}
  async execute(
    input: PlaceOrderInput & { checkoutId: string; fingerprint: string; resumeOrderId?: string }
  ) {
    const { fingerprint, resumeOrderId, ...request } = input;
    const existing = await this.orders.findById(input.checkoutId);
    // Order history can only reopen an attached intent. Never place an order on a lookup failure.
    if (
      resumeOrderId !== undefined &&
      (resumeOrderId !== input.checkoutId ||
        existing.isErr() ||
        existing.value.id !== resumeOrderId ||
        existing.value.payment.method !== input.paymentMethod ||
        !existing.value.payment.providerPaymentId)
    ) {
      throw new InvariantError('The original payment could not be verified. Review the order.');
    }
    const result = existing.isOk()
      ? existing
      : await this.place.execute({
          ...request,
          metadata: { ...request.metadata, paymentSetup: 'started', fingerprint },
        });
    if (result.isErr()) {
      // A competing reservation may already have exhausted the stock. Resolve
      // that conflict even when catalog validation stopped before placement.
      if (
        input.fulfillment?.type === FulfillmentType.Shipping &&
        (result.error instanceof ValidationError || result.error instanceof NotFoundError)
      ) {
        const check = await this.orders.recordShippingConflict(
          input.checkoutId,
          input.userId,
          input.storeId,
          input.items
        );
        if (check.isErr()) throw check.error;
      }
      throw result.error;
    }
    const order = result.value;
    if (
      order.storeId !== input.storeId ||
      order.userId !== input.userId ||
      order.metadata.fingerprint !== fingerprint ||
      order.metadata.paymentSetup !== 'started'
    )
      throw new InvariantError('Checkout inputs changed. Review the existing order.');
    if (order.payment.providerPaymentId && order.payment.provider !== this.provider.provider)
      throw new InvariantError('Payment provider changed. Check the existing order.');
    const summary = {
      orderId: order.id,
      amount: order.total.amount.toString(),
      currency: order.total.currency,
    };
    if (order.payment.status === PaymentStatus.Paid && order.payment.providerPaymentId)
      return {
        ...summary,
        paid: true,
        paymentIntentId: order.payment.providerPaymentId,
        providerData: {},
      };
    if (order.status !== OrderStatus.Placed || order.payment.status !== PaymentStatus.Pending)
      throw new InvariantError('Check the existing order before retrying payment');
    const existingIntentId = order.payment.providerPaymentId;
    // Beyond the provider retry window an ambiguous setup requires manual reconciliation.
    if (checkoutExpired(order)) throw new InvariantError('Expired payment setup requires review');
    const intent = await this.provider.createPaymentIntent({
      orderId: order.id,
      amount: order.total,
      currency: order.total.currency,
      existingIntentId,
    });
    if (existingIntentId && intent.paymentIntentId !== existingIntentId)
      throw new InvariantError('The original payment changed. Review the order.');
    if (existingIntentId) {
      const state = await this.payments.checkCheckoutPayment({
        ...summary,
        userId: order.userId,
        storeId: order.storeId,
        fingerprint,
        paymentIntentId: existingIntentId,
      });
      if (state !== 'ready')
        throw new InvariantError('Check the original payment in My Orders before continuing.');
    } else {
      await this.payments.attachIntent(
        order.id,
        order.userId,
        this.provider.provider,
        intent.paymentIntentId
      );
    }
    return {
      ...summary,
      paymentIntentId: intent.paymentIntentId,
      providerData: intent.providerData,
    };
  }
}
