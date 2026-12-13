import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { ConfirmOrder } from '@ecomsaas/application/use-cases';
import { SupabasePaymentReconciliationStore } from '@ecomsaas/infrastructure/automation';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../database';
import { OrdersModule } from '../orders';
import { StoresModule } from '../stores';
import { ProductsModule } from '../products';
import { ORDER_REPOSITORY } from '../orders/order.tokens';
import { SupabaseOrderRepository } from '../orders/repositories/supabase-order.repository';
import { CheckoutController } from './checkout.controller';
import { WebhookController } from './webhook.controller';
import { CheckoutService } from './checkout.service';
import { StripePaymentGateway } from './stripe-payment.gateway';
import { SupabaseWebhookEventLog } from './supabase-webhook-event-log';
import { SupabasePaymentRepository } from './supabase-payment.repository';
import { PAYMENT_GATEWAY, WEBHOOK_EVENT_LOG, PAYMENT_REPOSITORY } from './checkout.tokens';

@Module({
  imports: [AuthModule, OrdersModule, StoresModule, ProductsModule],
  controllers: [CheckoutController, WebhookController],
  providers: [
    { provide: 'CHECKOUT_IDS', useFactory: () => createIdGenerator() },
    CheckoutService,
    StripePaymentGateway,
    SupabaseWebhookEventLog,
    SupabasePaymentRepository,
    {
      provide: PAYMENT_GATEWAY,
      useExisting: StripePaymentGateway,
    },
    {
      provide: WEBHOOK_EVENT_LOG,
      useExisting: SupabaseWebhookEventLog,
    },
    {
      provide: PAYMENT_REPOSITORY,
      useExisting: SupabasePaymentRepository,
    },
    {
      provide: ConfirmOrder,
      useFactory: (orderRepo: SupabaseOrderRepository, supabase: SupabaseClient) =>
        new ConfirmOrder(
          orderRepo,
          new SupabasePaymentReconciliationStore(supabase),
          createIdGenerator()
        ),
      inject: [ORDER_REPOSITORY, SUPABASE_CLIENT],
    },
  ],
})
export class CheckoutModule {}
