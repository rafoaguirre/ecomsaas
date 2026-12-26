import { Controller, Get, Inject, Logger, Optional } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import type { RedisCache } from '@ecomsaas/infrastructure/cache';
import { SUPABASE_CLIENT } from '../database';
import { REDIS_CACHE_INSTANCE } from '../redis';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
    @Inject(REDIS_CACHE_INSTANCE)
    @Optional()
    private readonly redisCache: RedisCache | null | undefined
  ) {}

  private readonly logger = new Logger(HealthController.name);
  private previous = '';

  @Get()
  @ApiOperation({ summary: 'Health check' })
  async check() {
    const cache = this.redisCache;
    const [database, redis] = await Promise.all([
      probe(async (signal) => {
        const { error } = await this.supabase
          .from('stores')
          .select('id', { head: true })
          .limit(1)
          .abortSignal(signal);
        return !error;
      }),
      cache ? probe(() => cache.ping()) : 'disabled',
    ]);
    const checks = {
      database: database === 'ok' ? 'ok' : 'degraded',
      redis: redis === 'disabled' || redis === 'ok' ? redis : 'degraded',
    };
    const degraded = Object.values(checks).includes('degraded');
    // Log only transitions, using fixed categories even for untrusted upstream errors.
    const summary = `database=${database} redis=${redis}`;
    if (this.previous !== summary) {
      if (degraded) this.logger.warn(`Health degraded ${summary}`);
      else if (this.previous) this.logger.log(`Health recovered ${summary}`);
      this.previous = summary;
    }
    return {
      status: degraded ? 'degraded' : 'ok',
      timestamp: new Date().toISOString(),
      checks,
    };
  }
}

// Leave room for process startup and HTTP overhead inside the five-second container probe.
async function probe(check: (signal: AbortSignal) => Promise<boolean>) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout');
      controller.abort();
    }, 3000);
  });
  try {
    return await Promise.race([
      deadline,
      check(controller.signal).then((ok) => (ok ? 'ok' : 'failed')),
    ]);
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}
