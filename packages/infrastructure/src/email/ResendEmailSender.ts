import { createHash } from 'node:crypto';
import type {
  EmailSender,
  EmailMessage,
  EmailResult,
  EmailAddress,
} from '@ecomsaas/application/ports';

/** Strip CR/LF to prevent email header injection. */
function stripCRLF(value: string): string {
  return value.replace(/[\r\n]/g, '');
}

/**
 * Configuration for the Resend email adapter.
 */
export interface ResendEmailConfig {
  /** Resend API key. */
  apiKey: string;
  /** Default "from" address when not specified per-message. */
  defaultFrom: EmailAddress;
  /** Resend API base URL (override for testing). @default 'https://api.resend.com' */
  baseUrl?: string;
  /** Scope database-local event IDs when projects share a provider account. */
  idempotencyScope?: string;
}

/** A request may have reached the provider without a usable receipt. */
export class UncertainEmailDeliveryError extends Error {
  constructor() {
    super('Delivery receipt uncertain');
    this.name = 'UncertainEmailDeliveryError';
  }
}

function receipt(data: unknown): EmailResult {
  if (
    !data ||
    typeof data !== 'object' ||
    !('id' in data) ||
    typeof data.id !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(data.id)
  ) {
    throw new UncertainEmailDeliveryError();
  }
  return { messageId: data.id };
}

/**
 * Email sender using the Resend API.
 *
 * @see https://resend.com/docs/api-reference/emails/send-email
 */
export class ResendEmailSender implements EmailSender {
  private readonly baseUrl: string;

  constructor(private readonly config: ResendEmailConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.resend.com';
  }

  async send(message: EmailMessage, idempotencyKey?: string): Promise<EmailResult> {
    const from = message.from ?? this.config.defaultFrom;

    const body: Record<string, unknown> = {
      from: this.formatAddress(from),
      to: this.formatRecipients(message.to),
      subject: message.subject,
      html: message.html,
    };

    if (message.text) body.text = message.text;
    if (message.replyTo) body.reply_to = this.formatAddress(message.replyTo);
    if (message.tags?.length) {
      body.tags = message.tags.map((tag) => ({ name: tag, value: 'true' }));
    }

    return receipt(await this.post('/emails', body, idempotencyKey));
  }

  async sendBatch(messages: EmailMessage[]): Promise<EmailResult[]> {
    const from = this.config.defaultFrom;

    const batch = messages.map((msg) => ({
      from: this.formatAddress(msg.from ?? from),
      to: this.formatRecipients(msg.to),
      subject: msg.subject,
      html: msg.html,
      ...(msg.text ? { text: msg.text } : {}),
      ...(msg.replyTo ? { reply_to: this.formatAddress(msg.replyTo) } : {}),
      ...(msg.tags?.length ? { tags: msg.tags.map((tag) => ({ name: tag, value: 'true' })) } : {}),
    }));

    const result = await this.post('/emails/batch', batch);
    if (
      !result ||
      typeof result !== 'object' ||
      !('data' in result) ||
      !Array.isArray(result.data) ||
      result.data.length !== batch.length
    ) {
      throw new UncertainEmailDeliveryError();
    }
    return result.data.map(receipt);
  }

  private async post(path: string, payload: unknown, key?: string): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      'Content-Type': 'application/json',
    };
    if (key) {
      // Never put a project URL or raw delivery identifier in a provider header.
      const scope = this.config.idempotencyScope?.replace(/\/+$/, '') ?? '';
      const digest = createHash('sha256')
        .update(JSON.stringify([scope, key]))
        .digest('hex');
      headers['Idempotency-Key'] = `ecomsaas/${digest}`;
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers,
      body: JSON.stringify(payload),
    }).catch(() => {
      throw new UncertainEmailDeliveryError();
    });

    if (response.status === 409) {
      // Resend also uses 409 for changed payloads, which cannot be safely retried.
      const conflict: unknown = await response.json().catch(() => null);
      const concurrent =
        !!conflict &&
        typeof conflict === 'object' &&
        'name' in conflict &&
        conflict.name === 'concurrent_idempotent_requests';
      throw new EmailError(response.status, concurrent);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new EmailError(response.status);
    }

    return response.json().catch(() => {
      throw new UncertainEmailDeliveryError();
    });
  }

  private formatAddress(addr: EmailAddress): string {
    const email = stripCRLF(addr.email);
    const name = addr.name ? stripCRLF(addr.name) : undefined;
    return name ? `${name} <${email}>` : email;
  }

  private formatRecipients(to: EmailAddress | EmailAddress[]): string[] {
    const list = Array.isArray(to) ? to : [to];
    return list.map((r) => this.formatAddress(r));
  }
}

export class EmailError extends Error {
  constructor(
    readonly status: number,
    readonly concurrentRequest = false
  ) {
    super(`Resend API error (${status})`);
    this.name = 'EmailError';
  }
}
