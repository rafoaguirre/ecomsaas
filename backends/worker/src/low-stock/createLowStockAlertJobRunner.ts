import { ProcessLowStockAlerts } from '@ecomsaas/application/use-cases';
import {
  EmailLowStockAlertNotifier,
  SupabaseNotificationDeliveryStore,
  SupabaseLowStockAlertSource,
} from '@ecomsaas/infrastructure/automation';
import { createSupabaseClient } from '@ecomsaas/infrastructure/database';
import { createEmailSender } from '@ecomsaas/infrastructure/email';
import type { Logger } from '@ecomsaas/infrastructure/logger';
import type { WorkerConfig } from '../config.js';
import type { LowStockAlertJobRunner } from '../deps.js';

export function createLowStockAlertJobRunner(
  config: WorkerConfig,
  logger: Logger
): LowStockAlertJobRunner | undefined {
  if (!config.supabase) {
    logger.warn(
      'Low-stock alerts disabled - set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to enable'
    );
    return undefined;
  }

  const supabase = createSupabaseClient({
    url: config.supabase.url,
    key: config.supabase.serviceRoleKey,
  });

  const { sender, mode } = createEmailSender({
    apiKey: config.email.apiKey,
    fromEmail: config.email.fromEmail,
    fromName: config.email.fromName,
  });

  if (mode === 'console') {
    logger.warn(
      'Low-stock alerts using console email sender - configure RESEND_API_KEY to send real emails'
    );
  } else {
    logger.info('Low-stock alerts email sender initialized');
  }

  return new ProcessLowStockAlerts(
    new SupabaseLowStockAlertSource(supabase),
    new EmailLowStockAlertNotifier(sender),
    new SupabaseNotificationDeliveryStore(supabase)
  );
}
