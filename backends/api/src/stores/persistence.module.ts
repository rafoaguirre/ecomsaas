import { Module } from '@nestjs/common';
import { STORE_REPOSITORY } from './store.tokens';
import { SupabaseStoreRepository } from './repositories/supabase-store.repository';
@Module({
  providers: [
    SupabaseStoreRepository,
    { provide: STORE_REPOSITORY, useExisting: SupabaseStoreRepository },
  ],
  exports: [STORE_REPOSITORY, SupabaseStoreRepository],
})
export class StorePersistenceModule {}
