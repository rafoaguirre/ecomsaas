import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { GetStore, CreateStore, UpdateStore } from '@ecomsaas/application/use-cases';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import { OwnershipModule } from '../common/authorization';
import { StoresController } from './stores.controller';
import { StoresService } from './stores.service';
import { StorePersistenceModule } from './persistence.module';
import { SupabaseStoreRepository } from './repositories/supabase-store.repository';

@Module({
  imports: [AuthModule, StorePersistenceModule, OwnershipModule],
  controllers: [StoresController],
  providers: [
    StoresService,
    {
      provide: GetStore,
      useFactory: (repo: SupabaseStoreRepository) => new GetStore(repo),
      inject: [SupabaseStoreRepository],
    },
    {
      provide: CreateStore,
      useFactory: (repo: SupabaseStoreRepository) => new CreateStore(repo, createIdGenerator()),
      inject: [SupabaseStoreRepository],
    },
    {
      provide: UpdateStore,
      useFactory: (repo: SupabaseStoreRepository) => new UpdateStore(repo),
      inject: [SupabaseStoreRepository],
    },
  ],
  exports: [StoresService, StorePersistenceModule, CreateStore],
})
export class StoresModule {}
