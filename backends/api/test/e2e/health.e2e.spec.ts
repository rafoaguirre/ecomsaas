import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { authHeader, createTestApp, type TestApp } from '../helpers';

describe('Health (e2e)', () => {
  let testApp: TestApp;

  beforeEach(async () => {
    testApp = await createTestApp();
    // Keep the whole probe sequence on one loopback listener, including clock advances.
    await testApp.app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    await testApp?.close();
    vi.useRealTimers();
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

  it.each(['health', 'checkout'])(
    'recovers %s without freezing the other route’s allowance',
    async (first) => {
      const server = testApp.app.getHttpServer();
      const checkout = `/api/v1/stores/${crypto.randomUUID()}/checkout`;
      const healthRoute = { send: () => request(server).get('/health'), limit: 30, status: 200 };
      // A 401 means the request reached authentication without consuming an actual purchase.
      const checkoutRoute = { send: () => request(server).post(checkout), limit: 5, status: 401 };
      const [blocked, other] =
        first === 'health' ? [healthRoute, checkoutRoute] : [checkoutRoute, healthRoute];
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

      for (let i = 0; i < blocked.limit; i++) await blocked.send().expect(blocked.status);
      await blocked.send().expect(429);
      await vi.advanceTimersByTimeAsync(30_000);
      for (let i = 0; i < other.limit; i++) await other.send().expect(other.status);
      await vi.advanceTimersByTimeAsync(29_999);
      await blocked.send().expect(429);
      await vi.advanceTimersByTimeAsync(1);
      await blocked.send().expect(blocked.status);
      await vi.advanceTimersByTimeAsync(30_000);
      for (let i = 0; i < other.limit; i++) await other.send().expect(other.status);
      await other.send().expect(429);
    }
  );

  it('limits cancel, recovery and resume independently and restores each after a minute', async () => {
    const server = testApp.app.getHttpServer();
    const buyer = authHeader(crypto.randomUUID(), { role: 'Customer' });
    const path = `/api/v1/stores/${crypto.randomUUID()}/checkout/${crypto.randomUUID()}`;
    // A signed request with an empty body reaches schema validation (400)
    // without executing a checkout operation. A blocked request stops at 429.
    const send = (action: string) =>
      request(server)
        .post(path + '/' + action)
        .set('Authorization', buyer)
        .send({});
    const actions = { cancel: 5, recover: 10, resume: 5 };
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

    for (const [action, limit] of Object.entries(actions)) {
      for (let i = 0; i < limit; i++) await send(action).expect(400);
      const blocked = await send(action).expect(429);
      expect(Number(blocked.headers['retry-after-strict'])).toBe(60);
    }
    await vi.advanceTimersByTimeAsync(59_999);
    for (const action of Object.keys(actions)) await send(action).expect(429);
    await vi.advanceTimersByTimeAsync(1);
    for (const action of Object.keys(actions)) await send(action).expect(400);
    expect(testApp.supabaseClient.rpc).not.toHaveBeenCalled();
    expect(testApp.supabaseClient.from).not.toHaveBeenCalled();
  });

  it('retains the global strict limit on routes without a checkout override', async () => {
    const server = testApp.app.getHttpServer();
    const lookup = `/api/v1/stores/${crypto.randomUUID()}/checkout/${crypto.randomUUID()}`;
    for (let i = 0; i < 10; i++) await request(server).get(lookup).expect(401);
    await request(server).get(lookup).expect(429);
    await request(server).get('/health').expect(200);
  });
});
