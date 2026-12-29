import { ApiError } from '@ecomsaas/api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { serverApi } from '@/lib/server-api-client';
import { addressFields } from '@/lib/store-form';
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

function form(address?: Record<string, unknown>) {
  const data = new FormData();
  data.set('storeId', original.id);
  data.set('name', original.name);
  data.set('description', original.description);
  data.set('email', original.email);
  data.set('storeType', original.store_type);
  data.set('isActive', 'on');
  if (address) for (const key of addressFields) data.set(key, String(address[key] ?? ''));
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

it('ignores form line endings and numeric postal code formatting on a phone-only save', async () => {
  const store = {
    ...original,
    description: 'Tea\nshop',
    address: { ...original.address, postalCode: 10001 },
  };
  const data = form(store.address);
  data.set('description', 'Tea\r\nshop');
  data.set('phone', '5555555');
  await updateStore(store, data);
  expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
    phoneNumber: '5555555',
    expected: { phoneNumber: null },
  });
});

it('ignores line breaks removed by single-line inputs on a phone-only save', async () => {
  const address = { ...original.address, street: 'Unit 2\r\n1 Main St' };
  const data = form(address);
  data.set('name', 'Tea Shop');
  data.set('street', 'Unit 21 Main St');
  data.set('phone', '5555555');
  await updateStore({ ...original, name: 'Tea \nShop', address }, data);
  expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
    phoneNumber: '5555555',
    expected: { phoneNumber: null },
  });
});

it('keeps the exact saved text as the baseline for a deliberate description edit', async () => {
  const description = 'Tea\r\nshop';
  const data = form();
  data.set('description', 'Coffee\nshop');
  await updateStore({ ...original, description }, data);
  expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
    description: 'Coffee\nshop',
    expected: { description },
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

it('guards a private address edit against another tab publishing the old address', async () => {
  const data = form(original.address);
  data.set('city', 'Halifax');
  await updateStore({ ...original, showFullAddress: false }, data);
  expect(serverApi.put).toHaveBeenLastCalledWith('/api/v1/stores/shop', {
    address: { ...original.address, city: 'Halifax' },
    expected: { address: original.address, showFullAddress: false },
  });
});

it('checks the exact address the vendor saw before publishing it without rewriting it', async () => {
  const address = { ...original.address, street2: null, postalCode: 10001 };
  const data = form();
  data.set('showFullAddress', 'true');
  await updateStore({ ...original, address, showFullAddress: false }, data);
  expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
    metadata: { showFullAddress: true },
    expected: { address, showFullAddress: false },
  });
});

it('checks both originals when the vendor changes and publishes the address together', async () => {
  const data = form(original.address);
  data.set('city', 'Halifax');
  data.set('showFullAddress', 'true');
  await updateStore({ ...original, showFullAddress: false }, data);
  expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
    address: { ...original.address, city: 'Halifax' },
    metadata: { showFullAddress: true },
    expected: { address: original.address, showFullAddress: false },
  });
});

it.each([null, '', '  '])(
  'omits a blank second address line (%j) only from the new address',
  async (street2) => {
    const address = { ...original.address, street2, postalCode: 10001 };
    const data = form(address);
    data.set('city', 'Halifax');
    await updateStore({ ...original, address }, data);
    expect(serverApi.put).toHaveBeenCalledWith('/api/v1/stores/shop', {
      address: {
        street: 'Street',
        city: 'Halifax',
        province: 'NS',
        country: 'CA',
        postalCode: '10001',
      },
      expected: { address, showFullAddress: true },
    });
  }
);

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
