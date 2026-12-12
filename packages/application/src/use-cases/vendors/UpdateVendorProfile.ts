import type { NotFoundError } from '@ecomsaas/domain';
import { type VendorProfileModel, type Result, ok, err } from '@ecomsaas/domain';
import type { TypedAddress } from '@ecomsaas/domain/value-objects';
import type { VendorProfileRepository } from '../../ports';

export interface UpdateVendorProfileInput {
  id: string;
  businessName?: string;
  phone?: string;
  phoneCountryCode?: string;
  addresses?: TypedAddress[];
  metadata?: Record<string, unknown>;
}

export class UpdateVendorProfile {
  constructor(private readonly vendorProfileRepository: VendorProfileRepository) {}

  async execute(
    input: UpdateVendorProfileInput
  ): Promise<Result<VendorProfileModel, NotFoundError | Error>> {
    const findResult = await this.vendorProfileRepository.findById(input.id);

    if (findResult.isErr()) {
      return err(findResult.error);
    }

    let profile = findResult.value;

    if (input.businessName !== undefined) {
      profile = profile.updateBusinessName(input.businessName);
    }

    if (input.addresses !== undefined) {
      profile = profile.updateAddresses(input.addresses);
    }

    profile = profile.editDetails(input);
    const saveResult = await this.vendorProfileRepository.save(profile);

    if (saveResult.isErr()) {
      return err(saveResult.error);
    }

    return ok(saveResult.value);
  }
}
