import { describe, expect, it } from 'vitest';
import {
  AddressSchema,
  CreateOrderRequestSchema,
  CreateProductRequestSchema,
  UpdateProductRequestSchema,
  CreateStoreRequestSchema,
  CreateSubscriptionRequestSchema,
  LogSchema,
  MoneyInputSchema,
  MoneySchema,
  ProductSchema,
  StoreSchema,
  UserAccountSchema,
  UpdateUserRequestSchema,
} from './index';

import { validateSchema, safeValidateSchema } from '../helpers';

it('rejects unsupported pre-orders on product creation and edits', () => {
  for (const schema of [CreateProductRequestSchema, UpdateProductRequestSchema]) {
    expect(schema.shape.availability.safeParse('PRE_ORDER').success).toBe(false);
    expect(schema.shape.availability.safeParse('COMING_SOON').success).toBe(true);
  }
});

describe('account names', () => {
  it('reads unnamed profiles but requires a real name for an explicit update', () => {
    expect(UserAccountSchema.shape.fullName.parse('  ')).toBe('');
    expect(UserAccountSchema.shape.fullName.safeParse(null).success).toBe(false);
    expect(UpdateUserRequestSchema.safeParse({ fullName: '  ' }).success).toBe(false);
    expect(UpdateUserRequestSchema.parse({ fullName: '  Alex  ' })).toEqual({ fullName: 'Alex' });
    expect(
      UpdateUserRequestSchema.safeParse({ preferences: { smsNotifications: true } }).success
    ).toBe(true);
  });
});

describe('value object schemas', () => {
  it('should validate Money and MoneyInput shapes', () => {
    expect(MoneySchema.parse({ amount: 1000n, currency: 'USD' }).currency).toBe('USD');
    expect(MoneyInputSchema.parse({ amount: 1000, currency: 'USD' }).amount).toBe('1000');
  });

  it('should validate Address shape', () => {
    const address = AddressSchema.parse({
      street: '123 Main St',
      city: 'Halifax',
      province: 'NS',
      country: 'CA',
      postalCode: 'B3H1A1',
    });

    expect(address.city).toBe('Halifax');
  });
});

