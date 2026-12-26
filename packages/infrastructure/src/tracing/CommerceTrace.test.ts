import { afterEach, expect, it, vi } from 'vitest';
import { traceCommerce, traceOperation } from './CommerceTrace';

afterEach(() => vi.restoreAllMocks());

it('only emits allowed fields, hashes by namespace and rejects free-form text', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const sensitive = 'fixture@example.test\nprivate';
  const links = {
    order: sensitive,
    intent: sensitive,
    emailJob: sensitive,
    reconciliationJob: sensitive,
    requestId: sensitive,
    payload: sensitive,
    stack: sensitive,
    status: Number.NaN,
    attemptNumber: -1,
  };
  traceCommerce('http', 'error', links);
  traceCommerce(sensitive as never, 'error', links);
  traceCommerce('http', sensitive as never, links);
  traceCommerce('http', 'error', {
    get order(): string {
      throw Error(sensitive);
    },
  });
  expect(log).toHaveBeenCalledOnce();
  const entry = JSON.parse(log.mock.calls[0]?.[0] as string);
  expect(Object.keys(entry).sort()).toEqual([
    'emailJob',
    'intent',
    'order',
    'outcome',
    'reconciliationJob',
    'stage',
    'time',
    'type',
  ]);
  expect(new Set([entry.order, entry.intent, entry.emailJob, entry.reconciliationJob]).size).toBe(
    4
  );
  expect(JSON.stringify(entry)).not.toContain('fixture');
});

it('preserves both business results and exceptions when logging or describing a result fails', async () => {
  const broken = () => {
    throw new Error('diagnostics offline');
  };
  vi.spyOn(console, 'log').mockImplementation(broken);
  const order = { clientSecret: 'private' };
  const run = vi.fn().mockResolvedValue(order);
  expect(await traceOperation('checkout.create', {}, run, broken)).toBe(order);
  expect(run).toHaveBeenCalledOnce();
  const original = new Error('private payment error');
  await expect(traceOperation('payment.read', {}, () => Promise.reject(original))).rejects.toBe(
    original
  );
});
