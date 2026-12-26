import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { EMAIL_JOBS, type OrderStatusUpdateJobData } from '@ecomsaas/infrastructure/email';
import type { JobDispatcher } from '@ecomsaas/application/ports';
import { SUPABASE_CLIENT } from '../database';
import { JOB_QUEUE } from '../redis';
import { traceCommerce, traceOperation } from '@ecomsaas/infrastructure/tracing';
import { requestId } from '../common/middleware/request-logger.middleware';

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
  // The public order reference is unique only inside a store. Resolve the
  // committed event IDs in one read per batch, independently of delivery.
  private async linkOrders(events: OrderStatusUpdateJobData[]) {
    try {
      const ids = events
        .map((event) => /^order-event-([1-9][0-9]{0,18})$/.exec(event.idempotencyKey)?.[1])
        .filter((id): id is string => id !== undefined);
      if (!ids.length) return;
      const { data, error } = await this.db
        .from('order_email_outbox')
        .select('event_id,order_id')
        .in('event_id', ids)
        .abortSignal(AbortSignal.timeout(1000));
      if (error || !Array.isArray(data)) throw new Error();
      const orders = new Map<string, string>();
      for (const row of data) {
        // PostgREST can return bigint as an unsafe JSON number. Never guess.
        if (typeof row.event_id === 'number' && !Number.isSafeInteger(row.event_id)) continue;
        if (typeof row.order_id === 'string') orders.set(String(row.event_id), row.order_id);
      }
      for (const id of ids) {
        const order = orders.get(id);
        traceCommerce('notification.link', order ? 'linked' : 'unavailable', {
          order,
          notification: 'order-event-' + id,
        });
      }
    } catch {
      traceCommerce('notification.link', 'unavailable');
    }
  }

  async flush() {
    if (this.running) return;
    this.running = true;
    try {
      const { data, error } = await this.db
        .rpc('claim_order_emails', {})
        .abortSignal(AbortSignal.timeout(10000));
      if (error || !Array.isArray(data)) throw new Error('Cannot claim order emails');
      const events = data as OrderStatusUpdateJobData[];
      if (events.length) void this.linkOrders(events);
      for (const event of events) {
        try {
          await traceOperation(
            'notification.dispatch',
            { requestId: requestId(), notification: event.idempotencyKey },
            () => this.jobs.dispatch(EMAIL_JOBS.ORDER_STATUS_UPDATE, event),
            (receipt) => ({ outcome: 'queued', emailJob: receipt.jobId })
          );
        } catch {
          this.logger.error('Order email dispatch failed. The outbox will retry.');
        }
      }
    } catch {
      traceCommerce('notification.dispatch', 'unavailable', { requestId: requestId() });
      this.logger.error(
        'Order email relay unavailable. Check database migration and connectivity.'
      );
    } finally {
      this.running = false;
    }
  }
}
