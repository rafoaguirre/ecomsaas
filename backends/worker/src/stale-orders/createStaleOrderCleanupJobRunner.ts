import { ProcessStaleOrderCleanup } from '@ecomsaas/application/use-cases';
import {
  StripePaymentReconciliationGateway,
  SupabaseStaleOrderCleanupStore,
} from '@ecomsaas/infrastructure/automation';
import Stripe from 'stripe';
import { createSupabaseClient } from '@ecomsaas/infrastructure/database';
import type { Logger } from '@ecomsaas/infrastructure/logger';
import type { WorkerConfig } from '../config.js';
import type { StaleOrderCleanupJobRunner } from '../deps.js';

export function createStaleOrderCleanupJobRunner(
  config: WorkerConfig,
  logger: Logger
): StaleOrderCleanupJobRunner | undefined {
  if (!config.supabase) {
    logger.warn(
      'Stale-order cleanup disabled - set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to enable'
    );
    return undefined;
  }

  const supabase = createSupabaseClient({
    url: config.supabase.url,
    key: config.supabase.serviceRoleKey,
  });

  return new ProcessStaleOrderCleanup(
    new SupabaseStaleOrderCleanupStore(supabase),
    config.stripe
      ? new StripePaymentReconciliationGateway(new Stripe(config.stripe.secretKey))
      : undefined
  );
}
