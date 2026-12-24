import { Inject, Injectable } from '@nestjs/common';
import type {
  CheckoutConflictStore,
  OrderPlacementStore,
  OrderRepository,
} from '@ecomsaas/application/ports';
import { ConcurrencyError, NotFoundError, err, ok, type Result } from '@ecomsaas/domain';
import { OrderModel, type CreateOrderInput, type OrderStatus } from '@ecomsaas/domain';
import {
  type PersistedOrderRow,
  serializeOrderForSave,
  type SupabaseClient,
  toOrderModel,
} from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../../database';
import { applyPagination } from '../../common/database';

// ---------------------------------------------------------------------------
// Row types (match the DB schema)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Repository implementation
// ---------------------------------------------------------------------------

function checkoutConflict() {
  return new ConcurrencyError('This checkout already exists. Open My Orders to continue.', {
    reason: 'CHECKOUT_CONFLICT',
  });
}

@Injectable()
export class SupabaseOrderRepository
  implements OrderRepository, OrderPlacementStore, CheckoutConflictStore
{
  constructor(@Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient) {}

  async recordShippingConflict(
    attemptOrderId: string,
    buyerId: string,
    storeId: string,
    items: ReadonlyArray<{ productId: string; quantity: number }>
  ): Promise<Result<void, Error>> {
    const { data, error } = await this.supabase.rpc('record_shipping_conflict', {
      p_attempt: attemptOrderId,
      p_buyer: buyerId,
      p_store: storeId,
      p_items: items.map(({ productId, quantity }) => ({ product_id: productId, quantity })),
    });
    if (error || typeof data !== 'boolean')
      return err(new Error('Could not check for an existing reservation'));
    return data ? err(checkoutConflict()) : ok(undefined);
  }

  async findCheckoutConflict(attemptOrderId: string, buyerId: string, storeId: string) {
    const { data, error } = await this.supabase
      .from('checkout_conflicts')
      .select('existing_order_id')
      .eq('attempt_order_id', attemptOrderId)
      .eq('buyer_id', buyerId)
      .eq('store_id', storeId)
      .maybeSingle<{ existing_order_id: string }>();
    if (error) throw new Error('Could not verify checkout conflict');
    return data?.existing_order_id;
  }

  async placeOrder(
    input: Omit<CreateOrderInput, 'referenceId'>
  ): Promise<Result<OrderModel, Error>> {
    // The database replaces this provisional reference inside the transaction.
    const draft = OrderModel.create({ ...input, referenceId: input.id });
    const { orderPayload, itemPayloads } = serializeOrderForSave(draft);
    const { data, error } = await this.supabase.rpc('place_order_atomic_v3', {
      p_order: orderPayload,
      p_items: itemPayloads,
    });
    const result: unknown = data;
    if (
      !error &&
      result &&
      typeof result === 'object' &&
      'conflict' in result &&
      result.conflict === true
    )
      return err(checkoutConflict());
    if (
      error?.code === '40001' ||
      (error?.code === 'P0001' && error.message === 'Existing checkout requires review') ||
      (error?.code === 'P0001' && error.message.startsWith('Insufficient stock'))
    )
      return err(new ConcurrencyError('Store or inventory changed. Refresh your cart.'));
    if (error) return err(new Error('Failed to place order', { cause: error }));
    return ok(toOrderModel(data as PersistedOrderRow));
  }

  async findById(id: string): Promise<Result<OrderModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from('orders')
      .select('*, order_items(*)')
      .eq('id', id)
      .limit(1)
      .maybeSingle<PersistedOrderRow>();

    if (error) {
      throw new Error(`Failed to query order by id: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Order', id));
    }

    return ok(this.toOrderModel(data));
  }

  async findByReferenceId(referenceId: string): Promise<Result<OrderModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from('orders')
      .select('*, order_items(*)')
      .eq('reference_id', referenceId)
      .limit(1)
      .maybeSingle<PersistedOrderRow>();

    if (error) {
      throw new Error(`Failed to query order by reference id: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Order', referenceId));
    }

    return ok(this.toOrderModel(data));
  }

  async findByStoreId(
    storeId: string,
    options?: { offset?: number; limit?: number; status?: OrderStatus }
  ): Promise<{ data: OrderModel[]; total: number }> {
    let query = this.supabase
      .from('orders')
      .select('*, order_items(*)', { count: 'exact' })
      .eq('store_id', storeId)
      .order('created_at', { ascending: false });

    if (options?.status) {
      query = query.eq('status', options.status);
    }

    ({ query } = applyPagination(query, {
      offset: options?.offset,
      limit: options?.limit,
    }));

    const { data, error, count } = await query.returns<PersistedOrderRow[]>();

    if (error) {
      throw new Error(`Failed to query orders by store id: ${error.message}`);
    }

    return {
      data: (data ?? []).map((row) => this.toOrderModel(row)),
      total: count ?? 0,
    };
  }

  async findByUserId(
    userId: string,
    options?: { offset?: number; limit?: number; status?: OrderStatus }
  ): Promise<{ data: OrderModel[]; total: number }> {
    let query = this.supabase
      .from('orders')
      .select('*, order_items(*)', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (options?.status) {
      query = query.eq('status', options.status);
    }

    ({ query } = applyPagination(query, {
      offset: options?.offset,
      limit: options?.limit,
    }));

    const { data, error, count } = await query.returns<PersistedOrderRow[]>();

    if (error) {
      throw new Error(`Failed to query orders by user id: ${error.message}`);
    }

    return {
      data: (data ?? []).map((row) => this.toOrderModel(row)),
      total: count ?? 0,
    };
  }

  async save(order: OrderModel, expectedStatus?: OrderStatus): Promise<Result<OrderModel, Error>> {
    const { orderPayload, itemPayloads } = serializeOrderForSave(order);

    // Atomic upsert: order + items in a single transaction via RPC
    const { error } = await this.supabase.rpc('save_order_atomic', {
      p_order: orderPayload,
      p_items: itemPayloads,
      p_expected_status: expectedStatus ?? null,
    });

    if (error) {
      if (error.code === '40001')
        return err(new ConcurrencyError('Order changed. Refresh the order.'));
      return err(new Error('Failed to save order', { cause: error }));
    }

    // Re-fetch the full order to return consistent data
    return this.findById(order.id) as Promise<Result<OrderModel, Error>>;
  }

  async delete(id: string): Promise<Result<void, Error>> {
    const { error } = await this.supabase.from('orders').delete().eq('id', id);

    if (error) {
      return err(new Error(`Failed to delete order: ${error.message}`));
    }

    return ok(undefined);
  }

  async generateReferenceId(storeId: string): Promise<string> {
    const { data, error } = await this.supabase.rpc('next_order_reference', {
      p_store_id: storeId,
    });

    if (error) {
      throw new Error(`Failed to generate reference ID: ${error.message}`);
    }

    return data as string;
  }

  // ---------------------------------------------------------------------------
  // Row → Domain model mapping
  // ---------------------------------------------------------------------------

  private toOrderModel(row: PersistedOrderRow): OrderModel {
    return toOrderModel(row);
  }
}
