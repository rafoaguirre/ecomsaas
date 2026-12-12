import Stripe from 'stripe';
import { ProcessPaymentReconciliation } from '@ecomsaas/application/use-cases';
import {
  StripePaymentReconciliationGateway,
  SupabasePaymentReconciliationStore,
} from '@ecomsaas/infrastructure/automation';
import { createSupabaseClient } from '@ecomsaas/infrastructure/database';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import type { Logger } from '@ecomsaas/infrastructure/logger';
import type { WorkerConfig } from '../config.js';
import type { PaymentReconciliationJobRunner } from '../deps.js';

export function createPaymentReconciliationJobRunner(
  config: WorkerConfig,
  logger: Logger
): PaymentReconciliationJobRunner | undefined {
  if (!config.supabase) {
    logger.warn(
      'Payment reconciliation disabled - set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to enable'
    );
    return undefined;
  }

  if (!config.stripe) {
    logger.warn('Payment reconciliation disabled - set STRIPE_SECRET_KEY to enable');
    return undefined;
  }

  const supabase = createSupabaseClient({
    url: config.supabase.url,
    key: config.supabase.serviceRoleKey,
  });

  const stripe = new Stripe(config.stripe.secretKey);

  return new ProcessPaymentReconciliation(
    new SupabasePaymentReconciliationStore(supabase),
    new StripePaymentReconciliationGateway(stripe),
    createIdGenerator()
  );
}
