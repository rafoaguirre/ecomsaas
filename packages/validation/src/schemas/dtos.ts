import {
  MAX_CHECKOUT_AMOUNT,
  MAX_INVENTORY_INPUT,
  supportsCheckoutCurrency,
  FulfillmentType,
  OrderStatus,
  PaymentMethod,
  ProductAvailability,
  StoreType,
  SubscriptionCadence,
} from '@ecomsaas/domain';
import { z } from 'zod';
import {
  AddressSchema,
  ImageUploadSchema,
  MoneyInputSchema,
  OperatingHoursSchema,
  TypedAddressSchema,
} from './value-objects';
import { EmailSchema, MetadataSchema, PhoneSchema, SlugSchema, TimestampSchema } from './common';

export const CreateStoreRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  email: EmailSchema.optional(),
  phoneNumber: PhoneSchema.optional(),
  phoneCountryCode: z.string().optional(),
  address: AddressSchema,
  slug: SlugSchema,
  storeType: z.nativeEnum(StoreType),
  operatingHours: z.array(OperatingHoursSchema).optional(),
  metadata: MetadataSchema.optional(),
});

export const UpdateStoreRequestSchema = z.object({
  expected: z
    .object({
      name: z.string(),
      description: z.string().nullable(),
      email: z.string().nullable(),
      phoneNumber: z.string().nullable(),
      storeType: z.nativeEnum(StoreType),
      isActive: z.boolean(),
      // Older stores can have incomplete addresses. Preserve the saved JSON for comparison.
      address: z.record(z.string(), z.unknown()),
      showFullAddress: z.boolean(),
    })
    .partial()
    .strict()
    .optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  email: EmailSchema.optional(),
  phoneNumber: PhoneSchema.optional(),
  phoneCountryCode: z.string().optional(),
  address: AddressSchema.optional(),
  storeType: z.nativeEnum(StoreType).optional(),
  isActive: z.boolean().optional(),
  operatingHours: z.array(OperatingHoursSchema).optional(),
  metadata: MetadataSchema.optional(),
});

// The catalog database and checkout do not support pre-orders.
const catalogAvailability = z
  .nativeEnum(ProductAvailability)
  .refine((value) => value !== ProductAvailability.PreOrder, 'Pre-orders are not supported');

const catalogPrice = MoneyInputSchema.refine(
  ({ currency, amount }) =>
    supportsCheckoutCurrency(currency) && Number(amount) <= MAX_CHECKOUT_AMOUNT,
  `Choose a supported catalog currency and at most ${MAX_CHECKOUT_AMOUNT} minor units`
);

const inventoryInput = z.number().int().min(0).max(MAX_INVENTORY_INPUT);
const inventorySnapshot = z
  .object({
    trackQuantity: z.boolean(),
    quantity: z.number().int().nonnegative(),
    lowStockThreshold: z.number().int().nonnegative().optional(),
  })
  .strict();

export const CreateProductRequestSchema = z.object({
  storeId: z.string().uuid(),
  name: z.string().min(1),
  description: z.string().optional(),
  price: catalogPrice,
  compareAtPrice: catalogPrice.optional(),
  images: z.array(z.never()).max(0).optional(),
  categoryId: z.string().min(1).optional(),
  supplierId: z.string().min(1).optional(),
  availability: catalogAvailability.optional(),
  inventory: z
    .object({
      trackQuantity: z.boolean(),
      quantity: inventoryInput.optional(),
      lowStockThreshold: inventoryInput.optional(),
    })
    .optional(),
  variants: z
    .array(
      z.object({
        name: z.string().min(1),
        sku: z.string().optional(),
        price: catalogPrice.optional(),
        attributes: z.record(z.string(), z.string()),
      })
    )
    .optional(),
  tags: z.array(z.string()).optional(),
  metadata: MetadataSchema.optional(),
});

