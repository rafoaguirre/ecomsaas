import { EMAIL_FAILURE_RETENTION } from '@ecomsaas/infrastructure/queue';

// The database and queue adapters are untrusted inputs. Project only the fixed
// metric names and integer counts. Never forward an error object or source body.
const databaseFields = [
  'setup_unresolved',
  'payment_review',
  'payment_failed',
  'payment_stale',
  'cancellation_claims',
  'paid_without_receipt',
  'delivery_active',
  'delivery_expired',
  'delivery_failed',
  'delivery_suspended',
  'delivery_exhausted',
  'outbox_pending',
  'outbox_parked',
  'outbox_sequenced',
  'dispatch_exhausted',
  'dispatch_overdue',
] as const;
const queueFields = [
  'waiting',
  'active',
  'delayed',
  'paused',
  'retries',
  'overdue',
  'failed_retained',
  'failed_hour',
  'reconciliation_failed_hour',
  'truncated',
] as const;

const sources = { database: databaseFields, email: queueFields, automation: queueFields };
type Source = keyof typeof sources;
type Readers = Record<Source, () => Promise<unknown>>;

async function collect<K extends string>(fields: readonly K[], read: Readers[Source]) {
  try {
    const raw = await read();
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      Object.keys(raw).length !== fields.length
    )
      return null;
    const counts = {} as Record<K, number>;
    for (const field of fields) {
      const value = Object.getOwnPropertyDescriptor(raw, field)?.value;
      if (!Number.isSafeInteger(value) || value < 0) return null;
      counts[field] = value;
    }
    return counts;
  } catch {
    return null;
  }
}

export async function report(read: Readers) {
  const [database, email, automation] = await Promise.all([
    collect(sources.database, read.database),
    collect(sources.email, read.email),
    collect(sources.automation, read.automation),
  ]);
  const counts = { database, email, automation };
  const problems: string[] = [];
  if (database) {
    for (const key of databaseFields) {
      if (['delivery_active', 'outbox_pending', 'outbox_parked', 'outbox_sequenced'].includes(key))
        continue;
      if (database[key]) problems.push('database.' + key);
    }
  }
  for (const source of ['email', 'automation'] as const) {
    const queue = counts[source];
    if (!queue) continue;
    for (const key of [
      'paused',
      'overdue',
      'failed_hour',
      'reconciliation_failed_hour',
      'truncated',
    ] as const) {
      if (queue[key]) problems.push(source + '.' + key);
    }
  }
  if (email && email.failed_retained >= EMAIL_FAILURE_RETENTION)
    problems.push('email.retention_limit');
  const missing = (Object.keys(sources) as Source[]).filter((key) => !counts[key]);
  const status = missing.length ? 'unknown' : problems.length ? 'attention' : 'ok';
  return {
    type: 'operations.v1',
    time: new Date().toISOString(),
    status,
    missing,
    problems,
    counts,
  };
}

export type Report = Awaited<ReturnType<typeof report>>;

// A single private textfile sample for a collector. The timestamp lets readers
// distinguish a stopped schedule from a current healthy sample.
export function prometheus(result: Report) {
  const lines = [
    'ecomsaas_operations_timestamp_seconds ' + Math.floor(Date.parse(result.time) / 1000),
    'ecomsaas_operations_attention ' + Number(result.problems.length > 0),
  ];
  for (const [source, counts] of Object.entries(result.counts)) {
    const label = '{source="' + source + '"} ';
    lines.push('ecomsaas_operations_available' + label + Number(counts !== null));
    for (const [key, value] of Object.entries(counts ?? {})) {
      lines.push('ecomsaas_operations_' + key + label + value);
    }
  }
  return lines.sort().join('\n');
}
