import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import {
  ProcessLowStockAlerts,
  ProcessPaymentReconciliation,
  ProcessStaleOrderCleanup,
} from '@ecomsaas/application/use-cases';
import type { EmailSender, NotificationDeliveryStore } from '@ecomsaas/application/ports';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import {
  EmailLowStockAlertNotifier,
  StripePaymentReconciliationGateway,
  SupabaseLowStockAlertSource,
  SupabasePaymentReconciliationStore,
  SupabaseStaleOrderCleanupStore,
} from '@ecomsaas/infrastructure/automation';
import { SUPABASE_CLIENT } from '../database';
import { EMAIL_SENDER, NOTIFICATION_DELIVERY_STORE } from '../email';
import { AutomationInvokerGuard } from './automation-invoker.guard';
import { InternalJobsController } from './internal-jobs.controller';

@Module({
  controllers: [InternalJobsController],
  providers: [
    AutomationInvokerGuard,
    {
      provide: ProcessPaymentReconciliation,
      useFactory: (supabase: SupabaseClient, config: ConfigService) => {
        return new ProcessPaymentReconciliation(
          new SupabasePaymentReconciliationStore(supabase),
          new StripePaymentReconciliationGateway(
            new Stripe(config.getOrThrow<string>('STRIPE_SECRET_KEY'))
          ),
          createIdGenerator()
        );
      },
      inject: [SUPABASE_CLIENT, ConfigService],
    },
    {
      provide: ProcessLowStockAlerts,
      useFactory: (
        supabase: SupabaseClient,
        emailSender: EmailSender,
        deliveryStore: NotificationDeliveryStore
      ) => {
        return new ProcessLowStockAlerts(
          new SupabaseLowStockAlertSource(supabase),
          new EmailLowStockAlertNotifier(emailSender),
          deliveryStore
        );
      },
      inject: [SUPABASE_CLIENT, EMAIL_SENDER, NOTIFICATION_DELIVERY_STORE],
    },
    {
      provide: ProcessStaleOrderCleanup,
      useFactory: (supabase: SupabaseClient, config: ConfigService) => {
        return new ProcessStaleOrderCleanup(
          new SupabaseStaleOrderCleanupStore(supabase),
          new StripePaymentReconciliationGateway(
            new Stripe(config.getOrThrow<string>('STRIPE_SECRET_KEY'))
          )
        );
      },
      inject: [SUPABASE_CLIENT, ConfigService],
    },
  ],
})
export class InternalJobsModule {}
