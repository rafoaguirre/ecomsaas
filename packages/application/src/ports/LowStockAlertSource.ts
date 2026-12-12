export interface LowStockAlertProduct {
  readonly productId: string;
  readonly productName: string;
  readonly productSlug: string;
  readonly quantity: number;
  readonly threshold: number;
}

export interface LowStockAlertStore {
  readonly storeId: string;
  readonly storeName: string;
  readonly storeSlug: string;
  readonly alertsEnabled: boolean;
  readonly recipientEmail?: string;
  readonly recipientName?: string;
  readonly vendorName?: string;
  readonly products: readonly LowStockAlertProduct[];
}

export interface LowStockAlertSource {
  findStoresNeedingAlerts(input: { threshold: number }): Promise<LowStockAlertStore[]>;
}
