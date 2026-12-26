export interface NotificationDeliveryClaim {
  readonly channel: string;
  readonly idempotencyKey: string;
  readonly leaseSeconds?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface NotificationDeliveryFailure extends NotificationDeliveryClaim {
  readonly leaseToken: string;
  readonly errorMessage: string;
  /** Hold this delivery for operator review even if another job is already queued. */
  readonly suspendRetries?: boolean;
}

export type NotificationDeliveryClaimResult =
  | { readonly status: 'claimed'; readonly leaseToken: string }
  | { readonly status: 'already_sent' }
  | { readonly status: 'busy'; readonly retryAfterSeconds: number };

export class NotificationDeliveryBusyError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Notification delivery is leased by another attempt');
    this.name = 'NotificationDeliveryBusyError';
  }
}

/**
 * Port for durable cross-instance delivery idempotency.
 *
 * A busy lease must be retried after expiry; only already_sent is a duplicate.
 * Lease tokens fence completion writes from superseded delivery attempts.
 */
export interface NotificationDeliveryStore {
  claim(input: NotificationDeliveryClaim): Promise<NotificationDeliveryClaimResult>;
  markDelivered(input: NotificationDeliveryClaim & { readonly leaseToken: string }): Promise<void>;
  markFailed(input: NotificationDeliveryFailure): Promise<void>;
}
