import { OrderStatus, PaymentStatus, type CurrencyCode, type Payment } from '@ecomsaas/domain';
import type {
  IdGenerator,
  PaymentReconciliationGateway,
  PaymentReconciliationStore,
  ReconciledPaymentStatus,
} from '../../ports';
import { matchesUnfundedIntent, preparePaymentReceipt } from './paymentReceipt';

type ReconciliationDecision = 'confirmed' | 'flagged' | 'updated' | 'skipped' | 'error';

export interface ProcessPaymentReconciliationInput {
  readonly triggeredAt: string;
}

export interface ProcessPaymentReconciliationResult {
  readonly ordersEvaluated: number;
  readonly ordersConfirmed: number;
  readonly ordersFlagged: number;
  readonly paymentStatusesUpdated: number;
  readonly ordersSkipped: number;
}

/**
 * Reconciles in-flight provider payments back into internal order summaries.
 */
export class ProcessPaymentReconciliation {
  constructor(
    private readonly store: PaymentReconciliationStore,
    private readonly gateway: PaymentReconciliationGateway,
    private readonly idGenerator: IdGenerator
  ) {}

  async execute(
    input: ProcessPaymentReconciliationInput,
    onOrder?: (id: string, outcome: ReconciliationDecision) => void
  ): Promise<ProcessPaymentReconciliationResult> {
    const triggeredAt = new Date(input.triggeredAt);
    if (Number.isNaN(triggeredAt.valueOf())) {
      throw new Error('Invalid triggeredAt value for payment reconciliation');
    }

    let orders = await this.store.findOrdersNeedingReconciliation();
    let ordersEvaluated = 0;

    let ordersConfirmed = 0;
    let ordersFlagged = 0;
    let paymentStatusesUpdated = 0;
    let ordersSkipped = 0;
    const failures: Error[] = [];

    let cursor: string | undefined;
    while (orders.length > 0) {
      const tail = orders[orders.length - 1];
      if (!tail) break;
      const key = tail.createdAt.toISOString() + '|' + tail.id;
      if (cursor === key) throw new Error('Reconciliation cursor did not advance');
      cursor = key;
      ordersEvaluated += orders.length;
      for (const order of orders) {
        let decision: ReconciliationDecision = 'skipped';
        try {
          const providerPaymentId = order.payment.providerPaymentId;
          if (!providerPaymentId || order.payment.provider !== this.gateway.provider) {
            ordersSkipped += 1;
            continue;
          }

          const payment = await this.gateway.lookupPaymentStatus(providerPaymentId);

          if (
            [PaymentStatus.ReviewRequired, PaymentStatus.Paid].includes(order.payment.status) &&
            payment.state !== 'paid'
          ) {
            ordersSkipped += 1;
            continue;
          }

          // Never use receipt amounts or order identifiers from another checkout.
          // A hold races safely with a webhook and blocks both approval and cleanup.
          if (
            payment.providerPaymentId !== providerPaymentId ||
            payment.providerOrderId !== order.id ||
            ((payment.state === 'pending' || payment.state === 'cancelled') &&
              !matchesUnfundedIntent(order, payment))
          ) {
            if ((await this.store.holdUnverifiedPayment(order)) === 'saved') {
              decision = 'flagged';
              ordersFlagged += 1;
            } else ordersSkipped += 1;
            continue;
          }

          switch (payment.state) {
            case 'paid': {
              const receipt = preparePaymentReceipt(
                order,
                {
                  provider: this.gateway.provider,
                  providerPaymentId,
                  amount: payment.amount,
                  currency: payment.currency,
                },
                triggeredAt,
                this.idGenerator
              );
              const outcome = await this.store.savePaymentOutcome(
                receipt.updatedOrder,
                order,
                receipt.payment
              );
              if (outcome === 'conflict') {
                ordersSkipped += 1;
              } else if (receipt.payment.status === PaymentStatus.ReviewRequired) {
                decision = 'flagged';
                ordersFlagged += 1;
              } else if (order.status === OrderStatus.Placed) {
                decision = 'confirmed';
                ordersConfirmed += 1;
              } else {
                decision = 'updated';
                paymentStatusesUpdated += 1;
              }
              break;
            }

            case 'processing': {
              if (order.payment.status === PaymentStatus.Processing) {
                ordersSkipped += 1;
                continue;
              }

              const updatedOrder = order.updatePayment({
                status: PaymentStatus.Processing,
                providerPaymentId: payment.providerPaymentId,
              });

              const outcome = await this.store.savePaymentOutcome(
                updatedOrder,
                order,
                this.createPaymentRecord(order, payment, triggeredAt, PaymentStatus.Processing)
              );
              if (outcome === 'conflict') {
                ordersSkipped += 1;
                continue;
              }

              decision = 'updated';
              paymentStatusesUpdated += 1;
              break;
            }

            case 'failed':
            case 'cancelled': {
              const targetStatus =
                payment.state === 'cancelled' ? PaymentStatus.Cancelled : PaymentStatus.Failed;

              if (order.payment.status === targetStatus) {
                ordersSkipped += 1;
                continue;
              }

              const updatedOrder = order
                .updatePayment({
                  status: targetStatus,
                  providerPaymentId: payment.providerPaymentId,
                })
                .addNote({
                  id: this.idGenerator.generate('note'),
                  targetId: order.id,
                  target: 'notification',
                  note: buildManualReviewNote(payment, input.triggeredAt),
                  createdAt: triggeredAt,
                });

              const outcome = await this.store.savePaymentOutcome(
                updatedOrder,
                order,
                this.createPaymentRecord(order, payment, triggeredAt, targetStatus)
              );
              if (outcome === 'conflict') {
                ordersSkipped += 1;
                continue;
              }

              decision = 'flagged';
              ordersFlagged += 1;
              break;
            }

            case 'pending': {
              if (order.payment.status === PaymentStatus.Pending) {
                ordersSkipped += 1;
                continue;
              }
              const outcome = await this.store.savePaymentOutcome(
                order.updatePayment({ status: PaymentStatus.Pending }),
                order,
                this.createPaymentRecord(order, payment, triggeredAt, PaymentStatus.Pending)
              );
              if (outcome === 'conflict') {
                ordersSkipped += 1;
                continue;
              }
              decision = 'updated';
              paymentStatusesUpdated += 1;
              break;
            }
            case 'unknown':
            default:
              ordersSkipped += 1;
              break;
          }
        } catch (error) {
          decision = 'error';
          const message = error instanceof Error ? error.message : String(error);
          failures.push(new Error(`Order ${order.id}: ${message}`, { cause: error }));
        } finally {
          try {
            onOrder?.(order.id, decision);
          } catch {
            // Reporting cannot fail settled work or skip the next order.
          }
        }
      }

      const last = orders[orders.length - 1];
      if (!last) break;
      orders = await this.store.findOrdersNeedingReconciliation({
        createdAt: last.createdAt,
        id: last.id,
      });
    }

    if (failures.length > 0) {
      // Finish independent orders before asking the scheduler to retry failures.
      throw new AggregateError(failures, failures.map((error) => error.message).join('\n'));
    }
    return {
      ordersEvaluated,
      ordersConfirmed,
      ordersFlagged,
      paymentStatusesUpdated,
      ordersSkipped,
    };
  }