export const UpdateProductRequestSchema = z
  .object({
    expected: z
      .object({
        name: z.string(),
        description: z.string().nullable(),
        price: MoneyInputSchema,
        tags: z.array(z.string()),
        availability: z.nativeEnum(ProductAvailability),
        isActive: z.boolean(),
        inventory: inventorySnapshot.nullable().optional(),
      })
      .strict()
      .optional(),
    isActive: z.boolean().optional(),
    name: z.string().min(1).optional(),
    description: z.string().optional(),
    price: catalogPrice.optional(),
    compareAtPrice: catalogPrice.optional(),
    images: z.never().optional(),
    imageVersion: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    removeImage: z.literal(true).optional(),
    categoryId: z.string().min(1).optional(),
    supplierId: z.string().min(1).optional(),
    availability: catalogAvailability.optional(),
    inventory: z
      .object({
        trackQuantity: z.boolean().optional(),
        quantity: inventoryInput.optional(),
        lowStockThreshold: inventoryInput.nullable().optional(),
      })
      .optional(),
    tags: z.array(z.string()).optional(),
    metadata: MetadataSchema.optional(),
  })
  .refine(
    ({ expected, inventory }) => !expected || !inventory || expected.inventory !== undefined,
    {
      path: ['expected', 'inventory'],
      message: 'Include the original inventory when editing stock',
    }
  );

export const CreateOrderRequestSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        variantId: z.never().optional(),
        quantity: z.number().int().positive(),
      })
    )
    .min(1)
    .max(100),
  payment: z.object({
    method: z.nativeEnum(PaymentMethod),
  }),
  fulfillment: z.object({
    type: z.nativeEnum(FulfillmentType),
    recipientName: z.string().trim().min(1).max(160).optional(),
    address: AddressSchema.optional(),
    scheduledFor: TimestampSchema.optional(),
    notes: z.string().optional(),
  }),
  notes: z.string().optional(),
  metadata: MetadataSchema.optional(),
});

export const CheckoutRequestSchema = CreateOrderRequestSchema.extend({
  attemptId: z.string().uuid(),
});
export const UpdateOrderStatusRequestSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  trackingNumber: z.string().optional(),
  carrier: z.string().optional(),
});

export const CreateSubscriptionRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  price: MoneyInputSchema,
  cadence: z.nativeEnum(SubscriptionCadence),
  productIds: z.array(z.string().min(1)).min(1),
  images: z.array(ImageUploadSchema).optional(),
  maxSubscribers: z.number().int().positive().optional(),
  startDate: TimestampSchema.optional(),
  endDate: TimestampSchema.optional(),
  metadata: MetadataSchema.optional(),
});

export const UpdateUserRequestSchema = z.object({
  fullName: z.string().trim().min(1).optional(),
  defaultLocale: z.string().min(2).max(10).optional(),
  preferences: z
    .object({
      emailNotifications: z.boolean().optional(),
      smsNotifications: z.boolean().optional(),
      marketingEmails: z.boolean().optional(),
      operationalAlerts: z.boolean().optional(),
    })
    .optional(),
  metadata: MetadataSchema.optional(),
});

export const CreateVendorProfileRequestSchema = z.object({
  businessName: z.string().min(1),
  phone: PhoneSchema.optional(),
  phoneCountryCode: z.string().optional(),
  addresses: z.array(TypedAddressSchema).optional(),
  metadata: MetadataSchema.optional(),
});

export const UpdateVendorProfileRequestSchema = z.object({
  businessName: z.string().min(1).optional(),
  phone: PhoneSchema.optional(),
  phoneCountryCode: z.string().optional(),
  addresses: z.array(TypedAddressSchema).optional(),
  metadata: MetadataSchema.optional(),
});

const checkoutSnapshot = z.object({
  paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9]{1,128}$/),
  amount: z.string().regex(/^[1-9][0-9]{0,7}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
export const CheckoutCancellationSchema = checkoutSnapshot.strict();
const shippingField = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}]+$/u);
export const CheckoutRecoverySchema = z.discriminatedUnion('mode', [
  checkoutSnapshot
    .extend({
      mode: z.literal('shipping'),
      recipientName: shippingField,
      address: z
        .object({
          street: shippingField,
          city: shippingField,
          province: shippingField,
          country: shippingField,
          postalCode: shippingField,
        })
        .strict(),
    })
    .strict(),
  checkoutSnapshot.extend({ mode: z.literal('resume') }).strict(),
  checkoutSnapshot
    .extend({ mode: z.literal('approve'), previousApproval: z.string().uuid().optional() })
    .strict(),
]);
