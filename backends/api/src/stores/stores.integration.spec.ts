import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { GetStore, CreateStore, UpdateStore } from '@ecomsaas/application/use-cases';
import { createSupabaseClient } from '@ecomsaas/infrastructure/database';
import { SupabaseStoreRepository } from './repositories/supabase-store.repository';
import { ConcurrencyError, StoreModel, StoreType, ok } from '@ecomsaas/domain';
import { STORE_REPOSITORY } from './store.tokens';
import { OwnershipVerifier } from '../common/authorization/ownership-verifier';
import { StoresService } from './stores.service';

describe('Stores integration', () => {
  const storeData = {
    id: 'store-1',
    vendorProfileId: 'vendor-1',
    name: 'Demo Store',
    slug: 'demo-store',
    storeType: StoreType.General,
    address: {
      street: '123 Main',
      city: 'Halifax',
      province: 'NS',
      country: 'CA',
      postalCode: 'A1A1A1',
    },
    metadata: { vendorName: 'Demo Vendor' },
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const mockRepo = {
    findById: vi.fn(),
    findBySlug: vi.fn(),
    findByVendorId: vi.fn(),
    findActive: vi.fn(),
    save: vi.fn(),
    delete: vi.fn(),
    slugExists: vi.fn(),
  };

  it.each([true, false])(
    'rejects a save racing a visibility change from %s',
    async (showFullAddress) => {
      const original = StoreModel.fromData({ ...storeData, metadata: { showFullAddress } });
      const request = vi.fn().mockResolvedValue(Response.json([]));
      vi.stubGlobal('fetch', request);
      try {
        const repo = new SupabaseStoreRepository(
          createSupabaseClient({ url: 'https://store.example.test', key: 'fixture' })
        );
        vi.spyOn(repo, 'findById').mockResolvedValue(ok(original));
        const result = await new UpdateStore(repo).execute({ id: original.id, name: 'Later edit' });
        const [url, options] = request.mock.calls[0] ?? [];
        expect(options.method).toBe('PATCH');
        const filters = new URL(url).searchParams;
        expect(filters.get('id')).toBe('eq.' + original.id);
        expect(filters.get('metadata')).toBe(
          (showFullAddress ? 'cs.' : 'not.cs.') + '{"showFullAddress":true}'
        );
        expect(result.isErr() && result.error).toBeInstanceOf(ConcurrencyError);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('wires service -> use case and returns mapped store response', async () => {
    const getStore = {
      execute: vi.fn().mockResolvedValue(ok(StoreModel.fromData(storeData))),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        StoresService,
        { provide: GetStore, useValue: getStore },
        { provide: CreateStore, useValue: { execute: vi.fn() } },
        { provide: UpdateStore, useValue: { execute: vi.fn() } },
        { provide: STORE_REPOSITORY, useValue: mockRepo },
        {
          provide: OwnershipVerifier,
          useValue: {
            resolveVendorProfileId: vi.fn(),
            verifyStoreOwnership: vi.fn(),
            assertStoreOwnership: vi.fn(),
            verifyProductOwnership: vi.fn(),
            assertOrderAccess: vi.fn(),
          },
        },
      ],
    }).compile();

    const service = moduleRef.get(StoresService);
    const result = await service.getBySlugPublic('demo-store');

    expect(result.name).toBe('Demo Store');
    expect(result.vendorName).toBe('Demo Vendor');
    expect(getStore.execute).toHaveBeenCalledWith({
      identifier: 'demo-store',
      identifierType: 'slug',
    });
  });
});
