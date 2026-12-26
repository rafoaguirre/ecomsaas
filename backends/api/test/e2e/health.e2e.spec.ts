import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestApp } from '../helpers';

describe('Health (e2e)', () => {
  let testApp: TestApp;

  beforeEach(async () => {
    testApp = await createTestApp();
  });

  afterEach(async () => {
    await testApp?.close();
  });

  it('GET /health returns 200 with status ok', async () => {
    const res = await request(testApp.app.getHttpServer()).get('/health').expect(200);

    expect(res.body).toMatchObject({ status: 'ok' });
    expect(res.body.timestamp).toBeDefined();
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('allows overlapping monitoring schedules but bounds probes independently of checkout', async () => {
    const server = testApp.app.getHttpServer();
    const checkout = `/api/v1/stores/${crypto.randomUUID()}/checkout`;
    for (let i = 0; i < 5; i++) await request(server).post(checkout).expect(401);
    await request(server).post(checkout).expect(429);

    for (let i = 0; i < 30; i++) {
      await request(server).get('/health').expect(200);
    }
    const probes = testApp.supabaseClient.__queryBuilder.abortSignal;
    expect(probes).toHaveBeenCalledTimes(30);
    const blocked = await request(server)
      .get('/health')
      .set('X-Forwarded-For', '192.0.2.1')
      .set('CF-Connecting-IP', '192.0.2.2')
      .expect(429);
    expect(Number(blocked.headers['retry-after-strict'])).toBeGreaterThan(0);
    expect(probes).toHaveBeenCalledTimes(30);
    await request(server).post(checkout).expect(429);
  });

  it('retains the global strict limit on routes without a checkout override', async () => {
    const server = testApp.app.getHttpServer();
    const lookup = `/api/v1/stores/${crypto.randomUUID()}/checkout/${crypto.randomUUID()}`;
    for (let i = 0; i < 10; i++) await request(server).get(lookup).expect(401);
    await request(server).get(lookup).expect(429);
    await request(server).get('/health').expect(200);
  });
});
