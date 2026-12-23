'use client';

import Image from 'next/image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PRODUCT_IMAGE_TYPES } from '@ecomsaas/contracts';
import {
  ShadcnButton,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnLabel,
} from '@ecomsaas/ui/shadcn';
import { imageError, imageHint } from '@/lib/product-image';

export function ImageField({ enabled, current }: { enabled: boolean; current?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [remove, setRemove] = useState(false);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview]
  );

  function select(file?: File) {
    const message = file ? (imageError(file) ?? '') : '';
    input.current?.setCustomValidity(message);
    setError(message);
    setPreview(file && !message ? URL.createObjectURL(file) : '');
  }

  return (
    <ShadcnCard>
      <ShadcnCardHeader>
        <ShadcnCardTitle>Product image</ShadcnCardTitle>
      </ShadcnCardHeader>
      <ShadcnCardContent className="space-y-3">
        {preview ? (
          <Image
            key={preview}
            src={preview}
            alt="Selected image preview"
            unoptimized
            width={128}
            height={128}
            className="h-32 w-32 rounded-lg border object-contain"
            onError={() => {
              input.current?.setCustomValidity(imageHint);
              setError(imageHint);
              setPreview('');
            }}
          />
        ) : remove ? (
          <p className="text-sm">The current image will be removed when you save.</p>
        ) : (
          current
        )}
        {enabled ? (
          <>
            <ShadcnLabel htmlFor="image" className="block">
              {current ? 'Replace main image' : 'Add an image'}
            </ShadcnLabel>
            <input
              id="image"
              // Omit unused pickers. Multipart decoding can give a blank file a nonempty name.
              name={preview ? 'image' : undefined}
              type="file"
              ref={input}
              className="block w-full text-sm file:mr-3 file:rounded-md file:border file:bg-white file:px-3 file:py-2"
              accept={PRODUCT_IMAGE_TYPES.join(',')}
              disabled={remove}
              aria-invalid={!!error}
              aria-describedby="image-hint"
              onChange={(event) => select(event.currentTarget.files?.[0])}
            />
            <p id="image-hint" className="text-sm text-muted">
              {imageHint} Saved images are publicly readable, even for hidden products.
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                Cannot use this file. {error}
              </p>
            )}
            {(preview || error) && (
              <ShadcnButton
                type="button"
                variant="ghost"
                onClick={() => {
                  if (input.current) input.current.value = '';
                  select();
                }}
              >
                Clear selection
              </ShadcnButton>
            )}
          </>
        ) : (
          <p className="text-sm text-muted">
            Image uploads are unavailable. You can still save product details.
          </p>
        )}
        {current && !preview && !error && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="removeImage"
              checked={remove}
              onChange={(event) => setRemove(event.target.checked)}
            />
            Remove main image from this product
          </label>
        )}
      </ShadcnCardContent>
    </ShadcnCard>
  );
}
