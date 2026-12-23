import { beforeEach, expect, it, vi } from 'vitest';
import { getAuthUser, onboardingState, getStoreIdForAction, requireVendorContext } from './auth';

const { getUser, from } = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn() }));
vi.mock('./supabase/server', () => ({ createClient: async () => ({ auth: { getUser }, from }) }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error('redirect ' + path);
  },
}));
beforeEach(() => vi.resetAllMocks());

it.each(['Customer', 'Buyer', 'Supplier', undefined])(
  'blocks %s before reading vendor data',
  async (role) => {
    getUser.mockResolvedValue({
      data: { user: { id: 'buyer', app_metadata: { role }, user_metadata: { role: 'Vendor' } } },
    });
    await expect(getAuthUser()).rejects.toThrow('redirect /vendor-account');
    await expect(requireVendorContext()).rejects.toThrow('redirect /vendor-account');
    expect(await getStoreIdForAction()).toHaveProperty('error');
    expect(from).not.toHaveBeenCalled();
  }
);
it.each(['Vendor', 'Admin'])('keeps legitimate %s access', async (role) => {
  const user = { id: 'seller', app_metadata: { role } };
  getUser.mockResolvedValue({ data: { user } });
  expect(await getAuthUser()).toBe(user);
});

function vendor(completed: boolean, store: unknown, error?: unknown) {
  getUser.mockResolvedValue({ data: { user: { id: 'seller', app_metadata: { role: 'Vendor' } } } });
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi
      .fn()
      .mockResolvedValueOnce({ data: { id: 'v', onboarding_completed: completed } })
      .mockResolvedValueOnce({ data: store, error }),
  };
  from.mockReturnValue(query);
  return query;
}
it.each([true, false])(
  'redirects a vendor with a stored shop even when onboarding_completed=%s',
  async (completed) => {
    const query = vendor(completed, { id: 'original', is_active: false });
    await expect(onboardingState()).rejects.toThrow('redirect /dashboard');
    expect(query.eq).toHaveBeenCalledWith('vendor_profile_id', 'v');
    expect(query.order.mock.calls).toEqual([['created_at'], ['id']]);
  }
);
it('distinguishes a first setup, orphaned completion and a failed read', async () => {
  vendor(false, null);
  expect(await onboardingState()).toBe('new');
  vendor(true, null);
  expect(await onboardingState()).toBe('missing-store');
  vendor(false, null, { code: 'offline' });
  await expect(onboardingState()).rejects.toThrow('Store lookup failed');
});
