import { createApiClient, ApiError } from '@ecomsaas/api-client';
import { createClient } from '@/lib/supabase/client';

async function getAuthHeaders(
  expectedBuyer?: string,
  check?: () => void
): Promise<Record<string, string>> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  check?.();
  if (expectedBuyer && session?.user.id !== expectedBuyer)
    throw new ApiError(401, 'Sign in to the original account.');
  if (session?.access_token) {
    return { Authorization: `Bearer ${session.access_token}` };
  }

  return {};
}

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';
export const api = createApiClient({
  baseUrl,
  getAuthHeaders,
});

export { ApiError };

export function checkoutClient(buyer: string, check: () => void) {
  return createApiClient({
    baseUrl,
    getAuthHeaders: () => getAuthHeaders(buyer, check),
  });
}
