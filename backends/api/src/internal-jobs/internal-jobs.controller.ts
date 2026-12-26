import { traceOperation, traceReconciliation } from '@ecomsaas/infrastructure/tracing';
import { requestId } from '../common/middleware/request-logger.middleware';
import { OrderEmailRelay } from '../email/order-email-relay';
import { Controller, Inject, Optional, Logger, Post, UseGuards } from '@nestjs/common';
import type { JobDispatcher } from '@ecomsaas/application/ports';
import { AUTOMATION_QUEUE } from '../redis/redis.module';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ProcessLowStockAlerts,
  ProcessPaymentReconciliation,
  ProcessStaleOrderCleanup,
} from '@ecomsaas/application/use-cases';
import { AutomationInvokerGuard } from './automation-invoker.guard';

import {
  WORKER_JOBS,
  DEFAULT_LOW_STOCK_THRESHOLD,
  DEFAULT_STALE_ORDER_MAX_AGE_HOURS,
} from '@ecomsaas/application/ports';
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
    @Optional()
    @Inject(AUTOMATION_QUEUE)
    private readonly automationQueue: JobDispatcher | null = null,
    @Optional() private readonly emailRelay?: OrderEmailRelay
  ) {}

  @Post('payment-reconciliation')
  async runPaymentReconciliation() {
    const triggeredAt = new Date().toISOString();
    const links = { requestId: requestId() };
    const dispatcher = this.automationQueue;
    const result = dispatcher
      ? {
          queued: true,
          ...(await traceOperation(
            'reconciliation.dispatch',
            links,
            () => dispatcher.dispatch(WORKER_JOBS.PAYMENT_RECONCILIATION, { triggeredAt }),
            (receipt) => ({ outcome: 'queued', reconciliationJob: receipt.jobId })
          )),
        }
      : await traceReconciliation(this.paymentReconciliation, triggeredAt, links);
    // Process receipts first, then relay any committed transitions.
    await this.emailRelay?.flush();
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
      ? {
          queued: true,
          ...(await this.automationQueue.dispatch(WORKER_JOBS.LOW_STOCK_ALERTS, input)),
        }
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
      ? {
          queued: true,
          ...(await this.automationQueue.dispatch(WORKER_JOBS.STALE_ORDER_CLEANUP, input)),
        }
      : await this.staleOrderCleanup.execute(input);

    return {
      job: 'stale-orders',
      triggeredAt,
      result,
    };
  }
}
