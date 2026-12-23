import { imageOrigins, productImage, runtimeValue } from '@ecomsaas/api-client';

// URL accepts wildcards and CSP delimiters in a hostname. Never put those
// into a policy, even when the configured storefront origin parses as a URL.
function artworkOrigin() {
  try {
    const origin = runtimeValue('STOREFRONT_URL');
    if (!origin || !/^(?:[a-z0-9.-]+|\[::1\])$/.test(new URL(origin).hostname)) return;
    return origin;
  } catch {
    return;
  }
}

// Bundled artwork lives on the storefront. Only approved external URLs may
// bypass that origin. Resolve both on the server before passing a src to React.
export function thumbnailSource(images: unknown) {
  const image = productImage(images);
  if (!image) return;
  if (image.src.startsWith('https://')) return image.src;
  const origin = artworkOrigin();
  return origin && origin + image.src;
}

export function vendorImagePolicy() {
  const shop = artworkOrigin();
  return ["img-src 'self' blob:", ...(shop ? [shop] : []), ...imageOrigins()].join(' ');
}
