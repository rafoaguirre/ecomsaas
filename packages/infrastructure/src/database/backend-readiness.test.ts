import { expect, it, vi } from 'vitest';
import type { SupabaseClient } from './SupabaseClient';
import { requireBackendSchema } from './backend-readiness';

it.each([
  { data: null, error: { code: 'PGRST202' } },
  { data: false, error: null },
  { data: 'true', error: null },
  { data: true, error: { code: '42501' } },
  { data: true, error: null },
])('accepts only the readiness contract %j', async (result) => {
  const abortSignal = vi.fn().mockResolvedValue(result);
  const rpc = vi.fn().mockReturnValue({ abortSignal });
  const probe = requireBackendSchema({ rpc } as unknown as SupabaseClient);
  if (result.error || result.data !== true) {
    await expect(probe).rejects.toThrow('20261229000002');
  } else {
    await expect(probe).resolves.toBeUndefined();
  }
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('backend_ready_20261229');
  expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
});
