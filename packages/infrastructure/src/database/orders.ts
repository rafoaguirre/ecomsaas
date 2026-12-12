import { OrderModel } from '@ecomsaas/domain';
import type {
  CurrencyCode,
  FulfillmentInfo,
  FulfillmentType,
  Money,
  Order,
  OrderItem,
  OrderNote,
  OrderStatus,
  PaymentInfo,
  PaymentMethod,
  PaymentStatus,
} from '@ecomsaas/domain';

export interface PersistedOrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  variant_id: string | null;
  variant_name: string | null;
  quantity: number;
  unit_price_amount: string;
  unit_price_currency: string;
  subtotal_amount: string;
  subtotal_currency: string;
  discount_amount: string | null;
  discount_currency: string | null;
  total_amount: string;
  total_currency: string;
  metadata: unknown;
}

export interface PersistedOrderRow {
  id: string;
  store_id: string;
  user_id: string;
  reference_id: string;
  status: string;
  subtotal_amount: string;
  subtotal_currency: string;
  tax_amount: string | null;
  tax_currency: string | null;
  discount_amount: string | null;
  discount_currency: string | null;
  delivery_fee_amount: string | null;
  delivery_fee_currency: string | null;
  total_amount: string;
  total_currency: string;
  payment: unknown;
  fulfillment: unknown;
  notes: unknown;
  metadata: unknown;
  created_at: string;
  updated_at: string;
  order_items?: PersistedOrderItemRow[];
}

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
}

function toMoney(amount: string, currency: string): Money {
  return { amount: BigInt(amount), currency: currency as CurrencyCode };
}

function toOptionalMoney(amount: string | null, currency: string | null): Money | undefined {
  if (amount === null || currency === null) {
    return undefined;
  }

  return toMoney(amount, currency);
}

function asPaymentInfo(raw: unknown): PaymentInfo {
  const obj = asRecord(raw);
  return {
    method: (obj.method as PaymentMethod) ?? 'CASH',
    status: (obj.status as PaymentStatus) ?? 'PENDING',
    amount: {
      amount: BigInt(String(obj.amount_value ?? obj.amount ?? '0')),
      currency: (obj.amount_currency ?? obj.currency ?? 'CAD') as CurrencyCode,
    },
    transactionId: obj.transactionId as string | undefined,
    provider: obj.provider as string | undefined,
    providerPaymentId: obj.providerPaymentId as string | undefined,
    metadata: obj.metadata as Record<string, unknown> | undefined,
  };
}

function asFulfillmentInfo(raw: unknown): FulfillmentInfo {
  const obj = asRecord(raw);
  return {
    type: (obj.type as FulfillmentType) ?? 'DELIVERY',
    recipientName: typeof obj.recipientName === 'string' ? obj.recipientName : undefined,
    address: obj.address as FulfillmentInfo['address'],
    scheduledFor: obj.scheduledFor ? new Date(obj.scheduledFor as string) : undefined,
    trackingNumber: obj.trackingNumber as string | undefined,
    carrier: obj.carrier as string | undefined,
    notes: obj.notes as string | undefined,
  };
}

function asOrderNotes(raw: unknown): OrderNote[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.map((value) => {
    const note = asRecord(value);
    return {
      id: String(note.id ?? ''),
      targetId: String(note.targetId ?? ''),
      target: note.target as 'store' | 'buyer' | 'notification',
      note: String(note.note ?? ''),
      createdAt: new Date(String(note.createdAt)),
    };
  });
}

function serializePaymentInfo(payment: PaymentInfo): Record<string, unknown> {
  return {
    method: payment.method,
    status: payment.status,
    amount_value: payment.amount.amount.toString(),
    amount_currency: payment.amount.currency,
    transactionId: payment.transactionId,
    provider: payment.provider,
    providerPaymentId: payment.providerPaymentId,
    metadata: payment.metadata,
  };
}

