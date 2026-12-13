import { AuthModule } from '../auth/auth.module';
import { CreateStore, CompleteOnboarding } from '@ecomsaas/application/use-cases';
import type { StoreRepository, VendorProfileRepository } from '@ecomsaas/application/ports';
import { STORE_REPOSITORY } from '../stores/store.tokens';
import { VENDOR_PROFILE_REPOSITORY } from '../vendors/vendor.tokens';
import { Module } from '@nestjs/common';
import { VendorsModule } from '../vendors';
import { StoresModule } from '../stores';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';

@Module({
  imports: [AuthModule, VendorsModule, StoresModule],
  controllers: [OnboardingController],
  providers: [
    OnboardingService,
    {
      provide: CompleteOnboarding,
      inject: [VENDOR_PROFILE_REPOSITORY, STORE_REPOSITORY, CreateStore],
      useFactory: (
        vendors: VendorProfileRepository,
        stores: StoreRepository,
        create: CreateStore
      ) => new CompleteOnboarding(vendors, stores, create),
    },
  ],
})
export class OnboardingModule {}
