import { PRODUCT_IMAGE_MAX_BYTES, PRODUCT_IMAGE_TYPES } from '@ecomsaas/contracts';

export const imageHint = 'Choose a still JPEG, PNG or WebP up to 4 MiB and 16 megapixels.';

export function imageError(file: File) {
  if (
    !file.size ||
    file.size > PRODUCT_IMAGE_MAX_BYTES ||
    !PRODUCT_IMAGE_TYPES.some((type) => type === file.type)
  )
    return imageHint;
  return undefined;
}

// No image edit means the usual JSON request, with no gallery snapshot.
export function productBody(form: FormData, product: object, original?: { imageVersion?: string }) {
  const file = form.get('image');
  const removal = form.getAll('removeImage');
  if (removal.length > 1 || (removal.length === 1 && removal[0] !== 'on'))
    return { error: 'Choose one image change.' };
  const remove = removal.length === 1;
  if (typeof file === 'string' || form.getAll('image').length > 1) return { error: imageHint };
  // Empty browser file controls use a zero-byte entry with an empty name.
  const replace = file && (file.size > 0 || file.name !== '');
  if (!remove && !replace) return { body: product };
  if (original && !original.imageVersion)
    return { error: 'Reload the product before changing its image.' };
  const imageVersion = original?.imageVersion;
  if (remove) {
    if (!original || replace) return { error: 'Choose one image change.' };
    return { body: { ...product, imageVersion, removeImage: true } };
  }
  if (!file || imageError(file)) return { error: imageHint };
  const body = new FormData();
  body.set('product', JSON.stringify({ ...product, imageVersion }));
  body.set('image', file, 'image');
  return { body };
}
