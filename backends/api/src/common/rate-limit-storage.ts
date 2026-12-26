import type { OnApplicationShutdown } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';

interface RateWindow {
  expires: number[];
  blockedUntil: number;
  cleanup: NodeJS.Timeout;
}

/** Process-local sliding windows. Nest supplies a key for the handler and client IP. */
export class RateLimitStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly windows = new Map<string, RateWindow>();

  increment(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    const id = `${name}:${key}`;
    const now = Date.now();
    let window = this.windows.get(id);

    // Do not extend an active block on retries. A finished block resets only its own key.
    if (!window || window.blockedUntil <= now) {
      if (window) clearTimeout(window.cleanup);
      const expires =
        window && !window.blockedUntil ? window.expires.filter((end) => end > now) : [];
      expires.push(now + ttl);
      const blocked = expires.length > limit;
      const cleanup = setTimeout(() => this.windows.delete(id), blocked ? blockDuration : ttl);
      cleanup.unref();
      window = { expires, blockedUntil: blocked ? now + blockDuration : 0, cleanup };
      this.windows.set(id, window);
    }

    return Promise.resolve({
      totalHits: window.expires.length,
      timeToExpire: Math.max(0, Math.ceil(((window.expires[0] ?? now) - now) / 1000)),
      isBlocked: window.blockedUntil > now,
      timeToBlockExpire: Math.max(0, Math.ceil((window.blockedUntil - now) / 1000)),
    });
  }

  onApplicationShutdown() {
    for (const { cleanup } of this.windows.values()) clearTimeout(cleanup);
    this.windows.clear();
  }
}
