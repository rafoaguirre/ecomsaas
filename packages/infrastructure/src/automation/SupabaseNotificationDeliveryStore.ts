import type {
  NotificationDeliveryFailure,
  NotificationDeliveryClaimResult,
  NotificationDeliveryStore,
} from '@ecomsaas/application/ports';
import { PermanentJobError } from '../queue/PermanentJobError';
import type { SupabaseClient } from '../database';

export class SupabaseNotificationDeliveryStore implements NotificationDeliveryStore {
  constructor(private readonly supabase: SupabaseClient) {}

  async claim(input: {
    channel: string;
    idempotencyKey: string;
    leaseSeconds?: number;
    metadata?: Record<string, unknown>;
  }): Promise<NotificationDeliveryClaimResult> {
    const { data, error } = await this.supabase.rpc('claim_notification_delivery_v2', {
      p_channel: input.channel,
      p_idempotency_key: input.idempotencyKey,
      p_lease_seconds: input.leaseSeconds ?? 300,
      p_metadata: input.metadata ?? {},
    });

    if (error) {
      throw new Error('Failed to claim notification delivery');
    }

    if (data?.status === 'claimed' && typeof data.leaseToken === 'string') {
      return { status: 'claimed', leaseToken: data.leaseToken };
    }
    if (data?.status === 'held') throw new PermanentJobError('Delivery held for review');
    if (data?.status === 'already_sent') return { status: 'already_sent' };
    if (
      data?.status === 'busy' &&
      Number.isFinite(data.retryAfterSeconds) &&
      data.retryAfterSeconds > 0
    ) {
      return { status: 'busy', retryAfterSeconds: data.retryAfterSeconds };
    }
    throw new Error('Invalid notification claim result; apply notification recovery migration');
  }

  async markDelivered(input: {
    channel: string;
    idempotencyKey: string;
    leaseToken: string;
  }): Promise<void> {
    const { data, error } = await this.supabase
      .from('notification_deliveries')
      .update({
        status: 'sent',
        delivered_at: new Date().toISOString(),
        last_error: null,
      })
      .eq('channel', input.channel)
      .eq('idempotency_key', input.idempotencyKey)
      .eq('claim_token', input.leaseToken)
      .eq('status', 'pending')
      .select('id');

    if (error) {
      throw new Error('Failed to mark notification delivery as sent');
    }
    if (!data?.length) throw new Error('Notification delivery lease was lost');
  }

  async markFailed(input: NotificationDeliveryFailure): Promise<void> {
    const { data, error } = await this.supabase
      .from('notification_deliveries')
      .update({
        status: 'failed',
        last_error: input.errorMessage,
        ...(input.suspendRetries ? { email_suspended: true } : {}),
      })
      .eq('channel', input.channel)
      .eq('idempotency_key', input.idempotencyKey)
      .eq('claim_token', input.leaseToken)
      .eq('status', 'pending')
      .select('id');

    if (error) {
      throw new Error('Failed to mark notification delivery as failed');
    }
    if (!data?.length) throw new Error('Notification delivery lease was lost');
  }
}
