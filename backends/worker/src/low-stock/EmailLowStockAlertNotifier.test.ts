import { describe, it, expect, vi } from 'vitest';
import type { EmailSender } from '@ecomsaas/application/ports';
import { EmailLowStockAlertNotifier } from './EmailLowStockAlertNotifier.js';

describe('EmailLowStockAlertNotifier', () => {
  it('sends a low-stock email with product details', async () => {
    const emailSender: EmailSender = {
      send: vi.fn().mockResolvedValue({ messageId: 'msg-1' }),
      sendBatch: vi.fn(),
    };

    const notifier = new EmailLowStockAlertNotifier(emailSender);

    await notifier.sendLowStockAlert({
      triggeredAt: '2026-05-09T00:00:00.000Z',
      threshold: 5,
      storeId: 'store-1',
      storeName: 'Northwind',
      storeSlug: 'northwind',
      recipientEmail: 'owner@northwind.test',
      recipientName: 'Jamie',
      vendorName: 'Northwind Vendor',
      products: [
        {
          productId: 'prod-1',
          productName: 'Coffee Beans',
          productSlug: 'coffee-beans',
          quantity: 3,
          threshold: 5,
        },
      ],
    });

    expect(emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Low stock alert - Northwind',
        tags: ['low-stock-alert', 'transactional'],
        to: { email: 'owner@northwind.test', name: 'Jamie' },
      })
    );
  });
});
