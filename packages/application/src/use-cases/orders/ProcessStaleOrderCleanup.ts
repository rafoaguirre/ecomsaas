import { OrderStatus, PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import { STALE_ORDER_BATCH_SIZE } from '../../ports';
import type {
  PaymentCancellationGateway,
  ReconciledPaymentStatus,
  PaymentReconciliationGateway,
  StaleOrderCleanupStore,
} from '../../ports';

export interface ProcessStaleOrderCleanupInput {
  readonly triggeredAt: string;
  readonly maxAgeHours: number;
}

export interface ProcessStaleOrderCleanupResult {
  readonly ordersEvaluated: number;
  readonly ordersCancelled: number;
  readonly ordersSkipped: number;
  readonly unitsReleased: number;
}

/**
 * Cancels orders that stayed in the placed state beyond the configured age.
 */
export class ProcessStaleOrderCleanup {
  constructor(
    private readonly orderStore: StaleOrderCleanupStore,
    private readonly paymentGateway?: PaymentReconciliationGateway & PaymentCancellationGateway
  ) {}

  async execute(input: ProcessStaleOrderCleanupInput): Promise<ProcessStaleOrderCleanupResult> {
    const triggeredAt = new Date(input.triggeredAt);
    if (Number.isNaN(triggeredAt.valueOf())) {
      throw new Error('Invalid triggeredAt value for stale-order cleanup');
    }

    if (input.maxAgeHours <= 0) {
      throw new Error('maxAgeHours must be greater than zero');
    }

    const placedBefore = new Date(triggeredAt.getTime() - input.maxAgeHours * 60 * 60 * 1000);
    let orders = await this.orderStore.findStaleOrders({ placedBefore });
    let ordersEvaluated = 0;

    let ordersCancelled = 0;
    let ordersSkipped = 0;
    let unitsReleased = 0;
    const failures: Error[] = [];

    while (orders.length > 0) {
      ordersEvaluated += orders.length;
      for (const order of orders) {
        try {
          if (
            order.status !== OrderStatus.Placed ||
            ![
              PaymentStatus.Pending,
              PaymentStatus.Initiated,
              PaymentStatus.Processing,
              PaymentStatus.Failed,
              PaymentStatus.Cancelled,
            ].includes(order.payment.status)
          ) {
            ordersSkipped += 1;
            continue;
          }

          const providerPaymentId = order.payment.providerPaymentId;
          if (providerPaymentId) {
            if (!this.paymentGateway || order.payment.provider !== this.paymentGateway.provider) {
              ordersSkipped += 1;
              continue;
            }
            const payment = await this.paymentGateway.lookupPaymentStatus(providerPaymentId);
            const matches = (observation: ReconciledPaymentStatus) =>
              observation.providerPaymentId === providerPaymentId &&
              observation.cancellationOrderId === order.id &&
              Number.isSafeInteger(observation.amount) &&
              String(observation.amount) === String(order.total.amount) &&
              observation.currency?.toUpperCase() === order.total.currency;
            // Even an already-cancelled intent must pass the approval and reservation
            // checks. A timeout on the buyer path can leave a durable claim here.
            if (
              !matches(payment) ||
              (payment.state !== 'pending' && payment.state !== 'cancelled') ||
              (order.payment.status === PaymentStatus.Cancelled && payment.state !== 'cancelled') ||
              !(await this.orderStore.claimPaymentCancellation(order))
            ) {
              ordersSkipped += 1;
              continue;
            }
            if (payment.state !== 'cancelled') {
              // A cancellation race/error must leave stock reserved. Retrying a job
              // after a confirmed provider cancellation is safe even if DB save failed.
              const cancelled = await this.paymentGateway.cancelPayment(providerPaymentId);
              if (!matches(cancelled) || cancelled.state !== 'cancelled') {
                ordersSkipped += 1;
                continue;
              }
            }
          } else if (
            order.metadata.paymentSetup === 'started' ||
            order.payment.status === PaymentStatus.Processing ||
            (order.metadata.paymentSetup !== 'not_started' &&
              (order.payment.method !== PaymentMethod.Cash || order.payment.provider))
          ) {
            // Missing provider IDs can mean setup timed out after creating an intent.
            // Keep these reservations for reconciliation/manual investigation.
            ordersSkipped += 1;
            continue;
          }

          const outcome = await this.orderStore.cancelOrder(order);
          if (outcome.status === 'conflict') {
            ordersSkipped += 1;
            continue;
          }

          ordersCancelled += 1;
          unitsReleased += outcome.unitsReleased;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(new Error(`Order ${order.id}: ${message}`, { cause: error }));
        }
      }

      if (orders.length < STALE_ORDER_BATCH_SIZE) break;
      const last = orders[orders.length - 1];
      if (!last) break;
      orders = await this.orderStore.findStaleOrders({
        placedBefore,
        after: { createdAt: last.createdAt, id: last.id },
      });
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, failures.map((error) => error.message).join('\n'));
    }
    return {
      ordersEvaluated,
      ordersCancelled,
      ordersSkipped,
      unitsReleased,
    };
  }
}
