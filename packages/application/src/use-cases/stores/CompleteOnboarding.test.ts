import { it, vi, expect } from 'vitest';
import { StoreModel, StoreType } from '@ecomsaas/domain';
import { CompleteOnboarding } from './CompleteOnboarding';

const input = { slug: 'tea-shop', name: 'Tea Shop', storeType: StoreType.General };

it('uses the authenticated profile and returns the committed shop after a lost reply or stale form', async () => {
  const shop = StoreModel.create({ ...input, id: 'first', vendorProfileId: 'v' });
  const completeInitialStore = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost reply'))
    .mockResolvedValue(shop);
  const command = new CompleteOnboarding({ completeInitialStore }, { generate: () => 'draft' });
  await expect(command.execute('user', 'v', input)).rejects.toThrow('lost reply');
  await expect(
    command.execute('user', 'v', {
      ...input,
      slug: 'another-shop',
      vendorProfileId: 'wrong',
    } as typeof input)
  ).resolves.toBe(shop);
  expect(completeInitialStore).toHaveBeenLastCalledWith(
    'user',
    expect.objectContaining({ vendorProfileId: 'v', slug: 'another-shop', isActive: false })
  );
});

it('validates initial store details before any write', () => {
  const completeInitialStore = vi.fn();
  const command = new CompleteOnboarding({ completeInitialStore }, { generate: () => 'draft' });
  expect(() => command.execute('user', 'v', { ...input, slug: 'bad slug' })).toThrow();
  expect(completeInitialStore).not.toHaveBeenCalled();
});
