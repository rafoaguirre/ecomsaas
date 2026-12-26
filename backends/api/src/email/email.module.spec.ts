import { describe, expect, it, vi, beforeEach } from 'vitest';

// Inline mocks — avoid importing NestJS DI internals
function createMockEmailSender() {
  return {
    send: vi.fn().mockResolvedValue({ messageId: 'test-1' }),
    sendBatch: vi.fn().mockResolvedValue([{ messageId: 'test-1' }]),
  };
}

function createMockQueue() {
  const handlers = new Map<string, (job: any) => Promise<void>>();
  return {
    add: vi.fn().mockResolvedValue('job-1'),
    process: vi.fn((name: string, handler: (job: any) => Promise<void>) => {
      handlers.set(name, handler);
    }),
    size: vi.fn().mockResolvedValue(0),
    clear: vi.fn(),
    close: vi.fn(),
    _handlers: handlers,
  };
}

function createMockDeliveryStore() {
  return {
    claim: vi.fn().mockResolvedValue({ status: 'claimed', leaseToken: 'lease-1' }),
    markDelivered: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
  };
}

// Import after mocks
import { EmailError } from '@ecomsaas/infrastructure/email';
import { EmailModule, EMAIL_JOBS } from './email.module';

describe('EmailModule', () => {
  it('delegates consumption to the persistent worker when configured', async () => {
    const queue = createMockQueue();
    const module = new EmailModule(
      createMockEmailSender() as any,
      queue as any,
      createMockDeliveryStore() as any,
      { get: () => 'false' } as any
    );
    await module.onModuleInit();
    expect(queue.process).not.toHaveBeenCalled();
  });
  let emailSender: ReturnType<typeof createMockEmailSender>;
  let queue: ReturnType<typeof createMockQueue>;
  let deliveryStore: ReturnType<typeof createMockDeliveryStore>;
  let emailModule: EmailModule;

  beforeEach(() => {
    emailSender = createMockEmailSender();
    queue = createMockQueue();
    deliveryStore = createMockDeliveryStore();
    emailModule = new EmailModule(emailSender as any, queue as any, deliveryStore as any);
  });

  it('should register all email job handlers on init', async () => {
    await emailModule.onModuleInit();

    expect(queue.process).toHaveBeenCalledTimes(3);
    expect(queue.process).toHaveBeenCalledWith(EMAIL_JOBS.SEND, expect.any(Function));
    expect(queue.process).toHaveBeenCalledWith(EMAIL_JOBS.ORDER_CONFIRMATION, expect.any(Function));
    expect(queue.process).toHaveBeenCalledWith(
      EMAIL_JOBS.ORDER_STATUS_UPDATE,
      expect.any(Function)
    );
  });

  it('should send email via generic SEND handler', async () => {
    await emailModule.onModuleInit();

    const handler = queue._handlers.get(EMAIL_JOBS.SEND)!;
    await handler({
      id: 'j1',
      name: EMAIL_JOBS.SEND,
      data: {
        to: { email: 'test@example.com' },
        subject: 'Hello',
        html: '<p>Hi</p>',
      },
      attempts: 1,
      timestamp: Date.now(),
    });

    expect(emailSender.send).toHaveBeenCalledTimes(1);
    expect(emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Hello' }),
      expect.stringMatching(/^email\.send\/\d+\/j1$/)
    );
  });

  it('should send order confirmation email', async () => {
    await emailModule.onModuleInit();

    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_CONFIRMATION)!;
    await handler({
      id: 'j2',
      name: EMAIL_JOBS.ORDER_CONFIRMATION,
      data: {
        customerEmail: 'buyer@example.com',
        customerName: 'Jane',
        orderRef: 'ORD-123',
        totalFormatted: '$100.00',
        items: [{ name: 'Widget', quantity: 1, priceFormatted: '$100.00' }],
        idempotencyKey: 'order-confirm-ORD-123',
      },
      attempts: 1,
      timestamp: Date.now(),
    });

    expect(emailSender.send).toHaveBeenCalledTimes(1);
    const sentMsg = emailSender.send.mock.calls[0]![0];
    expect(sentMsg.subject).toContain('ORD-123');
    expect(sentMsg.html).toContain('Order Confirmed');
    expect(sentMsg.to).toEqual({ email: 'buyer@example.com', name: 'Jane' });
    expect(sentMsg.tags).toContain('order-confirmation');
    expect(deliveryStore.claim).toHaveBeenCalledWith({
      channel: 'email.order-confirmation',
      idempotencyKey: 'order-confirm-ORD-123',
      leaseSeconds: 300,
      metadata: {
        orderRef: 'ORD-123',
        recipientEmail: 'buyer@example.com',
      },
    });
    expect(deliveryStore.markDelivered).toHaveBeenCalledWith({
      leaseToken: 'lease-1',
      channel: 'email.order-confirmation',
      idempotencyKey: 'order-confirm-ORD-123',
    });
  });

  it('should skip duplicate order confirmation (idempotency)', async () => {
    await emailModule.onModuleInit();

    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_CONFIRMATION)!;
    const job = {
      id: 'j3',
      name: EMAIL_JOBS.ORDER_CONFIRMATION,
      data: {
        customerEmail: 'buyer@example.com',
        customerName: 'Jane',
        orderRef: 'ORD-DEDUP',
        totalFormatted: '$50.00',
        items: [{ name: 'Item', quantity: 1, priceFormatted: '$50.00' }],
        idempotencyKey: 'dedup-key-123',
      },
      attempts: 1,
      timestamp: Date.now(),
    };

    deliveryStore.claim
      .mockResolvedValueOnce({ status: 'claimed', leaseToken: 'lease-1' })
      .mockResolvedValueOnce({ status: 'already_sent' });

    // First call should send
    await handler(job);
    expect(emailSender.send).toHaveBeenCalledTimes(1);

    // Second call with same key should be skipped
    await handler(job);
    expect(emailSender.send).toHaveBeenCalledTimes(1);
    expect(deliveryStore.markDelivered).toHaveBeenCalledTimes(1);
  });

  it('should send order status update email', async () => {
    await emailModule.onModuleInit();

    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_STATUS_UPDATE)!;
    await handler({
      id: 'j4',
      name: EMAIL_JOBS.ORDER_STATUS_UPDATE,
      data: {
        customerEmail: 'buyer@example.com',
        customerName: 'John',
        orderRef: 'ORD-456',
        previousStatus: 'Processing',
        newStatus: 'Shipped',
        message: 'Tracking: ABC123',
        idempotencyKey: 'status-ORD-456-shipped',
      },
      attempts: 1,
      timestamp: Date.now(),
    });

    expect(emailSender.send).toHaveBeenCalledTimes(1);
    const sentMsg = emailSender.send.mock.calls[0]![0];
    expect(sentMsg.subject).toContain('Shipped');
    expect(sentMsg.html).toContain('Order Update');
    expect(sentMsg.html).toContain('Shipped');
    expect(sentMsg.tags).toContain('order-status-update');
    expect(deliveryStore.claim).toHaveBeenCalledWith({
      channel: 'email.order-status-update',
      idempotencyKey: 'status-ORD-456-shipped',
      leaseSeconds: 300,
      metadata: {
        orderRef: 'ORD-456',
        recipientEmail: 'buyer@example.com',
        nextStatus: 'Shipped',
      },
    });
    expect(deliveryStore.markDelivered).toHaveBeenCalledWith({
      leaseToken: 'lease-1',
      channel: 'email.order-status-update',
      idempotencyKey: 'status-ORD-456-shipped',
    });
  });

  it('should skip duplicate order status update', async () => {
    await emailModule.onModuleInit();

    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_STATUS_UPDATE)!;
    const job = {
      id: 'j5',
      name: EMAIL_JOBS.ORDER_STATUS_UPDATE,
      data: {
        customerEmail: 'buyer@example.com',
        customerName: 'John',
        orderRef: 'ORD-789',
        previousStatus: 'Pending',
        newStatus: 'Confirmed',
        idempotencyKey: 'status-dedup-789',
      },
      attempts: 1,
      timestamp: Date.now(),
    };

    deliveryStore.claim
      .mockResolvedValueOnce({ status: 'claimed', leaseToken: 'lease-1' })
      .mockResolvedValueOnce({ status: 'already_sent' });

    await handler(job);
    expect(emailSender.send).toHaveBeenCalledTimes(1);

    await handler(job);
    expect(emailSender.send).toHaveBeenCalledTimes(1);
    expect(deliveryStore.markDelivered).toHaveBeenCalledTimes(1);
  });

  const statusJob = {
    data: {
      customerEmail: 'buyer@example.test',
      customerName: 'Buyer',
      orderRef: 'test',
      previousStatus: 'NEW',
      newStatus: 'PLACED',
      idempotencyKey: 'status-key',
    },
  };

  it.each([403, 422, 429, 503])(
    'handles provider HTTP %i with a sanitized failure',
    async (status) => {
      await emailModule.onModuleInit();
      const handler = queue._handlers.get(EMAIL_JOBS.ORDER_STATUS_UPDATE)!;
      const terminal = status === 403 || status === 422;
      emailSender.send.mockRejectedValueOnce(new EmailError(status));
      await expect(handler(statusJob)).rejects.toMatchObject({
        name: terminal ? 'PermanentJobError' : 'Error',
      });
      expect(deliveryStore.markFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          leaseToken: 'lease-1',
          errorMessage: `Email provider HTTP ${status}`,
          suspendRetries: terminal,
        })
      );
    }
  );

  it('holds uncertain receipts after provider acceptance', async () => {
    await emailModule.onModuleInit();
    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_STATUS_UPDATE)!;
    deliveryStore.markDelivered.mockRejectedValueOnce(new Error('private detail'));
    await expect(handler(statusJob)).rejects.toMatchObject({ name: 'PermanentJobError' });
    expect(deliveryStore.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ suspendRetries: true, errorMessage: 'Delivery receipt uncertain' })
    );
  });

  it('marks delivery as failed when the send step throws', async () => {
    await emailModule.onModuleInit();
    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_CONFIRMATION)!;
    emailSender.send.mockRejectedValueOnce(new Error('mailer down'));

    await expect(
      handler({
        id: 'j6',
        name: EMAIL_JOBS.ORDER_CONFIRMATION,
        data: {
          customerEmail: 'buyer@example.com',
          customerName: 'Jane',
          orderRef: 'ORD-FAIL',
          totalFormatted: '$12.00',
          items: [{ name: 'Widget', quantity: 1, priceFormatted: '$12.00' }],
          idempotencyKey: 'order-confirm-failure',
        },
        attempts: 1,
        timestamp: Date.now(),
      })
    ).rejects.toThrow('Email delivery failed');

    expect(deliveryStore.markFailed).toHaveBeenCalledWith({
      leaseToken: 'lease-1',
      channel: 'email.order-confirmation',
      idempotencyKey: 'order-confirm-failure',
      errorMessage: 'Email delivery failed',
      suspendRetries: false,
      metadata: {
        orderRef: 'ORD-FAIL',
        recipientEmail: 'buyer@example.com',
      },
    });
  });

  it('retries an unsent delivery after a crashed worker lease expires', async () => {
    await emailModule.onModuleInit();
    const handler = queue._handlers.get(EMAIL_JOBS.ORDER_CONFIRMATION)!;
    const job = {
      data: {
        customerEmail: 'buyer@example.com',
        customerName: 'Jane',
        orderRef: 'ORD-LEASE',
        totalFormatted: '$12.00',
        items: [],
        idempotencyKey: 'crashed-worker',
      },
    };
    deliveryStore.claim
      .mockResolvedValueOnce({ status: 'busy', retryAfterSeconds: 240 })
      .mockResolvedValueOnce({ status: 'claimed', leaseToken: 'recovered-lease' });
    await expect(handler(job)).rejects.toMatchObject({
      name: 'NotificationDeliveryBusyError',
      retryAfterSeconds: 240,
    });
    expect(emailSender.send).not.toHaveBeenCalled();
    expect(deliveryStore.markDelivered).not.toHaveBeenCalled();
    await handler(job);
    expect(emailSender.send).toHaveBeenCalledTimes(1);
    expect(deliveryStore.markDelivered).toHaveBeenCalledWith({
      channel: 'email.order-confirmation',
      idempotencyKey: 'crashed-worker',
      leaseToken: 'recovered-lease',
    });
  });
});
