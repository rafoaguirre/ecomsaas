import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CreateProduct, GetProduct, UpdateProduct } from '@ecomsaas/application/use-cases';
import type { StoreRepository } from '@ecomsaas/application/ports';
import { createStorage } from '@ecomsaas/infrastructure/storage';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import { StoresModule } from '../stores';
import { OwnershipModule } from '../common/authorization';
import { STORE_REPOSITORY } from '../stores/store.tokens';
import { ProductsController } from './products.controller';
import { publicImageBase, type ProductImageStorage } from './product-images';
import { ProductsService } from './products.service';
import { PRODUCT_REPOSITORY, PRODUCT_STORAGE } from './product.tokens';
import { SupabaseProductRepository } from './repositories/supabase-product.repository';

@Module({
  imports: [AuthModule, StoresModule, OwnershipModule],
  controllers: [ProductsController],
  providers: [
    { provide: 'PRODUCT_IDS', useFactory: () => createIdGenerator() },
    ProductsService,
    SupabaseProductRepository,
    {
      provide: PRODUCT_REPOSITORY,
      useExisting: SupabaseProductRepository,
    },
    {
      provide: PRODUCT_STORAGE,
      useFactory: (config: ConfigService): ProductImageStorage | null => {
        const bucket = config.get<string>('STORAGE_BUCKET');
        const publicBase = publicImageBase(
          config.get('STORAGE_PUBLIC_BASE_URL'),
          config.get('STOREFRONT_IMAGE_ORIGINS')
        );
        if (config.get('STORAGE_PROVIDER') !== 's3' || !bucket || !publicBase) return null;
        return {
          publicBase,
          objects: createStorage({
            type: 's3',
            bucket,
            region: config.get('STORAGE_REGION'),
            s3: {
              endpoint: config.get('STORAGE_ENDPOINT'),
              accessKeyId: config.get('AWS_ACCESS_KEY_ID'),
              secretAccessKey: config.get('AWS_SECRET_ACCESS_KEY'),
              forcePathStyle: config.get('STORAGE_FORCE_PATH_STYLE') === 'true',
            },
          }),
        };
      },
      inject: [ConfigService],
    },
    {
      provide: GetProduct,
      useFactory: (repo: SupabaseProductRepository) => new GetProduct(repo),
      inject: [SupabaseProductRepository],
    },
    {
      provide: CreateProduct,
      useFactory: (repo: SupabaseProductRepository, storeRepo: StoreRepository) =>
        new CreateProduct(repo, storeRepo),
      inject: [SupabaseProductRepository, STORE_REPOSITORY],
    },
    {
      provide: UpdateProduct,
      useFactory: (repo: SupabaseProductRepository) => new UpdateProduct(repo),
      inject: [SupabaseProductRepository],
    },
  ],
  exports: [ProductsService, PRODUCT_REPOSITORY],
})
export class ProductsModule {}