  private createPaymentRecord(
    order: Awaited<
      ReturnType<PaymentReconciliationStore['findOrdersNeedingReconciliation']>
    >[number],
    payment: ReconciledPaymentStatus,
    now: Date,
    status: PaymentStatus
  ): Payment {
    const amount =
      payment.amount !== undefined && payment.currency
        ? {
            amount: BigInt(payment.amount),
            currency: payment.currency.toUpperCase() as CurrencyCode,
          }
        : order.total;

    return {
      id: this.idGenerator.generate('payment'),
      orderId: order.id,
      storeId: order.storeId,
      provider: this.gateway.provider,
      providerPaymentId: payment.providerPaymentId,
      // One observation per provider intent/status, stable across job retries.
      providerEventId: `reconciliation:${payment.providerPaymentId}:${status}`,
      method: order.payment.method,
      status,
      amount,
      metadata: {
        source: 'payment-reconciliation',
        rawStatus: payment.rawStatus,
        ...(payment.failureReason ? { failureReason: payment.failureReason } : {}),
      },
      createdAt: now,
      updatedAt: now,
    };
  }
}

function buildManualReviewNote(payment: ReconciledPaymentStatus, triggeredAt: string): string {
  const base =
    `Payment reconciliation detected provider status ${payment.rawStatus} ` +
    `for ${payment.providerPaymentId} at ${triggeredAt}. Manual review required.`;

  return payment.failureReason ? `${base} Reason: ${payment.failureReason}` : base;
}
