import type {
  PaymentReconciliationSaveOutcome,
  PaymentReconciliationStore,
} from '@ecomsaas/application/ports';
import type { OrderModel, Payment } from '@ecomsaas/domain';
import {
  type PersistedOrderRow,
  serializePaymentForInsert,
  serializeOrderForSave,
  type SupabaseClient,
  toOrderModel,
} from '../database';

export class SupabasePaymentReconciliationStore implements PaymentReconciliationStore {
  constructor(private readonly supabase: SupabaseClient) {}

  async findOrdersNeedingReconciliation(after?: {
    createdAt: Date;
    id: string;
  }): Promise<OrderModel[]> {
    const { data, error } = await this.supabase
      .rpc('find_orders_needing_payment_reconciliation', {
        p_limit: 100,
        p_after_created_at: after?.createdAt.toISOString() ?? null,
        p_after_id: after?.id ?? null,
      })
      .overrideTypes<PersistedOrderRow[], { merge: false }>();

    if (error) {
      throw new Error(`Failed to query orders for payment reconciliation: ${error.message}`);
    }

    // The ungenerated RPC schema cannot infer SETOF jsonb's array cardinality.
    // Check the boundary as well as overriding its concrete persisted row type.
    const rows = data ?? [];
    if (!Array.isArray(rows)) {
      throw new Error('Invalid payment reconciliation candidate result');
    }
    return rows.map((row: PersistedOrderRow) => toOrderModel(row));
  }

  async holdUnverifiedPayment(
    expectedOrder: OrderModel
  ): Promise<PaymentReconciliationSaveOutcome> {
    const { data, error } = await this.supabase.rpc('hold_unverified_checkout_payment', {
      p_order_id: expectedOrder.id,
      p_expected_status: expectedOrder.status,
      p_expected_payment_status: expectedOrder.payment.status,
      p_provider_payment_id: expectedOrder.payment.providerPaymentId,
    });
    if (error || typeof data !== 'boolean') throw new Error('Could not persist payment review');
    return data ? 'saved' : 'conflict';
  }

  async savePaymentOutcome(
    order: OrderModel,
    expectedOrder: OrderModel,
    payment: Payment
  ): Promise<PaymentReconciliationSaveOutcome> {
    const { orderPayload } = serializeOrderForSave(order);
    const { error } = await this.supabase.rpc('reconcile_payment_outcome', {
      p_order_id: order.id,
      p_expected_status: expectedOrder.status,
      p_expected_payment_status: expectedOrder.payment.status,
      p_provider_payment_id: expectedOrder.payment.providerPaymentId ?? null,
      p_next_status: order.status,
      p_payment: serializePaymentForInsert(payment),
      p_notes: (orderPayload.notes as unknown[]).slice(expectedOrder.notes.length),
    });

    if (error) {
      if (error.code === '40001') {
        return 'conflict';
      }

      throw new Error(`Failed to save reconciled order ${order.id}: ${error.message}`);
    }

    return 'saved';
  }
}
