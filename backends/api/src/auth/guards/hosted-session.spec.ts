import { SupabaseTokenVerifier } from '../supabase-token-verifier';
import { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '@nestjs/common';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SupabaseAuthGuard } from './supabase-auth.guard';

const origin = 'https://auth.example.test';
const claims = {
  iss: origin + '/auth/v1',
  aud: 'authenticated',
  role: 'authenticated',
  sub: 'buyer',
  exp: Math.floor(Date.now() / 1000) + 600,
};
async function fixture(kid = 'one') {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const key = { ...(await exportJWK(publicKey)), kid, alg: 'ES256' };
  const sign = (extra: Record<string, unknown> = {}) =>
    new SignJWT({ ...claims, ...extra }).setProtectedHeader({ alg: 'ES256', kid }).sign(privateKey);
  return { key, sign };
}
function setup() {
  return new SupabaseAuthGuard(
    new SupabaseTokenVerifier(
      new ConfigService({ SUPABASE_URL: origin, SUPABASE_JWT_MODE: 'jwks' })
    )
  );
}
async function session(guard: SupabaseAuthGuard, token: string) {
  const req = { headers: { authorization: 'Bearer ' + token }, user: undefined };
  await guard.canActivate({
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext);
  return req.user;
}
describe('hosted Supabase sessions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it('accepts signed app roles, caches project keys and rotates them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let pair = await fixture();
    const fetchKeys = vi.fn(async () => Response.json({ keys: [pair.key] }));
    vi.stubGlobal('fetch', fetchKeys);
    const guard = setup();
    expect(
      await session(guard, await pair.sign({ app_metadata: { role: 'Vendor' } }))
    ).toMatchObject({ role: 'Vendor' });
    expect(
      await session(
        guard,
        await pair.sign({ user_metadata: { role: 'Admin' }, app_metadata: { role: 42 } })
      )
    ).toMatchObject({ role: 'Customer' });
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    expect(fetchKeys).toHaveBeenCalledWith(
      origin + '/auth/v1/.well-known/jwks.json',
      expect.anything()
    );
    pair = await fixture('two');
    vi.advanceTimersByTime(31000);
    expect(await session(guard, await pair.sign())).toMatchObject({ id: 'buyer' });
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });
  it('fails closed on invalid verification settings', () => {
    for (const mode of ['hs256', 'unknown']) {
      expect(
        () =>
          new SupabaseTokenVerifier(
            new ConfigService({
              SUPABASE_URL: origin,
              SUPABASE_JWT_MODE: mode,
              SUPABASE_JWT_SECRET: '',
            })
          )
      ).toThrow();
    }
    expect(
      () =>
        new SupabaseTokenVerifier(
          new ConfigService({ SUPABASE_URL: 'http://remote.test', SUPABASE_JWT_MODE: 'jwks' })
        )
    ).toThrow();
  });
  it('rejects invalid claims, signatures and algorithms', async () => {
    const pair = await fixture();
    vi.stubGlobal('fetch', async () => Response.json({ keys: [pair.key] }));
    const guard = setup();
    for (const payload of [
      { iss: 'wrong' },
      { aud: 'wrong' },
      { sub: '' },
      { sub: undefined },
      { sub: 35 },
      { exp: undefined },
      { exp: 0 },
      { role: 'anon' },
      { role: 'service_role' },
    ]) {
      await expect(session(guard, await pair.sign(payload))).rejects.toMatchObject({ status: 401 });
    }
    for (const kid of ['one', 'unknown']) {
      await expect(session(guard, await (await fixture(kid)).sign())).rejects.toMatchObject({
        status: 401,
      });
    }
    const hs = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new Uint8Array(32));
    await expect(session(guard, hs)).rejects.toMatchObject({ status: 401 });
  });
  it('reports a key service outage without accepting credentials', async () => {
    const token = await (await fixture()).sign();
    for (const fail of [
      async () => new Response(null, { status: 503 }),
      async () => {
        throw new Error('offline');
      },
    ]) {
      vi.stubGlobal('fetch', fail);
      await expect(session(setup(), token)).rejects.toMatchObject({ status: 503 });
    }
  });
});
