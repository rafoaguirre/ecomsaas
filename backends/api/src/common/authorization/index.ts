import { Module } from '@nestjs/common';
import { StorePersistenceModule } from '../../stores/persistence.module';
import { VendorsModule } from '../../vendors';
import { OwnershipVerifier } from './ownership-verifier';

@Module({
  imports: [StorePersistenceModule, VendorsModule],
  providers: [OwnershipVerifier],
  exports: [OwnershipVerifier],
})
export class OwnershipModule {}
