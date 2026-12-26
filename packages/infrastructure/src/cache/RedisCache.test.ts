import { afterEach, describe, expect, it, vi } from 'vitest';
import { RedisCache } from './RedisCache';

const listen = vi.hoisted(() => vi.fn<(name: string, listener: (error: Error) => void) => void>());
vi.mock('ioredis', () => ({
  default: class {
    on = listen;
  },
}));

describe('cache connection errors', () => {
  afterEach(() => {
    listen.mockClear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([{ host: 'localhost' }, { url: 'redis://localhost' }])(
    'handles cache errors before connect and bounds repeated warnings',
    (options) => {
      vi.useFakeTimers();
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const cache = new RedisCache(options);
      expect(cache).toBeDefined();
      const report = listen.mock.calls.find(([event]) => event === 'error')?.[1];
      if (!report) throw new Error('Missing Redis error listener');
      const error = Object.assign(new Error('private hostname'), {
        command: { args: ['private argument'] },
      });
      report(error);
      report(error);
      expect(log.mock.calls).toEqual([['Redis cache error. Check service readiness.']]);
      vi.advanceTimersByTime(60_000);
      log.mockImplementationOnce(() => {
        throw new Error('logging unavailable');
      });
      expect(() => report(error)).not.toThrow();
      expect(log).toHaveBeenCalledTimes(2);
    }
  );
});
