import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { PortfolioCatalog } from '@ecomsaas/contracts';
import type { RedisCache } from '@ecomsaas/infrastructure/cache';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../database';
import { REDIS_CACHE_INSTANCE } from '../redis';

function authorize(key?: string) {
  const secret = process.env.PORTFOLIO_INTERNAL_KEY;
  if (
    process.env.STOREFRONT_MODE !== 'portfolio' ||
    !secret ||
    !/^[a-f0-9]{64}$/.test(secret) ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key) ||
    !timingSafeEqual(Buffer.from(key), Buffer.from(secret))
  ) {
    throw new NotFoundException();
  }
  return secret;
}

function limit(name: string, fallback: number) {
  const raw = process.env['PORTFOLIO_' + name + '_LIMIT'] ?? String(fallback);
  if (!/^[1-9]\d{0,3}$/.test(raw)) throw new ServiceUnavailableException();
  return Number(raw);
}

// Only the storefront server calls these routes. Its shared Docker address is not a visitor identity.
@ApiExcludeController()
@SkipThrottle({ default: true, strict: true })
@Controller('internal/portfolio')
export class PortfolioController {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly db: SupabaseClient,
    @Inject(REDIS_CACHE_INSTANCE) private readonly redis: RedisCache | null
  ) {}

  @Post('limit')
  @HttpCode(204)
  async check(
    @Headers('x-portfolio-key') key: string,
    @Headers('x-portfolio-ip') ip: string,
    @Headers('x-portfolio-action') action: string
  ) {
    const secret = authorize(key);
    const redis = this.redis;
    if (!redis || !ip || !isIP(ip) || !['browse', 'search', 'checkout'].includes(action))
      throw new ServiceUnavailableException();
    const visitor = createHmac('sha256', secret).update(ip).digest('hex');
    const consume = async (bucket: string, fallback: number) => {
      const cap = limit(bucket.toUpperCase(), fallback);
      const count = await redis.countInWindow('portfolio:' + bucket + ':' + visitor, 60);
      if (count > cap) throw new HttpException('Please retry later', 429);
    };
    await consume('browse', 120);
    if (action === 'search') await consume('search', 30);
    if (action === 'checkout') await consume('checkout', 5);
  }

  @Get('catalog')
  async catalog(@Headers('x-portfolio-key') key: string): Promise<PortfolioCatalog> {
    authorize(key);
    const { data, error } = await this.db.rpc('portfolio_catalog_v1');
    if (error || !Array.isArray(data?.stores) || !Array.isArray(data?.products))
      throw new ServiceUnavailableException();
    return data;
  }
}
