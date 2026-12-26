import { describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { HealthController } from './health.controller';

function createMockSupabase(error: unknown = null) {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValue({ error }),
    }),
  } as any;
}

function createMockRedisCache(alive: boolean) {
  return { ping: vi.fn().mockResolvedValue(alive) } as any;
}

describe('HealthController', () => {
  it('shares only in-flight work and probes again immediately after a failure', async () => {
    const db = createMockSupabase();
    const cache = createMockRedisCache(false);
    const controller = new HealthController(db, cache);
    const batch = await Promise.all(Array.from({ length: 12 }, () => controller.check()));
    expect(batch.every((result) => result.status === 'degraded')).toBe(true);
    expect(db.from).toHaveBeenCalledOnce();
    expect(cache.ping).toHaveBeenCalledOnce();

    cache.ping.mockResolvedValue(true);
    expect((await controller.check()).status).toBe('ok');
    expect(db.from).toHaveBeenCalledTimes(2);
    expect(cache.ping).toHaveBeenCalledTimes(2);
  });

  it('bounds concurrent checks, aborts the database and logs only safe transitions', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const db = createMockSupabase();
      const query = db.from('stores');
      const cache = createMockRedisCache(true);
      const stalled = new Promise(() => {});
      query.abortSignal.mockReturnValueOnce(stalled);
      cache.ping.mockReturnValueOnce(stalled);
      const controller = new HealthController(db, cache);
      const result = controller.check();
      expect(query.select).toHaveBeenCalledWith('id', { head: true });
      expect(query.limit).toHaveBeenCalledWith(1);
      expect(cache.ping).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(3000);
      expect(await result).toEqual({
        status: 'degraded',
        timestamp: expect.any(String),
        checks: { database: 'degraded', redis: 'degraded' },
      });
      expect(query.abortSignal.mock.calls[0][0].aborted).toBe(true);
      expect(warn).toHaveBeenCalledWith('Health degraded database=timeout redis=timeout');
      cache.ping.mockRejectedValue(new Error('private detail'));
      await controller.check();
      await controller.check();
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenLastCalledWith('Health degraded database=ok redis=failed');
      cache.ping.mockResolvedValue(true);
      await controller.check();
      expect(log).toHaveBeenCalledWith('Health recovered database=ok redis=ok');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('should return status ok when DB is healthy and Redis disabled', async () => {
    const controller = new HealthController(createMockSupabase(), null);
    const result = await controller.check();

    expect(result.status).toBe('ok');
    expect(result.checks.database).toBe('ok');
    expect(result.checks.redis).toBe('disabled');
    expect(result.timestamp).toBeDefined();
  });

  it('should return degraded when DB query fails', async () => {
    const controller = new HealthController(
      createMockSupabase({ message: 'connection refused' }),
      null
    );
    const result = await controller.check();

    expect(result.status).toBe('degraded');
    expect(result.checks.database).toBe('degraded');
  });

  it('should return ok when both DB and Redis are healthy', async () => {
    const controller = new HealthController(createMockSupabase(), createMockRedisCache(true));
    const result = await controller.check();

    expect(result.status).toBe('ok');
    expect(result.checks.database).toBe('ok');
    expect(result.checks.redis).toBe('ok');
  });

  it('should return degraded when Redis is unhealthy', async () => {
    const controller = new HealthController(createMockSupabase(), createMockRedisCache(false));
    const result = await controller.check();

    expect(result.status).toBe('degraded');
    expect(result.checks.redis).toBe('degraded');
  });
});
