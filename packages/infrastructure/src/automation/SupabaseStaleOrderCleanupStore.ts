import type {
  StaleOrderCancellationOutcome,
  StaleOrderCleanupStore,
  FindStaleOrdersInput,
} from '@ecomsaas/application/ports';
import { STALE_ORDER_BATCH_SIZE } from '@ecomsaas/application/ports';
import type { OrderModel } from '@ecomsaas/domain';
import { type PersistedOrderRow, type SupabaseClient, toOrderModel } from '../database';

export class SupabaseStaleOrderCleanupStore implements StaleOrderCleanupStore {
  constructor(private readonly supabase: SupabaseClient) {}

  async findStaleOrders(input: FindStaleOrdersInput): Promise<OrderModel[]> {
    const { data, error } = await this.supabase
      .rpc('find_stale_orders_for_cleanup', {
        p_placed_before: input.placedBefore.toISOString(),
        p_limit: STALE_ORDER_BATCH_SIZE,
        p_after_created_at: input.after?.createdAt.toISOString() ?? null,
        p_after_id: input.after?.id ?? null,
      })
      .overrideTypes<PersistedOrderRow[], { merge: false }>();

    if (error) {
      throw new Error(`Failed to query stale orders: ${error.message}`);
    }

    const rows = data ?? [];
    if (!Array.isArray(rows)) throw new Error('Invalid stale-order page result');
    return rows.map((row) => toOrderModel(row));
  }

  async claimPaymentCancellation(order: OrderModel): Promise<boolean> {
    const { data, error } = await this.supabase.rpc('claim_stale_payment_cancellation', {
      p_order_id: order.id,
      p_payment_status: order.payment.status,
      p_provider_payment_id: order.payment.providerPaymentId,
    });
    if (error) throw new Error(`Failed to claim stale payment: ${error.message}`);
    return data === true;
  }

  async cancelOrder(
    order: OrderModel,
    expectedOrder: OrderModel
  ): Promise<StaleOrderCancellationOutcome> {
    const { data, error } = await this.supabase.rpc('cancel_stale_order_safely_v2', {
      p_order_id: order.id,
      p_expected_status: expectedOrder.status,
      p_expected_payment_status: expectedOrder.payment.status,
      p_expected_provider_payment_id: expectedOrder.payment.providerPaymentId ?? null,
    });

    if (error) {
      if (error.code === '40001') {
        return { status: 'conflict' };
      }

      throw new Error(`Failed to cancel stale order ${order.id}: ${error.message}`);
    }

    if (typeof data !== 'number' || !Number.isSafeInteger(data) || data < 0) {
      throw new Error('Invalid released inventory count');
    }
    return { status: 'cancelled', unitsReleased: data };
  }
}
