import { vi, it, expect, afterEach } from 'vitest';
import { createApiClient, ApiError } from '@ecomsaas/api-client';
const client = createApiClient({ baseUrl: '', getAuthHeaders: async () => ({}) });
afterEach(() => {
  vi.unstubAllGlobals();
});
it('keeps domain fields and accepts only safe field error entries', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json(
      {
        message: 'Fix fields',
        details: {
          field: 'slug',
          fieldErrors: {
            'address.city': 'Enter a city',
            email: ['unexpected'],
            constructor: 'bad',
            'bad/key': 'unsafe',
          },
        },
      },
      { status: 400 }
    )
  );
  await expect(client.get('/')).rejects.toMatchObject({
    status: 400,
    message: 'Fix fields',
    field: 'slug',
    fieldErrors: { 'address.city': 'Enter a city' },
  });
  const err = await client.get('/').catch((e) => e);
  if (!(err instanceof ApiError)) throw new Error('Expected an API error');
  expect(Object.keys(err.fieldErrors ?? {})).toEqual(['address.city']);
});
it.each(['not JSON', 'null', '{"message":{}}'])(
  'falls back to status text on malformed response %s',
  async (raw) => {
    vi.stubGlobal('fetch', async () => new Response(raw, { status: 503, statusText: 'Offline' }));
    await expect(client.get('/')).rejects.toMatchObject({ message: 'Offline', status: 503 });
    expect(new ApiError(409, 'Conflict').message).toBe('Conflict');
  }
);
