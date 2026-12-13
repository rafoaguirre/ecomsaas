import type { EmailSender, EmailMessage, EmailResult } from '@ecomsaas/application/ports';

/**
 * Simulate delivery without exposing customer data to logs.
 * Useful for local development and testing.
 */
export class ConsoleEmailSender implements EmailSender {
  private idCounter = 0;
  constructor(private readonly options: { captureForTests?: boolean } = {}) {}

  /** Sent messages kept in memory for test assertions. */
  readonly sent: Array<EmailMessage & { messageId: string }> = [];

  async send(message: EmailMessage): Promise<EmailResult> {
    const messageId = `console-${++this.idCounter}`;

    console.log('Email delivery simulated', messageId);
    if (this.options.captureForTests) this.sent.push({ ...message, messageId });
    return { messageId };
  }

  async sendBatch(messages: EmailMessage[]): Promise<EmailResult[]> {
    const results: EmailResult[] = [];
    for (const msg of messages) {
      results.push(await this.send(msg));
    }
    return results;
  }
}
