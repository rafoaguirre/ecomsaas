import { StoreModel } from '@ecomsaas/domain';
import type { IdGenerator, InitialStoreRepository } from '../../ports';
import type { CreateStoreInput } from './CreateStore';

/** The first store and completion marker must commit or roll back together. */
export class CompleteOnboarding {
  constructor(
    private readonly stores: InitialStoreRepository,
    private readonly ids: Pick<IdGenerator, 'generate'>
  ) {}

  execute(
    userId: string,
    vendorProfileId: string,
    input: Omit<CreateStoreInput, 'vendorProfileId'>
  ) {
    const draft = StoreModel.create({ ...input, id: this.ids.generate('store'), vendorProfileId });
    return this.stores.completeInitialStore(userId, draft);
  }
}
