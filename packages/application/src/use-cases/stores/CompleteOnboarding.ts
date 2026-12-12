import type { VendorProfileRepository, StoreRepository } from '../../ports';
import type { CreateStore, CreateStoreInput } from './CreateStore';

/** Reuse a previously committed store if the profile update failed. */
export class CompleteOnboarding {
  constructor(
    private readonly profiles: Pick<VendorProfileRepository, 'findByUserId' | 'save'>,
    private readonly stores: Pick<StoreRepository, 'findBySlug'>,
    private readonly create: Pick<CreateStore, 'execute'>
  ) {}
  async execute(userId: string, input: Omit<CreateStoreInput, 'vendorProfileId'>) {
    const profile = await this.profiles.findByUserId(userId);
    if (profile.isErr()) throw profile.error;
    const existing = await this.stores.findBySlug(input.slug);
    const result =
      existing.isOk() && existing.value.vendorProfileId === profile.value.id
        ? existing
        : await this.create.execute({ ...input, vendorProfileId: profile.value.id });
    if (result.isErr()) throw result.error;
    if (!profile.value.onboardingCompleted) {
      const saved = await this.profiles.save(profile.value.completeOnboarding());
      if (saved.isErr()) throw saved.error;
    }
    return result.value;
  }
}
