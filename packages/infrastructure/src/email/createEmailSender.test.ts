import { describe, it, expect, vi } from 'vitest';
import { ConsoleEmailSender } from './ConsoleEmailSender';
import { ResendEmailSender } from './ResendEmailSender';
import { createEmailSender } from './createEmailSender';

describe('createEmailSender', () => {
  it('returns console mode when no API key is configured', () => {
    const result = createEmailSender({});

    expect(result.mode).toBe('console');
    expect(result.sender).toBeInstanceOf(ConsoleEmailSender);
  });

  it('does not retain or print customer data in the default fallback', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { sender } = createEmailSender({});
      await sender.send({
        to: { email: 'buyer@example.test', name: 'Test Buyer' },
        subject: 'Order',
        html: '<p>Private</p>',
      });
      expect(log).toHaveBeenCalledExactlyOnceWith('Email delivery simulated', 'console-1');
      expect((sender as ConsoleEmailSender).sent).toEqual([]);
    } finally {
      log.mockRestore();
    }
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
