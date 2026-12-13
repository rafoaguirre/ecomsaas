import { it, vi, expect } from 'vitest';
import {
  ok,
  err,
  VendorProfileModel,
  StoreModel,
  StoreType,
  NotFoundError,
} from '@ecomsaas/domain';
import { CompleteOnboarding } from './CompleteOnboarding';
it('resumes a partial onboarding without creating a second store', async () => {
  const input = { slug: 'tea-shop', name: 'Tea Shop', storeType: StoreType.General };
  const profile = VendorProfileModel.create({ id: 'v', userId: 'user', businessName: 'Example' });
  const store = StoreModel.create({ ...input, id: 's', vendorProfileId: profile.id });
  const create = { execute: vi.fn().mockResolvedValue(ok(store)) };
  const command = new CompleteOnboarding(
    {
      findByUserId: async () => ok(profile),
      save: vi
        .fn()
        .mockResolvedValueOnce(err(new Error('storage failure')))
        .mockResolvedValue(ok(profile.completeOnboarding())),
    },
    {
      findBySlug: vi
        .fn()
        .mockResolvedValueOnce(err(new NotFoundError('Store', input.slug)))
        .mockResolvedValue(ok(store)),
    },
    create
  );
  await expect(command.execute('user', input)).rejects.toThrow('storage failure');
  await expect(command.execute('user', input)).resolves.toEqual(store);
  expect(create.execute).toHaveBeenCalledTimes(1);
});
