import { TIMELINE_STATUSES, ORDER_STATUS_CONFIG, formatDateTime } from '@/lib/order-utils';

interface OrderTimelineProps {
  currentStatus: string;
  createdAt: string;
  updatedAt: string;
}

export function OrderTimeline({ currentStatus, createdAt, updatedAt }: OrderTimelineProps) {
  // The order snapshot can't tell us how far a cancelled or refunded order progressed.
  const steps = TIMELINE_STATUSES.some((status) => status === currentStatus)
    ? TIMELINE_STATUSES
    : ['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(currentStatus)
      ? ['PLACED', currentStatus]
      : [currentStatus];
  const current = steps.findIndex((status) => status === currentStatus);

  return (
    <div className="space-y-4">
      <ol aria-label="Order progress" className="ml-1 border-l-2 border-neutral-200 pl-5">
        {steps.map((status, index) => {
          const active = index === current;
          return (
            <li
              key={status}
              aria-current={active ? 'step' : undefined}
              className="relative mb-4 last:mb-0"
            >
              <span
                aria-hidden="true"
                className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full ring-4 ring-white ${
                  active ? 'bg-brand-600' : index < current ? 'bg-green-600' : 'bg-neutral-300'
                }`}
              />
              <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
                <span className={index > current ? 'text-muted' : 'text-foreground'}>
                  {ORDER_STATUS_CONFIG[status]?.label ?? status}
                </span>
                {active && (
                  <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-brand-600">
                    Current
                  </span>
                )}
              </div>
              {status === 'PLACED' && (
                <time dateTime={createdAt} className="text-xs text-muted">
                  {formatDateTime(createdAt)}
                </time>
              )}
            </li>
          );
        })}
      </ol>
      {updatedAt !== createdAt && (
        <p className="text-xs text-muted">
          Last updated <time dateTime={updatedAt}>{formatDateTime(updatedAt)}</time>
        </p>
      )}
    </div>
  );
}
