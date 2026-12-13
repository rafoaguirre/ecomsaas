import { beforeEach, expect, it, vi } from 'vitest';
import { getAuthUser, getStoreIdForAction, requireVendorContext } from './auth';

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
