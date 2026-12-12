import { InvariantError, PaymentStatus, OrderStatus } from '@ecomsaas/domain';
import type { OrderRepository, PaymentGateway, PaymentRepository } from '../../ports';
import type { PlaceOrder, PlaceOrderInput } from './PlaceOrder';

export class StartCheckout {
  constructor(
    private readonly place: PlaceOrder,
    private readonly orders: Pick<OrderRepository, 'findById'>,
    private readonly provider: Pick<PaymentGateway, 'provider' | 'createPaymentIntent'>,
    private readonly payments: Pick<PaymentRepository, 'attachIntent'>
  ) {}
  async execute(input: PlaceOrderInput & { checkoutId: string; fingerprint: string }) {
    const { fingerprint, ...request } = input;
    const existing = await this.orders.findById(input.checkoutId);
    const result = existing.isOk()
      ? existing
      : await this.place.execute({
          ...request,
          metadata: { ...request.metadata, paymentSetup: 'started', fingerprint },
        });
    if (result.isErr()) throw result.error;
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
    if (!existingIntentId && Date.now() - order.createdAt.getTime() > 22 * 3600000)
      throw new InvariantError('Expired payment setup requires review');
    const intent = await this.provider.createPaymentIntent({
      orderId: order.id,
      amount: order.total,
      currency: order.total.currency,
      existingIntentId,
    });
    await this.payments.attachIntent(
      order.id,
      order.userId,
      this.provider.provider,
      intent.paymentIntentId
    );
    return {
      ...summary,
      paymentIntentId: intent.paymentIntentId,
      providerData: intent.providerData,
    };
  }
}
