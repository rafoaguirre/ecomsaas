import { UpdateStoreRequestSchema } from '@ecomsaas/validation/schemas';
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

  async function rejectedEdit(original: StoreModel, input: unknown) {
    const request = vi
      .fn()
      .mockResolvedValue(
        Response.json({ code: 'PT409', message: 'Store changed' }, { status: 409 })
      );
    vi.stubGlobal('fetch', request);
    try {
      const repo = new SupabaseStoreRepository(
        createSupabaseClient({ url: 'https://store.example.test', key: 'fixture' })
      );
      vi.spyOn(repo, 'findById').mockResolvedValue(ok(original));
      const body = UpdateStoreRequestSchema.parse(input);
      const result = await new UpdateStore(repo).execute({ id: original.id, ...body });
      expect(result.isErr() && result.error).toBeInstanceOf(ConcurrencyError);
      expect(request).toHaveBeenCalledTimes(1);
      const [url, options] = request.mock.calls[0] ?? [];
      expect(options.method).toBe('POST');
      expect(new URL(url).pathname).toBe('/rest/v1/rpc/edit_store_settings');
      return JSON.parse(options.body);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it.each([true, false])(
    'rejects a save racing a visibility change from %s',
    async (showFullAddress) => {
      const original = StoreModel.fromData({
        ...storeData,
        metadata: { ...storeData.metadata, showFullAddress },
        phoneNumber: '1111111',
      });
      const rpc = await rejectedEdit(original, {
        phoneNumber: '2222222',
        expected: { phoneNumber: null },
        metadata: { ...original.metadata, showFullAddress: !showFullAddress },
      });
      expect(rpc).toEqual({
        p_id: original.id,
        p_vendor_profile_id: original.vendorProfileId,
        p_expected: {
          phone_number: null,
          metadata: { showFullAddress },
          ...(!showFullAddress && { address: original.address }),
        },
        p_changes: { phone_number: '2222222', metadata: { showFullAddress: !showFullAddress } },
      });
    }
  );

  it.each([
    { address: { ...storeData.address, city: 'Montreal' } },
    { metadata: { showFullAddress: true } },
  ])('compares the address and its visibility together for %j', async (changes) => {
    const original = StoreModel.fromData({
      ...storeData,
      metadata: { showFullAddress: true },
    });
    const address = { ...storeData.address, city: 'Ottawa' };
    const rpc = await rejectedEdit(original, {
      ...changes,
      expected: { address, showFullAddress: false },
    });
    expect(rpc.p_expected).toEqual({ address, metadata: { showFullAddress: false } });
    expect(rpc.p_changes).toEqual(changes);
  });

  it('does not write the joined vendor name when a client returns store metadata', async () => {
    const original = StoreModel.fromData(storeData);
    const client = createSupabaseClient({ url: 'https://store.example.test', key: 'fixture' });
    const rpc = vi.spyOn(client, 'rpc').mockImplementation(() => {
      throw new Error('Unexpected write');
    });
    const repo = new SupabaseStoreRepository(client);
    vi.spyOn(repo, 'findById').mockResolvedValue(ok(original));
    const saved = await new UpdateStore(repo).execute({
      id: original.id,
      metadata: original.metadata,
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(saved).toEqual(ok(original));
  });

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
