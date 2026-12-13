import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { GetUser, UpdateUser } from '@ecomsaas/application/use-cases';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { CUSTOMER_NAME_READER, USER_REPOSITORY } from './user.tokens';
import { SupabaseUserRepository } from './repositories/supabase-user.repository';

@Module({
  imports: [AuthModule],
  controllers: [UsersController],
  providers: [
    UsersService,
    SupabaseUserRepository,
    { provide: CUSTOMER_NAME_READER, useExisting: SupabaseUserRepository },
    {
      provide: USER_REPOSITORY,
      useExisting: SupabaseUserRepository,
    },
    {
      provide: GetUser,
      useFactory: (repo: SupabaseUserRepository) => new GetUser(repo),
      inject: [SupabaseUserRepository],
    },
    {
      provide: UpdateUser,
      useFactory: (repo: SupabaseUserRepository) => new UpdateUser(repo),
      inject: [SupabaseUserRepository],
    },
  ],
  exports: [UsersService, USER_REPOSITORY, CUSTOMER_NAME_READER],
})
export class UsersModule {}
