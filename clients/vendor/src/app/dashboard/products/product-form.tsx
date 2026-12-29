'use client';

import { useActionState, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  ShadcnButton,
  pageHref,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardDescription,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnInput,
  ShadcnLabel,
  ShadcnSelect,
  ShadcnTagInput,
  ShadcnTextarea,
} from '@ecomsaas/ui/shadcn';
import { ImageField } from './image-field';
import { InventoryFields } from './inventory-fields';
import { createProduct, updateProduct, type ProductState } from './actions';
import {
  PRODUCT_AVAILABILITY,
  CURRENCIES,
  MAX_PRICE,
  parsePrice,
  type ProductData,
} from '@/lib/product-utils';

interface ProductFormProps {
  product?: ProductData;
  listOffset?: number;
  uploadsEnabled: boolean;
  currentImage?: ReactNode;
}

function PriceField({ saved }: { saved?: number }) {
  const [error, setError] = useState('');
  function validate(input: HTMLInputElement, show: boolean) {
    const result = parsePrice(input.value, saved);
    const message = 'error' in result ? result.error : '';
    input.setCustomValidity(message);
    if (show || error) setError(message);
  }

  return (
    <div className="space-y-2">
      <ShadcnLabel htmlFor="price">Price *</ShadcnLabel>
      <ShadcnInput
        id="price"
        name="price"
        type="number"
        inputMode="decimal"
        step="0.01"
        min={saved === 0 ? '0' : '0.01'}
        max={Math.max(MAX_PRICE, (saved ?? 0) / 100)}
        required
        defaultValue={saved === undefined ? '' : (saved / 100).toFixed(2)}
        placeholder="0.00"
        aria-invalid={!!error}
        aria-describedby={error ? 'price-error' : 'price-hint'}
        onChange={(event) => validate(event.currentTarget, false)}
        onBlur={(event) => validate(event.currentTarget, true)}
        onInvalid={(event) => validate(event.currentTarget, true)}
      />
      {error ? (
        <p id="price-error" role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : (
        <p id="price-hint" className="text-sm text-muted">
          0.01 to {MAX_PRICE}, up to two decimal places.
        </p>
      )}
    </div>
  );
}

// React resets the native form even when a server action returns a validation
// error. Listen directly during commit so the select and its stock inputs stay
// in sync. Successful saves already navigate away or remount the saved product.
function preserveDraft(form: HTMLFormElement | null) {
  if (!form) return;
  const preventReset = (event: Event) => event.preventDefault();
  form.addEventListener('reset', preventReset);
  return () => form.removeEventListener('reset', preventReset);
}

export function ProductForm({
  product,
  uploadsEnabled,
  currentImage,
  listOffset = 0,
}: ProductFormProps) {
  const isEdit = !!product;
  const router = useRouter();
  const [state, action, pending] = useActionState<ProductState, FormData>(
    product ? updateProduct.bind(null, product) : createProduct,
    null
  );

  useEffect(() => {
    if (state?.error) toast.error(state.error);
    if (state?.success) {
      toast.success(state.success);
      if (!isEdit) router.push('/dashboard/products');
    }
  }, [state, isEdit, router]);

  return (
    <form ref={preserveDraft} action={action} className="space-y-6">
      {state?.conflict && (
        <p role="alert" className="rounded-md border p-3">
          This product changed during editing.{' '}
          <a
            className="underline"
            href={pageHref(`/dashboard/products/${product?.id}`, listOffset)}
          >
            Reload the current details
          </a>{' '}
          before saving again.
        </p>
      )}

      {/* Basic Info */}
      <ShadcnCard>
        <ShadcnCardHeader>
          <ShadcnCardTitle>Product details</ShadcnCardTitle>
          <ShadcnCardDescription>Name, description and availability</ShadcnCardDescription>
        </ShadcnCardHeader>
        <ShadcnCardContent className="space-y-4">
          <div className="space-y-2">
            <ShadcnLabel htmlFor="name">Name *</ShadcnLabel>
            <ShadcnInput
              id="name"
              name="name"
              required
              defaultValue={product?.name ?? ''}
              placeholder="e.g. Organic Coffee Beans"
            />
          </div>

          {isEdit && (
            <div className="space-y-2">
              <ShadcnLabel htmlFor="slug">Slug</ShadcnLabel>
              <ShadcnInput
                id="slug"
                value={product.slug}
                readOnly
                className="bg-gray-50 text-gray-500"
              />
            </div>
          )}

          <div className="space-y-2">
            <ShadcnLabel htmlFor="description">Description</ShadcnLabel>
            <ShadcnTextarea
              id="description"
              name="description"
              rows={4}
              defaultValue={product?.description ?? ''}
              placeholder="Describe your product…"
            />
          </div>

          <div className="space-y-2">
            <ShadcnLabel htmlFor="availability">Availability</ShadcnLabel>
            <ShadcnSelect
              id="availability"
              name="availability"
              defaultValue={product?.availability ?? 'AVAILABLE'}
            >
              {PRODUCT_AVAILABILITY.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </ShadcnSelect>
          </div>

          {isEdit && (
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="isActive"
                name="isActive"
                defaultChecked={product.is_active}
                className="h-4 w-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              <ShadcnLabel htmlFor="isActive">Active</ShadcnLabel>
            </div>
          )}

          <div className="space-y-2">
            <ShadcnLabel htmlFor="tags">Tags</ShadcnLabel>
            <ShadcnTagInput
              id="tags"
              name="tags"
              defaultValue={product?.tags?.join(', ') ?? ''}
              placeholder="Type a tag and press Enter…"
            />
          </div>
        </ShadcnCardContent>
      </ShadcnCard>

      <ImageField enabled={uploadsEnabled} current={currentImage} />

      {/* Pricing */}
      <ShadcnCard>
        <ShadcnCardHeader>
          <ShadcnCardTitle>Pricing</ShadcnCardTitle>
          <ShadcnCardDescription>Set the price for your product</ShadcnCardDescription>
        </ShadcnCardHeader>
        <ShadcnCardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <PriceField saved={product?.price_amount} />
            <div className="space-y-2">
              <ShadcnLabel htmlFor="currency">Currency</ShadcnLabel>
              <ShadcnSelect
                id="currency"
                name="currency"
                defaultValue={product?.price_currency ?? 'CAD'}
              >
                {product && !CURRENCIES.some((c) => c === product.price_currency) && (
                  <option value={product.price_currency}>
                    {product.price_currency} (existing)
                  </option>
                )}
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </ShadcnSelect>
            </div>
          </div>
        </ShadcnCardContent>
      </ShadcnCard>

      <InventoryFields inventory={product?.inventory} />
      {state?.error && !state.conflict && (
        <p role="alert" className="text-red-700">
          {state.error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-3">
        <ShadcnButton
          type="button"
          variant="ghost"
          onClick={() => router.push(pageHref('/dashboard/products', listOffset))}
        >
          Cancel
        </ShadcnButton>
        <ShadcnButton type="submit" disabled={pending || state?.conflict}>
          {pending
            ? isEdit
              ? 'Saving…'
              : 'Creating…'
            : isEdit
              ? 'Save changes'
              : 'Create product'}
        </ShadcnButton>
      </div>
    </form>
  );
}
