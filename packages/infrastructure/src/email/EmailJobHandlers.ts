import type {
  EmailSender,
  EmailMessage,
  NotificationDeliveryStore,
} from '@ecomsaas/application/ports';
import { NotificationDeliveryBusyError } from '@ecomsaas/application/ports';
import type { JobConsumerRegistry, Job } from '../queue';
import { traceCommerce } from '../tracing/CommerceTrace';
import { PermanentJobError } from '../queue/PermanentJobError';
import { EmailError, UncertainEmailDeliveryError } from './ResendEmailSender';
import { emailTemplates } from './templates';

/** Job names for email-related background work. */
export const EMAIL_JOBS = {
  SEND: 'email.send',
  ORDER_CONFIRMATION: 'email.order-confirmation',
  ORDER_STATUS_UPDATE: 'email.order-status-update',
} as const;

export interface OrderConfirmationJobData {
  customerEmail: string;
  customerName: string;
  orderRef: string;
  totalFormatted: string;
  items: Array<{ name: string; quantity: number; priceFormatted: string }>;
  orderUrl?: string;
  /** Idempotency key — skip if already processed. */
  idempotencyKey: string;
}

export interface OrderStatusUpdateJobData {
  customerEmail: string;
  customerName: string;
  orderRef: string;
  previousStatus: string;
  newStatus: string;
  message?: string;
  orderUrl?: string;
  idempotencyKey: string;
}

/** Shared handlers for the inline demo API and the persistent email worker. */
export class EmailJobHandlers {
  constructor(
    private readonly emailSender: EmailSender,
    private readonly queue: JobConsumerRegistry,
    private readonly deliveryStore: NotificationDeliveryStore,
    private readonly logger: { log(message: string): void }
  ) {}
  register(): void {
    // Generic send handler
    this.queue.process<EmailMessage>(EMAIL_JOBS.SEND, async (job) => {
      try {
        await this.emailSender.send(job.data, `${EMAIL_JOBS.SEND}/${job.timestamp}/${job.id}`);
      } catch (error) {
        throw deliveryFailure(error);
      }
      this.logger.log('Email job processed');
    });

    // Order confirmation handler
    this.queue.process<OrderConfirmationJobData>(EMAIL_JOBS.ORDER_CONFIRMATION, async (job) => {
      await this.deliver(job, {
        channel: EMAIL_JOBS.ORDER_CONFIRMATION,
        idempotencyKey: job.data.idempotencyKey,
        metadata: {
          orderRef: job.data.orderRef,
          recipientEmail: job.data.customerEmail,
        },
        message: () => {
          const html = emailTemplates.orderConfirmation({
            customerName: job.data.customerName,
            orderRef: job.data.orderRef,
            totalFormatted: job.data.totalFormatted,
            items: job.data.items,
            orderUrl: job.data.orderUrl,
          });

          return {
            to: { email: job.data.customerEmail, name: job.data.customerName },
            subject: `Order Confirmed — ${job.data.orderRef}`,
            html,
            tags: ['order-confirmation', 'transactional'],
          };
        },
      });
    });

    // Order status update handler
    this.queue.process<OrderStatusUpdateJobData>(EMAIL_JOBS.ORDER_STATUS_UPDATE, async (job) => {
      await this.deliver(job, {
        channel: EMAIL_JOBS.ORDER_STATUS_UPDATE,
        idempotencyKey: job.data.idempotencyKey,
        metadata: {
          orderRef: job.data.orderRef,
          recipientEmail: job.data.customerEmail,
          nextStatus: job.data.newStatus,
        },
        message: () => {
          const html = emailTemplates.orderStatusUpdate({
            customerName: job.data.customerName,
            orderRef: job.data.orderRef,
            previousStatus: job.data.previousStatus,
            newStatus: job.data.newStatus,
            message: job.data.message,
            orderUrl: job.data.orderUrl,
          });

          return {
            to: { email: job.data.customerEmail, name: job.data.customerName },
            subject: `Order ${job.data.orderRef} — ${job.data.newStatus}`,
            html,
            tags: ['order-status-update', 'transactional'],
          };
        },
      });
    });

    this.logger.log('Email job handlers registered');
  }

  private async deliver(job: Job, input: OrderEmail): Promise<void> {
    const links = {
      notification: input.idempotencyKey,
      emailJob: job.id,
      attemptNumber: job.attempts + 1,
    };
    traceCommerce('notification.delivery', 'started', links);
    try {
      const outcome = await this.sendIdempotentEmail(input);
      traceCommerce('notification.delivery', outcome, links);
    } catch (error) {
      // A separate bundle can own the delivery store. Match the same retry
      // signals as the queue, without retaining the exception in the trace.
      const outcome =
        error instanceof Error && error.name === 'PermanentJobError'
          ? error.message === 'Delivery hold could not be recorded'
            ? 'hold_failed'
            : 'held'
          : error instanceof Error && error.name === 'NotificationDeliveryBusyError'
            ? 'deferred'
            : 'error';
      traceCommerce('notification.delivery', outcome, links);
      throw error;
    }
  }

  private async sendIdempotentEmail(input: OrderEmail): Promise<'duplicate' | 'sent'> {
    const claimed = await this.deliveryStore.claim({
      channel: input.channel,
      idempotencyKey: input.idempotencyKey,
      leaseSeconds: 300,
      metadata: input.metadata,
    });

    if (claimed.status === 'busy') {
      throw new NotificationDeliveryBusyError(claimed.retryAfterSeconds);
    }
    if (claimed.status === 'already_sent') {
      return 'duplicate';
    }

    let accepted = false;
    try {
      // Queue IDs and lease tokens change when the outbox re-dispatches an event.
      await this.emailSender.send(input.message(), `${input.channel}/${input.idempotencyKey}`);
      accepted = true;
      await this.deliveryStore.markDelivered({
        leaseToken: claimed.leaseToken,
        channel: input.channel,
        idempotencyKey: input.idempotencyKey,
      });
    } catch (error) {
      const failure = accepted
        ? new PermanentJobError('Delivery receipt uncertain')
        : deliveryFailure(error);
      const suspendRetries = failure instanceof PermanentJobError;
      try {
        await this.deliveryStore.markFailed({
          leaseToken: claimed.leaseToken,
          channel: input.channel,
          idempotencyKey: input.idempotencyKey,
          errorMessage: failure.message,
          suspendRetries,
          metadata: input.metadata,
        });
      } catch {
        // A failed database write must not turn an uncertain send into a queue retry.
        if (suspendRetries) throw new PermanentJobError('Delivery hold could not be recorded');
        throw new Error('Delivery failure could not be recorded');
      }
      throw failure;
    }
    return 'sent';
  }
}

interface OrderEmail {
  channel: string;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  message: () => EmailMessage;
}

function deliveryFailure(error: unknown): Error {
  if (error instanceof UncertainEmailDeliveryError) {
    return new PermanentJobError('Delivery receipt uncertain');
  }
  if (error instanceof EmailError) {
    const message = `Email provider HTTP ${error.status}`;
    if ([400, 401, 403, 404, 409, 422].includes(error.status) && !error.concurrentRequest) {
      return new PermanentJobError(message);
    }
    return new Error(message);
  }
  return new Error('Email delivery failed');
}
