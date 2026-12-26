import type { ProcessPaymentReconciliation } from '@ecomsaas/application/use-cases';
import { createHash } from 'node:crypto';

// Keep this sink separate from ConsoleTracer, which accepts free text and raw errors.
// One JSON record per decision. No request, exception, headers or payload serialization.
const stages = [
  'http',
  'checkout.create',
  'checkout.resume',
  'checkout.lookup',
  'checkout.recover',
  'checkout.cancel',
  'payment.create',
  'payment.read',
  'payment.webhook',
  'reconciliation.dispatch',
  'reconciliation.run',
  'reconciliation.order',
  'notification.link',
  'notification.dispatch',
  'notification.delivery',
] as const;
const outcomes = [
  'started',
  'ok',
  'error',
  'aborted',
  'rejected',
  'ready',
  'paid',
  'found',
  'conflict',
  'approved',
  'updated',
  'verify',
  'expired',
  'review',
  'busy',
  'cancelled',
  'duplicate',
  'confirmed',
  'failed',
  'pending',
  'ignored',
  'skipped',
  'flagged',
  'linked',
  'unavailable',
  'queued',
  'sent',
  'held',
  'hold_failed',
  'deferred',
] as const;

type Stage = (typeof stages)[number];
type Outcome = (typeof outcomes)[number];
const identifiers = [
  'attempt',
  'order',
  'intent',
  'webhook',
  'notification',
  'emailJob',
  'reconciliationJob',
] as const;
const counters = [
  'ordersEvaluated',
  'ordersConfirmed',
  'ordersFlagged',
  'paymentStatusesUpdated',
  'ordersSkipped',
] as const;
const numbers = ['attemptNumber', 'durationMs', 'status', ...counters] as const;
export type TraceLinks = { requestId?: string } & Partial<
  Record<(typeof identifiers)[number], string>
> &
  Partial<Record<(typeof numbers)[number], number>>;

const requestPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function traceCommerce(stage: Stage, outcome: Outcome, links: TraceLinks = {}): void {
  try {
    if (!stages.includes(stage) || !outcomes.includes(outcome)) return;
    const fields: Record<string, string | number> = {};
    if (typeof links.requestId === 'string' && requestPattern.test(links.requestId))
      fields.requestId = links.requestId;
    for (const key of identifiers) {
      const value = links[key];
      if (typeof value === 'string' && value.length && value.length <= 256) {
        fields[key] = createHash('sha256')
          .update(key + ':' + value)
          .digest('hex')
          .slice(0, 32);
      }
    }
    for (const key of numbers) {
      const n = links[key];
      if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) fields[key] = n;
    }
    console.log(
      JSON.stringify({
        type: 'commerce.v1',
        time: new Date().toISOString(),
        stage,
        outcome,
        ...fields,
      })
    );
  } catch {
    // Losing diagnostics must never cause a retry or replace a payment result.
  }
}

export async function traceOperation<T>(
  stage: Stage,
  links: TraceLinks,
  run: () => Promise<T>,
  describe: (result: T) => TraceLinks & { outcome: Outcome } = () => ({ outcome: 'ok' })
): Promise<T> {
  const start = Date.now();
  traceCommerce(stage, 'started', links);
  let result: T;
  try {
    result = await run();
  } catch (error) {
    traceCommerce(stage, 'error', { ...links, durationMs: Date.now() - start });
    throw error;
  }
  try {
    const detail = describe(result);
    traceCommerce(stage, detail.outcome, { ...links, ...detail, durationMs: Date.now() - start });
  } catch {
    // Even malformed optional result metadata cannot invalidate completed work.
  }
  return result;
}

// Both inline and scheduled executions report the same per-order decisions.
export function traceReconciliation(
  runner: Pick<ProcessPaymentReconciliation, 'execute'>,
  triggeredAt: string,
  links: TraceLinks
) {
  return traceOperation(
    'reconciliation.run',
    links,
    () =>
      runner.execute({ triggeredAt }, (order, outcome) => {
        traceCommerce('reconciliation.order', outcome, { ...links, order });
      }),
    ({
      ordersEvaluated,
      ordersConfirmed,
      ordersFlagged,
      paymentStatusesUpdated,
      ordersSkipped,
    }) => ({
      outcome: 'ok',
      ordersEvaluated,
      ordersConfirmed,
      ordersFlagged,
      paymentStatusesUpdated,
      ordersSkipped,
    })
  );
}
