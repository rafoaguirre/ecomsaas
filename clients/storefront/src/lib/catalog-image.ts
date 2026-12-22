import { imageOrigins } from '@ecomsaas/api-client';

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
