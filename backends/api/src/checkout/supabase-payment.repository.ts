import { Inject, Injectable } from '@nestjs/common';
import type {
  PaymentRepository,
  CheckoutSnapshot,
  CheckoutCancellationStore,
  CheckoutShippingStore,
  ShippingDetails,
} from '@ecomsaas/application/ports';
import { err, ok, type Result } from '@ecomsaas/domain';
import type { Payment, PaymentStatus, CurrencyCode, PaymentMethod } from '@ecomsaas/domain';
import {
  isDuplicateProviderEventError,
  serializePaymentForInsert,
  type SupabaseClient,
} from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../database';

type PaymentRow = {
  id: string;
  order_id: string;
  store_id: string;
  provider: string;
  provider_payment_id: string | null;
  provider_event_id: string | null;
  method: string;
  status: string;
  amount: string; // bigint comes as string from Supabase
  currency: string;
  metadata: unknown;
  created_at: string;
  updated_at: string;
};

function checkoutParams(snapshot: CheckoutSnapshot) {
  return {
    p_order_id: snapshot.orderId,
    p_user_id: snapshot.userId,
    p_store_id: snapshot.storeId,
    p_intent: snapshot.paymentIntentId,
    p_fingerprint: snapshot.fingerprint,
    p_amount: snapshot.amount,
    p_currency: snapshot.currency,
  };
}

@Injectable()
export class SupabasePaymentRepository
  implements PaymentRepository, CheckoutCancellationStore, CheckoutShippingStore
{
  constructor(@Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient) {}

  async correctShipping(
    snapshot: CheckoutSnapshot,
    original: ShippingDetails,
    replacement: ShippingDetails,
    fingerprint: string
  ): Promise<'updated' | 'busy' | 'review'> {
    const { data, error } = await this.supabase.rpc('correct_checkout_shipping', {
      ...checkoutParams(snapshot),
      p_original: original,
      p_replacement: replacement,
      p_next_fingerprint: fingerprint,
    });
    if (error || (data !== 'updated' && data !== 'busy' && data !== 'review'))
      throw new Error('Could not verify shipping update');
    return data;
  }

  async cancellationStep(snapshot: CheckoutSnapshot, step: 'inspect' | 'claim' | 'finish') {
    const { data, error } = await this.supabase.rpc('buyer_checkout_cancellation', {
      ...checkoutParams(snapshot),
      p_step: step,
    });
    if (error) throw new Error('Could not verify cancellation');
    const state: unknown = data;
    switch (state) {
      case 'missing':
      case 'busy':
      case 'review':
      case 'verify':
      case 'recorded':
      case 'ready':
      case 'cancelled':
        return state;
      default:
        throw new Error('Invalid cancellation state');
    }
  }

  async checkCheckoutPayment(
    snapshot: CheckoutSnapshot,
    approvalId?: string,
    previousApproval?: string
  ): Promise<'ready' | 'busy' | 'review'> {
    const { data, error } = await this.supabase.rpc('check_checkout_payment', {
      ...checkoutParams(snapshot),
      p_approval_id: approvalId ?? null,
      p_previous_approval: previousApproval ?? null,
    });
    if (error || (data !== 'ready' && data !== 'busy' && data !== 'review'))
      throw new Error('Could not verify checkout approval');
    return data;
  }

  async attachIntent(orderId: string, userId: string, provider: string, intent: string) {
    const { error } = await this.supabase.rpc('attach_checkout_intent', {
      p_order_id: orderId,
      p_user_id: userId,
      p_provider: provider,
      p_intent: intent,
    });
    if (error) throw new Error('Could not attach checkout intent', { cause: error });
  }
  async record(payment: Payment): Promise<Result<Payment, Error>> {
    const { error } = await this.supabase
      .from('payments')
      .insert(serializePaymentForInsert(payment));

    if (error) {
      if (isDuplicateProviderEventError(payment, error)) {
        return ok(payment);
      }

      return err(new Error(`Failed to record payment: ${error.message}`));
    }

    return ok(payment);
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const { data, error } = await this.supabase
      .from('payments')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: false })
      .returns<PaymentRow[]>();

    if (error) {
      throw new Error(`Failed to query payments: ${error.message}`);
    }

    return (data ?? []).map((row) => this.toPayment(row));
  }

  async updateStatus(id: string, status: PaymentStatus): Promise<Result<void, Error>> {
    const { error } = await this.supabase
      .from('payments')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (error) {
      return err(new Error(`Failed to update payment status: ${error.message}`));
    }

    return ok(undefined);
  }

  private toPayment(row: PaymentRow): Payment {
    return {
      id: row.id,
      orderId: row.order_id,
      storeId: row.store_id,
      provider: row.provider,
      providerPaymentId: row.provider_payment_id ?? undefined,
      providerEventId: row.provider_event_id ?? undefined,
      method: row.method as PaymentMethod,
      status: row.status as PaymentStatus,
      amount: {
        amount: BigInt(row.amount),
        currency: row.currency as CurrencyCode,
      },
      metadata: (row.metadata ?? {}) as Record<string, unknown>,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
