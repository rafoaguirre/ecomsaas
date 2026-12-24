import type {
  EmailSender,
  EmailMessage,
  NotificationDeliveryStore,
} from '@ecomsaas/application/ports';
import { NotificationDeliveryBusyError } from '@ecomsaas/application/ports';
import type { JobConsumerRegistry } from '../queue';
import { PermanentJobError } from '../queue/PermanentJobError';
import { EmailError } from './ResendEmailSender';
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
        await this.emailSender.send(job.data);
      } catch (error) {
        throw deliveryFailure(error);
      }
      this.logger.log('Email job processed');
    });

    // Order confirmation handler
    this.queue.process<OrderConfirmationJobData>(EMAIL_JOBS.ORDER_CONFIRMATION, async (job) => {
      await this.sendIdempotentEmail({
        channel: 'email.order-confirmation',
        idempotencyKey: job.data.idempotencyKey,
        metadata: {
          orderRef: job.data.orderRef,
          recipientEmail: job.data.customerEmail,
        },
        onDuplicate: () => this.logger.log('Skipping duplicate order confirmation'),
        onSuccess: () => this.logger.log('Order confirmation sent'),
        send: async () => {
          const html = emailTemplates.orderConfirmation({
            customerName: job.data.customerName,
            orderRef: job.data.orderRef,
            totalFormatted: job.data.totalFormatted,
            items: job.data.items,
            orderUrl: job.data.orderUrl,
          });

          await this.emailSender.send({
            to: { email: job.data.customerEmail, name: job.data.customerName },
            subject: `Order Confirmed — ${job.data.orderRef}`,
            html,
            tags: ['order-confirmation', 'transactional'],
          });
        },
      });
    });

    // Order status update handler
    this.queue.process<OrderStatusUpdateJobData>(EMAIL_JOBS.ORDER_STATUS_UPDATE, async (job) => {
      await this.sendIdempotentEmail({
        channel: 'email.order-status-update',
        idempotencyKey: job.data.idempotencyKey,
        metadata: {
          orderRef: job.data.orderRef,
          recipientEmail: job.data.customerEmail,
          nextStatus: job.data.newStatus,
        },
        onDuplicate: () => this.logger.log('Skipping duplicate status update'),
        onSuccess: () => this.logger.log('Order status email sent'),
        send: async () => {
          const html = emailTemplates.orderStatusUpdate({
            customerName: job.data.customerName,
            orderRef: job.data.orderRef,
            previousStatus: job.data.previousStatus,
            newStatus: job.data.newStatus,
            message: job.data.message,
            orderUrl: job.data.orderUrl,
          });

          await this.emailSender.send({
            to: { email: job.data.customerEmail, name: job.data.customerName },
            subject: `Order ${job.data.orderRef} — ${job.data.newStatus}`,
            html,
            tags: ['order-status-update', 'transactional'],
          });
        },
      });
    });

    this.logger.log('Email job handlers registered');
  }

  private async sendIdempotentEmail(input: {
    channel: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
    onDuplicate: () => void;
    onSuccess: () => void;
    send: () => Promise<void>;
  }): Promise<void> {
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
      input.onDuplicate();
      return;
    }

    let accepted = false;
    try {
      await input.send();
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
      await this.deliveryStore.markFailed({
        leaseToken: claimed.leaseToken,
        channel: input.channel,
        idempotencyKey: input.idempotencyKey,
        errorMessage: failure.message,
        suspendRetries: failure instanceof PermanentJobError,
        metadata: input.metadata,
      });
      throw failure;
    }
    input.onSuccess();
  }
}

function deliveryFailure(error: unknown): Error {
  if (error instanceof EmailError) {
    const message = `Email provider HTTP ${error.status}`;
    if ([400, 401, 403, 404, 422].includes(error.status)) return new PermanentJobError(message);
    return new Error(message);
  }
  return new Error('Email delivery failed');
}
