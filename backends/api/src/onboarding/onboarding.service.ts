import { Injectable } from '@nestjs/common';
import type { CreateStoreRequest, StoreResponse } from '@ecomsaas/contracts';
import type { AuthUser } from '../auth/types/auth-user';
import { VendorsService } from '../vendors/vendors.service';
import { CompleteOnboarding } from '@ecomsaas/application/use-cases';
import { toStoreResponse } from '../stores/dto/store.mapper';

@Injectable()
export class OnboardingService {
  constructor(
    private readonly vendorsService: VendorsService,
    private readonly complete: CompleteOnboarding
  ) {}

  /**
   * Complete vendor onboarding: ensure vendor profile exists, create store,
   * and mark onboarding as complete.
   */
  async onboardStore(input: CreateStoreRequest, user: AuthUser): Promise<StoreResponse> {
    const profile = await this.vendorsService.ensureProfile(user.id, 'My Business');
    return toStoreResponse(await this.complete.execute(user.id, profile.id, input));
  }
}
