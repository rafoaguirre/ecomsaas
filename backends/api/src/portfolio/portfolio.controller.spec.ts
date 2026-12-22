import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { RedisCache } from '@ecomsaas/infrastructure/cache';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { PortfolioController } from './portfolio.controller';

const secret = 'e'.repeat(64);
const rpc = vi.fn();
const countInWindow = vi.fn();
const controller = new PortfolioController(
  { rpc } as unknown as SupabaseClient,
  { countInWindow } as unknown as RedisCache
);
beforeEach(() => {
  vi.stubEnv('PORTFOLIO_INTERNAL_KEY', secret);
  vi.stubEnv('STOREFRONT_MODE', 'portfolio');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it('defaults to closed and never accepts browser or malformed credentials', async () => {
  for (const value of ['', secret.slice(1), 'c'.repeat(64), '👋'.repeat(32)])
    await expect(controller.catalog(value)).rejects.toMatchObject({ status: 404 });
  vi.stubEnv('STOREFRONT_MODE', undefined);
  await expect(controller.catalog(secret)).rejects.toMatchObject({ status: 404 });
  expect(rpc).not.toHaveBeenCalled();
});
it('only calls the scoped projection and fails closed on missing data', async () => {
  rpc
    .mockResolvedValueOnce({ data: { stores: [], products: [] } })
    .mockResolvedValueOnce({ error: 'unavailable' });
  await expect(controller.catalog(secret)).resolves.toEqual({ stores: [], products: [] });
  await expect(controller.catalog(secret)).rejects.toMatchObject({ status: 503 });
  expect(rpc.mock.calls).toEqual([['portfolio_catalog_v1'], ['portfolio_catalog_v1']]);
});
it('enforces per-visitor and per-action limits without raw addresses in Redis keys', async () => {
  const ip = '192.0.2.3';
  await expect(controller.check(secret, 'missing', 'browse')).rejects.toMatchObject({
    status: 503,
  });
  await expect(controller.check(secret, ip, 'unknown')).rejects.toMatchObject({ status: 503 });
  await expect(controller.check('', ip, 'browse')).rejects.toMatchObject({ status: 404 });
  expect(countInWindow).not.toHaveBeenCalled();
  countInWindow.mockResolvedValueOnce(120).mockResolvedValueOnce(6);
  await expect(controller.check(secret, ip, 'checkout')).rejects.toMatchObject({ status: 429 });
  expect(countInWindow.mock.calls[0]).toEqual([
    expect.stringMatching(/^portfolio:browse:[a-f0-9]{64}$/),
    60,
  ]);
  expect(countInWindow.mock.calls[1]).toEqual([
    expect.stringMatching(/^portfolio:checkout:[a-f0-9]{64}$/),
    60,
  ]);
  vi.stubEnv('PORTFOLIO_SEARCH_LIMIT', '1');
  countInWindow.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
  await expect(controller.check(secret, ip, 'search')).rejects.toMatchObject({ status: 429 });
  vi.stubEnv('PORTFOLIO_BROWSE_LIMIT', '0');
  await expect(controller.check(secret, ip, 'browse')).rejects.toMatchObject({ status: 503 });
  await expect(
    new PortfolioController({} as SupabaseClient, null).check(secret, ip, 'browse')
  ).rejects.toMatchObject({ status: 503 });
});
