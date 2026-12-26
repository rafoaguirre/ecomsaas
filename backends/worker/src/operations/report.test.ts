import { describe, expect, it } from 'vitest';
import { prometheus, report } from './report.js';

const database = {
  setup_unresolved: 0,
  payment_review: 0,
  payment_failed: 0,
  payment_stale: 0,
  cancellation_claims: 0,
  paid_without_receipt: 0,
  delivery_active: 1,
  delivery_expired: 0,
  delivery_failed: 0,
  delivery_suspended: 0,
  delivery_exhausted: 0,
  outbox_pending: 2,
  outbox_parked: 1,
  outbox_sequenced: 1,
  dispatch_exhausted: 0,
  dispatch_overdue: 0,
};
const queue = {
  waiting: 1,
  active: 1,
  paused: 0,
  delayed: 1,
  retries: 1,
  overdue: 0,
  failed_retained: 499,
  failed_hour: 0,
  reconciliation_failed_hour: 0,
  truncated: 0,
};
const readers = {
  database: async () => database,
  automation: async () => queue,
  email: async () => queue,
};

describe('private operator report', () => {
  it('keeps parked events, live leases, old failures and ordinary activity visible without alarming', async () => {
    const sample = await report(readers);
    expect(sample).toMatchObject({
      type: 'operations.v1',
      status: 'ok',
      missing: [],
      problems: [],
      counts: { database, email: queue, automation: queue },
    });
    expect(prometheus(sample)).toContain('ecomsaas_operations_failed_retained{source="email"} 499');
  });

  it('flags retention pressure before the next failed email can remove evidence', async () => {
    const sample = await report({
      ...readers,
      automation: async () => ({ ...queue, failed_retained: 500 }),
      email: async () => ({ ...queue, failed_retained: 500 }),
    });
    expect(sample).toMatchObject({ status: 'attention', problems: ['email.retention_limit'] });
  });

  it.each(
    Object.entries(database)
      .filter(([, value]) => value === 0)
      .map(([field]) => field)
  )('surfaces %s independently', async (field) => {
    expect(
      await report({ ...readers, database: async () => ({ ...database, [field]: 1 }) })
    ).toMatchObject({ status: 'attention', problems: ['database.' + field] });
  });

  it.each(['paused', 'overdue', 'failed_hour', 'reconciliation_failed_hour', 'truncated'])(
    'surfaces %s in the correct queue',
    async (field) => {
      expect(
        await report({ ...readers, automation: async () => ({ ...queue, [field]: 1 }) })
      ).toMatchObject({ status: 'attention', problems: ['automation.' + field] });
    }
  );

  it('retains actionable findings on partial failure and hides untrusted input in both formats', async () => {
    const result = await report({
      database: async () => ({ ...database, delivery_suspended: 1 }),
      email: async () => {
        throw new Error('sensitive details');
      },
      automation: async () => ({ ...queue, private: 'sensitive details' }),
    });
    expect(result).toMatchObject({
      status: 'unknown',
      missing: ['email', 'automation'],
      problems: ['database.delivery_suspended'],
      counts: { email: null, automation: null },
    });
    const metrics = prometheus(result);
    expect(metrics).toContain('ecomsaas_operations_available{source="email"} 0');
    expect(metrics).toContain('ecomsaas_operations_attention 1');
    expect(metrics).not.toContain('operations_waiting');
    expect(metrics + JSON.stringify(result)).not.toContain('sensitive');
  });

  it('rejects absent, negative, nonnumeric and unsafe counts without reporting a healthy zero', async () => {
    for (const raw of [
      null,
      {},
      [],
      ...[-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '0', false].map((payment_review) => ({
        ...database,
        payment_review,
      })),
    ]) {
      const result = await report({ ...readers, database: async () => raw });
      expect(result).toMatchObject({
        status: 'unknown',
        missing: ['database'],
        counts: { database: null },
      });
    }
  });
});
