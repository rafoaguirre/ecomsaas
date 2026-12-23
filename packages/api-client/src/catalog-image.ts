import { imageOrigins } from './runtime';

// Apply the same policy to API responses and old, persisted cart items.
export function catalogImage(src: unknown) {
  if (typeof src !== 'string') return;
  if (/^\/catalog\/[a-z0-9-]{1,64}\.webp$/.test(src)) return { src };
  if (!src.startsWith('https://') || /[\\\s#]/.test(src)) return;
  try {
    const url = new URL(src);
    if (url.username || url.password || !imageOrigins().includes(url.origin)) return;
    // Never route an external URL through the server's image optimizer.
    return { src: url.href, unoptimized: true, referrerPolicy: 'no-referrer' as const };
  } catch {
    return;
  }
}

// Stored rows and persisted cart data can predate the current catalog format.
// Return only the display fields, never the original image object.
export function productImage(images: unknown) {
  if (!Array.isArray(images)) return;
  const main = images.find((image) => image?.main) ?? images[0];
  const source = catalogImage(main?.src);
  if (!source) return;
  return { ...source, alt: typeof main.alt === 'string' ? main.alt : undefined };
}
