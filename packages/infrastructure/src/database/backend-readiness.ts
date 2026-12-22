import type { SupabaseClient } from './SupabaseClient';

/**
 * Probe the database actually selected by the runtime, before opening the
 * HTTP port or starting workers. Keep this RPC available for compatible
 * rollbacks when adding another schema version.
 */
export async function requireBackendSchema(client: SupabaseClient): Promise<void> {
  const { data, error } = await client
    .rpc('backend_ready_20261223')
    .abortSignal(AbortSignal.timeout(10_000));
  if (error || data !== true) {
    throw new Error(
      'Database readiness check failed. Verify Supabase access and apply migrations through 20261223000001 before starting this release.'
    );
  }
}
