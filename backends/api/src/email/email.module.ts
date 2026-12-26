import { OrderEmailRelay } from './order-email-relay';
import { Global, Module, Logger, Inject, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EmailSender, NotificationDeliveryStore } from '@ecomsaas/application/ports';
import { SupabaseNotificationDeliveryStore } from '@ecomsaas/infrastructure/automation';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { createEmailSender, EmailJobHandlers } from '@ecomsaas/infrastructure/email';
import type { Queue } from '@ecomsaas/infrastructure/queue';
import { SUPABASE_CLIENT } from '../database';
import { JOB_QUEUE } from '../redis';

export const EMAIL_SENDER = Symbol('EMAIL_SENDER');
export const NOTIFICATION_DELIVERY_STORE = Symbol('NOTIFICATION_DELIVERY_STORE');
export { EMAIL_JOBS, emailTemplates } from '@ecomsaas/infrastructure/email';
export type {
  OrderConfirmationJobData,
  OrderStatusUpdateJobData,
} from '@ecomsaas/infrastructure/email';
const logger = new Logger('EmailModule');

@Global()
@Module({
  providers: [
    OrderEmailRelay,
    {
      provide: EMAIL_SENDER,
      useFactory: (config: ConfigService): EmailSender => {
        const { sender, mode } = createEmailSender({
          apiKey: config.get<string>('RESEND_API_KEY'),
          idempotencyScope: config.get<string>('SUPABASE_URL'),
          fromEmail: config.get<string>('EMAIL_FROM') ?? 'noreply@ecomsaas.dev',
          fromName: config.get<string>('EMAIL_FROM_NAME') ?? 'EcomSaaS',
        });

        if (mode === 'console') {
          logger.warn(
            'RESEND_API_KEY not configured — simulating email delivery (only message IDs are logged)'
          );
          return sender;
        }

        logger.log('Resend email sender initialized');
        return sender;
      },
      inject: [ConfigService],
    },
    {
      provide: NOTIFICATION_DELIVERY_STORE,
      useFactory: (supabase: SupabaseClient): NotificationDeliveryStore =>
        new SupabaseNotificationDeliveryStore(supabase),
      inject: [SUPABASE_CLIENT],
    },
  ],
  exports: [OrderEmailRelay, EMAIL_SENDER, NOTIFICATION_DELIVERY_STORE],
})
export class EmailModule implements OnModuleInit {
  constructor(
    @Inject(EMAIL_SENDER) private readonly emailSender: EmailSender,
    @Inject(JOB_QUEUE) private readonly queue: Queue,
    @Inject(NOTIFICATION_DELIVERY_STORE) private readonly deliveryStore: NotificationDeliveryStore,
    @Optional() private readonly config?: ConfigService
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config?.get<string>('EMAIL_CONSUMER_ENABLED') === 'false') {
      logger.log('Email processing delegated to the persistent worker');
      return;
    }
    new EmailJobHandlers(this.emailSender, this.queue, this.deliveryStore, logger).register();
  }
}
