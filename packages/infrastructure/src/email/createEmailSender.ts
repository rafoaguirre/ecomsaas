import type { EmailSender } from '@ecomsaas/application/ports';
import { ConsoleEmailSender } from './ConsoleEmailSender';
import { ResendEmailSender } from './ResendEmailSender';

export interface CreateEmailSenderOptions {
  readonly apiKey?: string;
  readonly fromEmail?: string;
  readonly fromName?: string;
  readonly idempotencyScope?: string;
}

export interface CreatedEmailSender {
  readonly sender: EmailSender;
  readonly mode: 'console' | 'resend';
}

export function createEmailSender(options: CreateEmailSenderOptions): CreatedEmailSender {
  const fromEmail = options.fromEmail ?? 'noreply@ecomsaas.dev';
  const fromName = options.fromName ?? 'EcomSaaS';

  if (!options.apiKey) {
    return {
      sender: new ConsoleEmailSender(),
      mode: 'console',
    };
  }

  return {
    sender: new ResendEmailSender({
      apiKey: options.apiKey,
      idempotencyScope: options.idempotencyScope,
      defaultFrom: { email: fromEmail, name: fromName },
    }),
    mode: 'resend',
  };
}
