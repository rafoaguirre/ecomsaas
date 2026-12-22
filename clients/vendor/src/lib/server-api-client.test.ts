import { afterEach, expect, it, vi } from 'vitest';

const session = { auth: { getSession: async () => ({ data: { session: null } }) } };
vi.mock('./supabase/server', () => ({ createClient: async () => session }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('uses the private API for vendor actions even with legacy public settings', async () => {
  vi.stubEnv('INTERNAL_API_URL', 'http://api:3000');
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test');
  const request = vi.fn().mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', request);
  const { serverApi } = await import('./server-api-client');
  await serverApi.get('/api/v1/stores');
  expect(request.mock.calls.map(([url]) => url)).toEqual(['http://api:3000/api/v1/stores']);
});