describe('entity schemas', () => {
  it('should validate Store entity', () => {
    const result = StoreSchema.parse({
      id: 'store-1',
      vendorProfileId: 'vendor-1',
      name: 'Store',
      address: {
        street: '123 Main St',
        city: 'Halifax',
        province: 'NS',
        country: 'CA',
        postalCode: 'B3H1A1',
      },
      slug: 'store',
      storeType: 'GENERAL',
      isActive: true,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(result.id).toBe('store-1');
  });

  it('should validate Product entity', () => {
    const result = ProductSchema.parse({
      id: 'prod-1',
      storeId: 'store-1',
      name: 'Product',
      slug: 'product',
      price: { amount: 1000n, currency: 'USD' },
      images: [],
      availability: 'AVAILABLE',
      tags: [],
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(result.id).toBe('prod-1');
  });

  it('should reject invalid log level', () => {
    const result = safeValidateSchema(LogSchema, {
      id: 'log-1',
      level: 'trace',
      action: 'x',
      entityType: 'order',
      entityId: 'order-1',
      message: 'hello',
      metadata: {},
      createdAt: new Date(),
    });

    expect(result.success).toBe(false);
  });
});

describe('DTO schemas', () => {
  it('should validate CreateStoreRequest', () => {
    const input = validateSchema(CreateStoreRequestSchema, {
      name: 'Store',
      address: {
        street: '123 Main St',
        city: 'Halifax',
        province: 'NS',
        country: 'CA',
        postalCode: 'B3H1A1',
      },
      slug: 'store',
      storeType: 'GENERAL',
    });

    expect(input.name).toBe('Store');
  });

  it('should validate CreateProductRequest', () => {
    const input = validateSchema(CreateProductRequestSchema, {
      storeId: '00000000-0000-4000-a000-000000000001',
      name: 'Product',
      price: { amount: 500, currency: 'USD' },
    });

    expect(input.price.amount).toBe('500');
  });

  it('should validate CreateOrderRequest', () => {
    const input = validateSchema(CreateOrderRequestSchema, {
      items: [{ productId: 'prod-1', quantity: 1 }],
      payment: { method: 'CREDIT' },
      fulfillment: { type: 'DELIVERY' },
    });

    expect(input.items[0]?.productId).toBe('prod-1');
  });

  it('should validate CreateSubscriptionRequest', () => {
    const input = validateSchema(CreateSubscriptionRequestSchema, {
      name: 'Sub',
      price: { amount: 999, currency: 'USD' },
      cadence: 'MONTHLY',
      productIds: ['prod-1'],
    });

    expect(input.cadence).toBe('MONTHLY');
  });

  it('should reject CreateOrderRequest when items is empty', () => {
    const result = safeValidateSchema(CreateOrderRequestSchema, {
      items: [],
      payment: { method: 'CREDIT' },
      fulfillment: { type: 'DELIVERY' },
    });

    expect(result.success).toBe(false);
  });
});

it('accepts exact minor units without rounding and rejects unsafe numeric input', () => {
  expect(MoneyInputSchema.parse({ amount: '9007199254740993', currency: 'USD' }).amount).toBe(
    '9007199254740993'
  );
  for (const amount of [Number.MAX_SAFE_INTEGER + 1, 'abc', '3.9', '-1', '9223372036854775808'])
    expect(MoneyInputSchema.safeParse({ amount, currency: 'CAD' }).success).toBe(false);
});

it('aligns catalog currencies and exact checkout limits and rejects unsupported variant orders', () => {
  const price = CreateProductRequestSchema.shape.price;
  for (const currency of ['CAD', 'USD', 'EUR', 'GBP'])
    expect(price.parse({ currency, amount: '99999999' }).amount).toBe('99999999');
  for (const [currency, amount] of [
    ['BTC', '10'],
    ['USD', '100000000'],
    ['USD', 'abc'],
  ])
    expect(price.safeParse({ currency, amount }).success).toBe(false);
  expect(
    CreateOrderRequestSchema.shape.items.safeParse([
      { productId: 'item', quantity: 1, variantId: 'other' },
    ]).success
  ).toBe(false);
});

describe('store address', () => {
  const store = { name: 'Shop', slug: 'shop', storeType: 'GENERAL' };
  const address = {
    street: 'Example',
    city: 'Town',
    province: 'NS',
    postalCode: 'B1A1A1',
    country: 'CA',
  };
  it('requires a full address and accepts omitted contacts', () => {
    expect(CreateStoreRequestSchema.safeParse({ ...store, address }).success).toBe(true);
    for (const invalid of [
      undefined,
      {},
      { city: 'Town' },
      ...Object.keys(address).map((key) => ({ ...address, [key]: '' })),
    ]) {
      expect(CreateStoreRequestSchema.safeParse({ ...store, address: invalid }).success).toBe(
        false
      );
    }
  });
});

describe('inventory edits', () => {
  const expected = {
    name: 'Tea',
    description: null,
    price: { amount: '200', currency: 'CAD' },
    availability: 'AVAILABLE',
    tags: [],
    isActive: true,
  };
  const inventory = { trackQuantity: true, quantity: 0, lowStockThreshold: 0 };
  it('requires an exact snapshot or null when a form changes inventory, allowing existing partial API requests', () => {
    const valid = (body: unknown) => UpdateProductRequestSchema.safeParse(body).success;
    expect(valid({ expected, inventory })).toBe(false);
    expect(valid({ expected: { ...expected, inventory: null }, inventory })).toBe(true);
    expect(
      valid({ expected: { ...expected, inventory }, inventory: { lowStockThreshold: null } })
    ).toBe(true);
    expect(
      valid({ expected: { ...expected, inventory: { trackQuantity: false } }, inventory })
    ).toBe(false);
    expect(valid({ inventory: { quantity: 2 } })).toBe(true);
    expect(valid({ expected, name: 'Other' })).toBe(true);
  });
  it('bounds writes and rejects coercion, invalid counts and malformed snapshots', () => {
    for (const value of [-1, 0.1, '3', 1_000_000_000, Number.MAX_SAFE_INTEGER]) {
      for (const field of ['quantity', 'lowStockThreshold']) {
        for (const schema of [CreateProductRequestSchema, UpdateProductRequestSchema]) {
          expect(schema.shape.inventory.safeParse({ ...inventory, [field]: value }).success).toBe(
            false
          );
        }
      }
    }
    expect(
      UpdateProductRequestSchema.safeParse({
        expected: { ...expected, inventory: { ...inventory, extra: true } },
        inventory,
      }).success
    ).toBe(false);
  });
});
