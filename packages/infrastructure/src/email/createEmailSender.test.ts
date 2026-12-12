import { describe, it, expect } from 'vitest';
import { ConsoleEmailSender } from './ConsoleEmailSender';
import { ResendEmailSender } from './ResendEmailSender';
import { createEmailSender } from './createEmailSender';

describe('createEmailSender', () => {
  it('returns console mode when no API key is configured', () => {
    const result = createEmailSender({});

    expect(result.mode).toBe('console');
    expect(result.sender).toBeInstanceOf(ConsoleEmailSender);
  });

  it('returns resend mode when an API key is configured', () => {
    const result = createEmailSender({
      apiKey: 're_test_key',
      fromEmail: 'ops@example.com',
      fromName: 'Ops',
    });

    expect(result.mode).toBe('resend');
    expect(result.sender).toBeInstanceOf(ResendEmailSender);
  });
});
