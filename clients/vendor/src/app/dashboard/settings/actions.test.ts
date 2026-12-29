import { ApiError } from '@ecomsaas/api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { serverApi } from '@/lib/server-api-client';
import { updateStore } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getStoreIdForAction: () => ({ storeId: 'shop' }) }));
vi.mock('@/lib/server-api-client', () => ({ serverApi: { put: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());

const original = {
  id: 'shop',
  slug: 'tea',
  name: 'Tea',
  description: 'Tea shop',
  email: 'tea@example.test',
  phone_number: null,
  store_type: 'GENERAL',
  is_active: true,
  showFullAddress: true,
  address: {
    street: 'Street',
    street2: 'Unit 3',
    city: 'Town',
    province: 'NS',
    country: 'CA',
    postalCode: 'B1A1A1',
  },
};

function form() {
  const data = new FormData();
  data.set('storeId', original.id);
  data.set('name', original.name);
  data.set('description', original.description);
  data.set('email', original.email);
  data.set('storeType', original.store_type);
  data.set('isActive', 'on');
  return data;
}

it('cannot reactivate a store or overwrite unrelated settings from a stale phone edit', async () => {
  const data = form();
  data.set('phone', '5555555');
  await updateStore(original, data);
  expect(serverApi.put).toHaveBeenLastCalledWith('/api/v1/stores/shop', {
    phoneNumber: '5555555',
    expected: { phoneNumber: null },
  });
});

it('includes deliberate deactivation and privacy edits with their original values', async () => {
  const data = form();
  data.delete('isActive');
  data.set('email', ' ');
  data.set('showFullAddress', 'false');
  await updateStore(original, data);
  expect(serverApi.put).toHaveBeenLastCalledWith('/api/v1/stores/shop', {
    isActive: false,
    metadata: { showFullAddress: false },
    expected: { isActive: true, showFullAddress: true },
  });
});

it('guards complete address edits without republishing a stale address preference', async () => {
  const data = form();
  for (const [key, value] of Object.entries(original.address))
    if (key !== 'street2') data.set(key, value);
  data.set('city', 'Halifax');
  data.set('showFullAddress', 'true');
  await updateStore(original, data);
  expect(serverApi.put).toHaveBeenLastCalledWith('/api/v1/stores/shop', {
    address: { ...original.address, city: 'Halifax' },
    expected: { address: original.address },
  });
});

it('skips a no-op save even if the checkbox was toggled back', async () => {
  const data = form();
  data.set('showFullAddress', 'true');
  await updateStore(original, data);
  expect(serverApi.put).not.toHaveBeenCalled();
});

it('asks the vendor to reload on a conflicting edit without retrying the write', async () => {
  const data = form();
  data.set('name', 'New shop');
  vi.mocked(serverApi.put).mockRejectedValueOnce(new ApiError(409, 'Store changed'));
  expect((await updateStore(original, data)).error).toMatch(/Reload/);
  expect(serverApi.put).toHaveBeenCalledTimes(1);
});
