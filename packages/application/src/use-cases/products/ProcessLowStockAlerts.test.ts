import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProcessLowStockAlerts } from './ProcessLowStockAlerts';
import type {
  LowStockAlertNotifier,
  LowStockAlertSource,
  NotificationDeliveryStore,
} from '../../ports';

describe('ProcessLowStockAlerts', () => {
  let alertSource: LowStockAlertSource;
  let alertNotifier: LowStockAlertNotifier;
  let deliveryStore: NotificationDeliveryStore;
  let useCase: ProcessLowStockAlerts;

  beforeEach(() => {
    alertSource = {
      findStoresNeedingAlerts: vi.fn(),
    };

    alertNotifier = {
      sendLowStockAlert: vi.fn(),
    };

    deliveryStore = {
      claim: vi.fn().mockResolvedValue({ status: 'claimed', leaseToken: 'lease-1' }),
      markDelivered: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
    };

    useCase = new ProcessLowStockAlerts(alertSource, alertNotifier, deliveryStore);
  });

  it('sends one alert per store with a recipient email', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: true,
        recipientEmail: 'owner@northwind.test',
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
      },
      {
        storeId: 'store-2',
        storeName: 'Southwind',
        storeSlug: 'southwind',
        alertsEnabled: true,
        recipientEmail: 'owner@southwind.test',
        recipientName: 'Jamie',
        vendorName: 'Southwind Vendor',
        products: [
          {
            productId: 'prod-2',
            productName: 'Green Tea',
            productSlug: 'green-tea',
            quantity: 1,
            threshold: 5,
          },
          {
            productId: 'prod-3',
            productName: 'Black Tea',
            productSlug: 'black-tea',
            quantity: 2,
            threshold: 5,
          },
        ],
      },
    ]);

    const result = await useCase.execute({
      triggeredAt: '2026-05-09T00:00:00.000Z',
      threshold: 5,
    });

    expect(result).toEqual({
      storesEvaluated: 2,
      alertsSent: 2,
      storesSkipped: 0,
      productsFlagged: 3,
    });
    expect(alertNotifier.sendLowStockAlert).toHaveBeenCalledTimes(2);
    expect(deliveryStore.claim).toHaveBeenCalledTimes(2);
    expect(deliveryStore.markDelivered).toHaveBeenCalledTimes(2);
    expect(alertNotifier.sendLowStockAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId: 'store-1',
        recipientName: 'Northwind Vendor',
      })
    );
  });

  it('skips stores without a recipient email', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: true,
        products: [
          {
            productId: 'prod-1',
            productName: 'Coffee Beans',
            productSlug: 'coffee-beans',
            quantity: 3,
            threshold: 5,
          },
        ],
      },
    ]);

    const result = await useCase.execute({
      triggeredAt: '2026-05-09T00:00:00.000Z',
      threshold: 5,
    });

    expect(result).toEqual({
      storesEvaluated: 1,
      alertsSent: 0,
      storesSkipped: 1,
      productsFlagged: 1,
    });
    expect(alertNotifier.sendLowStockAlert).not.toHaveBeenCalled();
  });

  it('skips stores when operational alerts are disabled', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: false,
        recipientEmail: 'owner@northwind.test',
        products: [
          {
            productId: 'prod-1',
            productName: 'Coffee Beans',
            productSlug: 'coffee-beans',
            quantity: 3,
            threshold: 5,
          },
        ],
      },
    ]);

    const result = await useCase.execute({
      triggeredAt: '2026-05-09T00:00:00.000Z',
      threshold: 5,
    });

    expect(result).toEqual({
      storesEvaluated: 1,
      alertsSent: 0,
      storesSkipped: 1,
      productsFlagged: 1,
    });
    expect(deliveryStore.claim).not.toHaveBeenCalled();
    expect(alertNotifier.sendLowStockAlert).not.toHaveBeenCalled();
  });

  it('skips deliveries already sent by another instance', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: true,
        recipientEmail: 'owner@northwind.test',
        products: [
          {
            productId: 'prod-1',
            productName: 'Coffee Beans',
            productSlug: 'coffee-beans',
            quantity: 3,
            threshold: 5,
          },
        ],
      },
    ]);
    vi.mocked(deliveryStore.claim).mockResolvedValue({ status: 'already_sent' });

    const result = await useCase.execute({
      triggeredAt: '2026-05-09T06:00:00.000Z',
      threshold: 5,
    });

    expect(result).toEqual({
      storesEvaluated: 1,
      alertsSent: 0,
      storesSkipped: 1,
      productsFlagged: 1,
    });
    expect(alertNotifier.sendLowStockAlert).not.toHaveBeenCalled();
    expect(deliveryStore.markDelivered).not.toHaveBeenCalled();
  });

  it('marks the delivery as failed when sending throws', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: true,
        recipientEmail: 'owner@northwind.test',
        products: [
          {
            productId: 'prod-1',
            productName: 'Coffee Beans',
            productSlug: 'coffee-beans',
            quantity: 3,
            threshold: 5,
          },
        ],
      },
    ]);
    vi.mocked(alertNotifier.sendLowStockAlert).mockRejectedValue(new Error('mailer down'));

    await expect(
      useCase.execute({
        triggeredAt: '2026-05-09T06:00:00.000Z',
        threshold: 5,
      })
    ).rejects.toThrow('mailer down');

    expect(deliveryStore.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email.low-stock-alert',
        errorMessage: 'mailer down',
      })
    );
  });

  it('fails retryably when an unsent notification is still leased', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue([
      {
        storeId: 'store-1',
        storeName: 'Northwind',
        storeSlug: 'northwind',
        alertsEnabled: true,
        recipientEmail: 'owner@example.test',
        products: [],
      },
    ]);
    vi.mocked(deliveryStore.claim).mockResolvedValue({ status: 'busy', retryAfterSeconds: 120 });
    await expect(
      useCase.execute({ triggeredAt: '2026-12-04T06:00:00Z', threshold: 5 })
    ).rejects.toMatchObject({ name: 'NotificationDeliveryBusyError', retryAfterSeconds: 120 });
    expect(alertNotifier.sendLowStockAlert).not.toHaveBeenCalled();
    expect(deliveryStore.markDelivered).not.toHaveBeenCalled();
  });

  const stores = ['alpha', 'beta'].map((storeId) => ({
    storeId,
    storeName: storeId,
    storeSlug: storeId,
    alertsEnabled: true,
    recipientEmail: storeId + '@example.test',
    products: [],
  }));
  const schedule = { triggeredAt: '2026-12-04T06:00:00Z', threshold: 5 };

  it('continues after a rejected recipient and skips successful stores on retry', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue(stores);
    vi.mocked(alertNotifier.sendLowStockAlert).mockImplementation(async ({ storeId }) => {
      if (storeId === 'alpha') throw new Error('invalid recipient');
    });
    await expect(useCase.execute(schedule)).rejects.toThrow('Store alpha: invalid recipient');
    expect(deliveryStore.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'low-stock:alpha:2026-12-04:5' })
    );
    expect(deliveryStore.markDelivered).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'low-stock:beta:2026-12-04:5' })
    );

    vi.mocked(deliveryStore.claim)
      .mockResolvedValueOnce({ status: 'claimed', leaseToken: 'retry' })
      .mockResolvedValueOnce({ status: 'already_sent' });
    await expect(useCase.execute(schedule)).rejects.toThrow('Store alpha: invalid recipient');
    expect(
      vi.mocked(alertNotifier.sendLowStockAlert).mock.calls.map(([input]) => input.storeId)
    ).toEqual(['alpha', 'beta', 'alpha']);
  });

  it('delays retry of leased alerts after all independent stores have run', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue(stores);
    vi.mocked(deliveryStore.claim).mockResolvedValueOnce({
      status: 'busy',
      retryAfterSeconds: 240,
    });
    await expect(useCase.execute(schedule)).rejects.toMatchObject({
      name: 'NotificationDeliveryBusyError',
      retryAfterSeconds: 240,
    });
    expect(alertNotifier.sendLowStockAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ storeId: 'beta' })
    );
  });

  it('continues after a failed delivery claim', async () => {
    vi.mocked(alertSource.findStoresNeedingAlerts).mockResolvedValue(stores);
    vi.mocked(deliveryStore.claim).mockRejectedValueOnce(new Error('claim failed'));
    await expect(useCase.execute(schedule)).rejects.toThrow('Store alpha: claim failed');
    expect(alertNotifier.sendLowStockAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ storeId: 'beta' })
    );
  });
});
