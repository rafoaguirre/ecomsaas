import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RateLimitStorage } from './rate-limit-storage';

describe('RateLimitStorage', () => {
  let storage: RateLimitStorage;
  beforeEach(() => {
    vi.useFakeTimers();
    storage = new RateLimitStorage();
  });
  afterEach(() => {
    storage.onApplicationShutdown();
    vi.useRealTimers();
  });

  it('isolates clients and policies and expires each accepted request on schedule', async () => {
    const hit = (client: string, policy = 'strict') =>
      storage.increment(client, 60_000, 2, 60_000, policy);
    await hit('a');
    await hit('a');
    expect(await hit('a')).toMatchObject({ isBlocked: true, timeToBlockExpire: 60 });
    vi.advanceTimersByTime(10_000);
    await hit('b');
    await hit('a', 'default');
    vi.advanceTimersByTime(20_000);
    await hit('b');
    expect(await hit('a')).toMatchObject({ totalHits: 3, timeToBlockExpire: 30 });
    vi.advanceTimersByTime(30_000);
    expect(await hit('a')).toMatchObject({ isBlocked: false, totalHits: 1 });
    vi.advanceTimersByTime(10_000);
    expect(await hit('b')).toMatchObject({ isBlocked: false, totalHits: 2, timeToExpire: 20 });
    expect(await hit('a', 'default')).toMatchObject({ totalHits: 1 });
    expect(vi.getTimerCount()).toBe(3);
    vi.advanceTimersByTime(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors a longer block than the hit window and releases timers on shutdown', async () => {
    const hit = () => storage.increment('key', 1000, 1, 3000, 'strict');
    await hit();
    await hit();
    vi.advanceTimersByTime(2500);
    expect(await hit()).toMatchObject({ isBlocked: true, timeToBlockExpire: 1 });
    vi.advanceTimersByTime(500);
    expect(await hit()).toMatchObject({ isBlocked: false, totalHits: 1 });
    storage.onApplicationShutdown();
    expect(vi.getTimerCount()).toBe(0);
    expect(await hit()).toMatchObject({ totalHits: 1 });
  });
});