function serializeFulfillmentInfo(fulfillment: FulfillmentInfo): Record<string, unknown> {
  return {
    type: fulfillment.type,
    recipientName: fulfillment.recipientName,
    address: fulfillment.address,
    scheduledFor: fulfillment.scheduledFor?.toISOString(),
    trackingNumber: fulfillment.trackingNumber,
    carrier: fulfillment.carrier,
    notes: fulfillment.notes,
  };
}

function serializeOrderNotes(notes: OrderNote[]): unknown[] {
  return notes.map((note) => ({
    id: note.id,
    targetId: note.targetId,
    target: note.target,
    note: note.note,
    createdAt: note.createdAt.toISOString(),
  }));
}

export function toOrderModel(row: PersistedOrderRow): OrderModel {
  const items: OrderItem[] = (row.order_items ?? []).map((item) => ({
    id: item.id,
    productId: item.product_id,
    productName: item.product_name,
    variantId: item.variant_id ?? undefined,
    variantName: item.variant_name ?? undefined,
    quantity: item.quantity,
    unitPrice: toMoney(item.unit_price_amount, item.unit_price_currency),
    subtotal: toMoney(item.subtotal_amount, item.subtotal_currency),
    discount: toOptionalMoney(item.discount_amount, item.discount_currency),
    total: toMoney(item.total_amount, item.total_currency),
    metadata: asRecord(item.metadata),
  }));

  const order: Order = {
    id: row.id,
    storeId: row.store_id,
    userId: row.user_id,
    referenceId: row.reference_id,
    status: row.status as OrderStatus,
    items,
    subtotal: toMoney(row.subtotal_amount, row.subtotal_currency),
    tax: toOptionalMoney(row.tax_amount, row.tax_currency),
    discount: toOptionalMoney(row.discount_amount, row.discount_currency),
    deliveryFee: toOptionalMoney(row.delivery_fee_amount, row.delivery_fee_currency),
    total: toMoney(row.total_amount, row.total_currency),
    payment: asPaymentInfo(row.payment),
    fulfillment: asFulfillmentInfo(row.fulfillment),
    notes: asOrderNotes(row.notes),
    metadata: asRecord(row.metadata),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };

  return OrderModel.fromData(order);
}

export function serializeOrderForSave(order: OrderModel): {
  orderPayload: Record<string, unknown>;
  itemPayloads: Record<string, unknown>[];
} {
  return {
    orderPayload: {
      id: order.id,
      store_id: order.storeId,
      user_id: order.userId,
      reference_id: order.referenceId,
      status: order.status,
      subtotal_amount: order.subtotal.amount.toString(),
      subtotal_currency: order.subtotal.currency,
      tax_amount: order.tax?.amount.toString() ?? null,
      tax_currency: order.tax?.currency ?? null,
      discount_amount: order.discount?.amount.toString() ?? null,
      discount_currency: order.discount?.currency ?? null,
      delivery_fee_amount: order.deliveryFee?.amount.toString() ?? null,
      delivery_fee_currency: order.deliveryFee?.currency ?? null,
      total_amount: order.total.amount.toString(),
      total_currency: order.total.currency,
      payment: serializePaymentInfo(order.payment),
      fulfillment: serializeFulfillmentInfo(order.fulfillment),
      notes: serializeOrderNotes(order.notes),
      metadata: order.metadata,
      created_at: order.createdAt.toISOString(),
      updated_at: order.updatedAt.toISOString(),
    },
    itemPayloads: order.items.map((item) => ({
      id: item.id,
      product_id: item.productId,
      product_name: item.productName,
      variant_id: item.variantId ?? null,
      variant_name: item.variantName ?? null,
      quantity: item.quantity,
      unit_price_amount: item.unitPrice.amount.toString(),
      unit_price_currency: item.unitPrice.currency,
      subtotal_amount: item.subtotal.amount.toString(),
      subtotal_currency: item.subtotal.currency,
      discount_amount: item.discount?.amount.toString() ?? null,
      discount_currency: item.discount?.currency ?? null,
      total_amount: item.total.amount.toString(),
      total_currency: item.total.currency,
      metadata: item.metadata ?? {},
    })),
  };
}
