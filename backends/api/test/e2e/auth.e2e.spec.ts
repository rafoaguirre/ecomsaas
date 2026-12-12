import { ConfigService } from '@nestjs/config';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { SupabaseTokenVerifier } from '../../src/auth/supabase-token-verifier';
import { afterEach, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestApp, authHeader } from '../helpers';

describe('Auth (e2e)', () => {
  let testApp: TestApp;

  afterEach(async () => {
    await testApp?.close();
  });

  it('accepts hosted sessions through the real guard and checks signed roles', async () => {
    const origin = 'https://auth.example.test';
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const key = { ...(await exportJWK(publicKey)), kid: 'one', alg: 'ES256' };
    const verifier = new SupabaseTokenVerifier(
      new ConfigService({ SUPABASE_URL: origin, SUPABASE_JWT_MODE: 'jwks' })
    );
    testApp = await createTestApp({
      customize: (builder) => builder.overrideProvider(SupabaseTokenVerifier).useValue(verifier),
    });
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ keys: [key] }));
    try {
      for (const role of ['Customer', 'Vendor']) {
        const jwt = await new SignJWT({ role: 'authenticated', app_metadata: { role } })
          .setSubject('one')
          .setIssuedAt()
          .setIssuer(origin + '/auth/v1')
          .setAudience('authenticated')
          .setExpirationTime('5m')
          .setProtectedHeader({ alg: 'ES256', kid: 'one' })
          .sign(privateKey);
        await request(testApp.app.getHttpServer())
          .get('/auth/vendor-check')
          .set('Authorization', 'Bearer ' + jwt)
          .expect(role === 'Vendor' ? 200 : 403);
      }
    } finally {
      spy.mockRestore();
    }
  });

  describe('GET /auth/me', () => {
    it('returns 200 with user payload when authenticated', async () => {
      testApp = await createTestApp({
        auth: { authUser: { id: 'user-1', email: 'user@example.com', role: 'Vendor' } },
      });

      const res = await request(testApp.app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', authHeader('user-1', { role: 'Vendor', email: 'user@example.com' }))
        .expect(200);

      expect(res.body).toMatchObject({
        user: {
          id: 'user-1',
          email: 'user@example.com',
          role: 'Vendor',
        },
      });
    });

    it('returns 401 without auth header', async () => {
      testApp = await createTestApp();

      await request(testApp.app.getHttpServer()).get('/auth/me').expect(401);
    });

    it('returns 401 with invalid token', async () => {
      testApp = await createTestApp({ auth: { authUser: null } });

      await request(testApp.app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', 'Bearer bad-token')
        .expect(401);
    });
  });

  describe('GET /auth/vendor-check', () => {
    it('returns 200 for Vendor role', async () => {
      testApp = await createTestApp({
        auth: { authUser: { id: 'v1', role: 'Vendor' } },
      });

      const res = await request(testApp.app.getHttpServer())
        .get('/auth/vendor-check')
        .set('Authorization', authHeader('v1'))
        .expect(200);

      expect(res.body).toMatchObject({ allowed: true });
    });

    it('returns 200 for Admin role', async () => {
      testApp = await createTestApp({
        auth: { authUser: { id: 'a1', role: 'Admin' } },
      });

      await request(testApp.app.getHttpServer())
        .get('/auth/vendor-check')
        .set('Authorization', authHeader('a1', { role: 'Admin' }))
        .expect(200);
    });

    it('returns 403 for Customer role', async () => {
      testApp = await createTestApp({
        auth: { authUser: { id: 'c1', role: 'Customer' } },
      });

      await request(testApp.app.getHttpServer())
        .get('/auth/vendor-check')
        .set('Authorization', authHeader('c1', { role: 'Customer' }))
        .expect(403);
    });
  });
});
