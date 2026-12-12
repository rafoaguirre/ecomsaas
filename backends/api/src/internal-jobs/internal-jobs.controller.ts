import { Controller, Inject, Optional, Logger, Post, UseGuards } from '@nestjs/common';
import type { Queue } from '@ecomsaas/infrastructure/queue';
import { AUTOMATION_QUEUE } from '../redis/redis.module';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ProcessLowStockAlerts,
  ProcessPaymentReconciliation,
  ProcessStaleOrderCleanup,
} from '@ecomsaas/application/use-cases';
import { AutomationInvokerGuard } from './automation-invoker.guard';

const DEFAULT_LOW_STOCK_THRESHOLD = 10;
const DEFAULT_STALE_ORDER_MAX_AGE_HOURS = 72;

@ApiExcludeController()
@SkipThrottle()
@UseGuards(AutomationInvokerGuard)
@Controller('internal/jobs')
export class InternalJobsController {
  private readonly logger = new Logger(InternalJobsController.name);

  constructor(
    private readonly paymentReconciliation: ProcessPaymentReconciliation,
    private readonly lowStockAlerts: ProcessLowStockAlerts,
    private readonly staleOrderCleanup: ProcessStaleOrderCleanup,
    @Optional() @Inject(AUTOMATION_QUEUE) private readonly automationQueue: Queue | null = null
  ) {}

  @Post('payment-reconciliation')
  async runPaymentReconciliation() {
    const triggeredAt = new Date().toISOString();
    this.logger.log(`Internal job triggered: payment-reconciliation at ${triggeredAt}`);

    const result = this.automationQueue
      ? {
          queued: true,
          jobId: await this.automationQueue.add('cron.payment-reconciliation', { triggeredAt }),
        }
      : await this.paymentReconciliation.execute({ triggeredAt });
    return {
      job: 'payment-reconciliation',
      triggeredAt,
      result,
    };
  }

  @Post('low-stock')
  async runLowStockAlerts() {
    const triggeredAt = new Date().toISOString();
    this.logger.log(`Internal job triggered: low-stock at ${triggeredAt}`);

    const input = {
      triggeredAt,
      threshold: DEFAULT_LOW_STOCK_THRESHOLD,
    };
    const result = this.automationQueue
      ? { queued: true, jobId: await this.automationQueue.add('cron.low-stock-alerts', input) }
      : await this.lowStockAlerts.execute(input);

    return {
      job: 'low-stock',
      triggeredAt,
      result,
    };
  }

  @Post('stale-orders')
  async runStaleOrderCleanup() {
    const triggeredAt = new Date().toISOString();
    this.logger.log(`Internal job triggered: stale-orders at ${triggeredAt}`);

    const input = {
      triggeredAt,
      maxAgeHours: DEFAULT_STALE_ORDER_MAX_AGE_HOURS,
    };
    const result = this.automationQueue
      ? { queued: true, jobId: await this.automationQueue.add('cron.stale-order-cleanup', input) }
      : await this.staleOrderCleanup.execute(input);

    return {
      job: 'stale-orders',
      triggeredAt,
      result,
    };
  }
}
