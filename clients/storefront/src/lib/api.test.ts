import { afterEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ['http://api:3000', 'https://api.example.test', 'http://api:3000'],
  [undefined, 'https://api.example.test', 'https://api.example.test'],
  [undefined, undefined, 'http://localhost:3000'],
])(
  'loads the catalog with internal origin %s and public origin %s',
  async (internal, browser, expected) => {
    vi.stubEnv('INTERNAL_API_URL', internal);
    vi.stubEnv('NEXT_PUBLIC_API_URL', browser);
    const request = vi.fn().mockResolvedValue(Response.json({ stores: [], totalCount: 0 }));
    vi.stubGlobal('fetch', request);
    const { fetchStores } = await import('./api');
    await expect(fetchStores({ limit: 20 })).resolves.toMatchObject({ totalCount: 0 });
    expect(request).toHaveBeenCalledWith(expected + '/api/v1/stores?limit=20', expect.anything());
  }
);
