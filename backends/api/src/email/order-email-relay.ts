import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { EMAIL_JOBS, type OrderStatusUpdateJobData } from '@ecomsaas/infrastructure/email';
import type { JobDispatcher } from '@ecomsaas/application/ports';
import { SUPABASE_CLIENT } from '../database';
import { JOB_QUEUE } from '../redis';

@Injectable()
export class OrderEmailRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OrderEmailRelay.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly db: SupabaseClient,
    @Inject(JOB_QUEUE) private readonly jobs: JobDispatcher
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.flush(), 30000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async flush() {
    if (this.running) return;
    this.running = true;
    try {
      const { data, error } = await this.db
        .rpc('claim_order_emails', {})
        .abortSignal(AbortSignal.timeout(10000));
      if (error || !Array.isArray(data)) throw new Error('Cannot claim order emails');
      for (const event of data as OrderStatusUpdateJobData[]) {
        try {
          await this.jobs.dispatch(EMAIL_JOBS.ORDER_STATUS_UPDATE, event);
        } catch {
          this.logger.error('Order email dispatch failed. The outbox will retry.');
        }
      }
    } catch {
      this.logger.error(
        'Order email relay unavailable. Check database migration and connectivity.'
      );
    } finally {
      this.running = false;
    }
  }
}
