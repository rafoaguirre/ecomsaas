import type { NotFoundError } from '@ecomsaas/domain';
import { type StoreModel, type Result, ok, err } from '@ecomsaas/domain';
import type { StoreType } from '@ecomsaas/domain/enums';
import type { Address, OperatingHours } from '@ecomsaas/domain/value-objects';
import type { StoreRepository } from '../../ports';

export interface UpdateStoreInput {
  id: string;
  name?: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  phoneCountryCode?: string;
  address?: Address;
  storeType?: StoreType;
  isActive?: boolean;
  operatingHours?: OperatingHours[];
  metadata?: Record<string, unknown>;
}

export class UpdateStore {
  constructor(private readonly storeRepository: StoreRepository) {}

  async execute(input: UpdateStoreInput): Promise<Result<StoreModel, NotFoundError | Error>> {
    const findResult = await this.storeRepository.findById(input.id);

    if (findResult.isErr()) {
      return err(findResult.error);
    }

    let store = findResult.value;

    if (input.name !== undefined) {
      store = store.updateName(input.name);
    }
    if (input.address !== undefined) {
      store = store.updateAddress(input.address);
    }
    if (input.operatingHours !== undefined) {
      store = store.updateOperatingHours(input.operatingHours);
    }
    if (input.metadata !== undefined) {
      store = store.updateMetadata(input.metadata);
    }
    if (input.isActive === true) {
      store = store.activate();
    } else if (input.isActive === false) {
      store = store.deactivate();
    }

    store = store.editDetails(input);
    const saveResult = await this.storeRepository.save(store, findResult.value);

    if (saveResult.isErr()) {
      return err(saveResult.error);
    }

    return ok(saveResult.value);
  }
}
