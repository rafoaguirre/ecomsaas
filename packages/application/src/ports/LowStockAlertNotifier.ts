import type { LowStockAlertProduct } from './LowStockAlertSource';

export interface SendLowStockAlertInput {
  readonly triggeredAt: string;
  readonly threshold: number;
  readonly storeId: string;
  readonly storeName: string;
  readonly storeSlug: string;
  readonly recipientEmail: string;
  readonly recipientName: string;
  readonly vendorName?: string;
  readonly products: readonly LowStockAlertProduct[];
}

export interface LowStockAlertNotifier {
  sendLowStockAlert(input: SendLowStockAlertInput): Promise<void>;
}
