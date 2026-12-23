import { imageOrigins } from '@ecomsaas/api-client';
import { serverApi } from './server-api-client';

export async function imageUploadsEnabled() {
  const trusted = imageOrigins();
  if (!trusted.length) return false;
  try {
    const { origin } = await serverApi.get<{ origin: string | null }>(
      '/api/v1/products/images/config',
      { cache: 'no-store', signal: AbortSignal.timeout(3000) }
    );
    return !!origin && trusted.includes(origin);
  } catch {
    // The editor must also work during rolling upgrades or without storage.
    return false;
  }
}
