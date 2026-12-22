import { Module } from '@nestjs/common';
import { CompleteOnboarding } from '@ecomsaas/application/use-cases';
import type { InitialStoreRepository } from '@ecomsaas/application/ports';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import { AuthModule } from '../auth/auth.module';
import { STORE_REPOSITORY } from '../stores/store.tokens';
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
      inject: [STORE_REPOSITORY],
      useFactory: (stores: InitialStoreRepository) =>
        new CompleteOnboarding(stores, createIdGenerator()),
    },
  ],
})
export class OnboardingModule {}
