import { privateOnly, webAudience } from '@ecomsaas/api-client/access';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';

// Check again at the point of use. Never authorize an action or a query from a client flag.
export const publicVisitor = cache(async () => {
  if (privateOnly() && process.env.WEB_RUNTIME !== 'test') return false;
  const audience = await webAudience(await headers(), 'storefront');
  if (audience === 'deny') notFound();
  return audience === 'public';
});

export async function requirePrivate() {
  if (await publicVisitor()) notFound();
}
