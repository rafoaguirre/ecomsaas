import Link from 'next/link';
import {
  cn,
  ShadcnButton,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardDescription,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnInput,
} from '@ecomsaas/ui/shadcn';
import { daysBefore, formatRevenue, type revenueRange } from './revenue';

type RevenueRow = { currency: string; amount: string; previous_amount: string };

interface RevenueCardProps {
  today: string;
  range: ReturnType<typeof revenueRange>;
  totals: RevenueRow[] | null;
}

export function RevenueCard({ today, range, totals }: RevenueCardProps) {
  const presets = [
    { label: 'All time', from: null, to: null },
    { label: 'Last 7 days', from: daysBefore(today, 6), to: today },
    { label: 'Last 30 days', from: daysBefore(today, 29), to: today },
  ];

  return (
    <ShadcnCard>
      <ShadcnCardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ShadcnCardTitle>Paid revenue</ShadcnCardTitle>
          <nav aria-label="Revenue period" className="flex flex-wrap gap-2">
            {presets.map(({ label, from, to }) => {
              const active = !range.invalid && from === range.from && to === range.to;
              return (
                <Link
                  key={label}
                  href={from ? `/dashboard?from=${from}&to=${to}` : '/dashboard'}
                  prefetch={false}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'rounded-full px-3 py-1.5 text-xs font-medium',
                    active
                      ? 'bg-brand-600 text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  )}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
        </div>
        <ShadcnCardDescription>
          First verified payment per order (UTC). Cancelled and refunded orders, including partial
          refunds, are excluded.
        </ShadcnCardDescription>
      </ShadcnCardHeader>
      <ShadcnCardContent className="space-y-4">
        <form
          key={`${range.from}/${range.to}`}
          action="/dashboard"
          method="get"
          className="flex flex-wrap items-end gap-3"
        >
          <label className="min-w-0 space-y-1 text-sm font-medium">
            From
            <ShadcnInput
              type="date"
              name="from"
              required
              max={today}
              defaultValue={range.from ?? ''}
            />
          </label>
          <label className="min-w-0 space-y-1 text-sm font-medium">
            Through
            <ShadcnInput type="date" name="to" required max={today} defaultValue={range.to ?? ''} />
          </label>
          <ShadcnButton type="submit">Apply</ShadcnButton>
        </form>
        {range.invalid ? (
          <p role="alert">Choose valid dates in order, ending today or earlier.</p>
        ) : !totals ? (
          <p role="alert">Revenue is unavailable. Try again later.</p>
        ) : totals.length === 0 ? (
          <p className="text-sm text-muted">No verified payments for this period.</p>
        ) : (
          <div className="divide-y divide-border border-t border-border">
            {totals.map(({ currency, amount, previous_amount }) => {
              const current = BigInt(amount);
              const previous = BigInt(previous_amount);
              const change = current - previous;
              return (
                <div
                  key={currency}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-3 pb-2 tabular-nums"
                >
                  <p className="text-xl font-bold">
                    {currency} {formatRevenue(current)}
                  </p>
                  {range.from && (
                    <p className="text-sm">
                      <span
                        className={cn(
                          'font-semibold',
                          change > 0 && 'text-emerald-700',
                          change < 0 && 'text-red-700'
                        )}
                      >
                        {change === BigInt(0) ? 'No change' : formatRevenue(change, true)}
                      </span>
                      <span className="text-muted">
                        {' '}
                        vs. {currency} {formatRevenue(previous)} in the previous period
                      </span>
                    </p>
                  )}
                </div>
              );
            })}
            {range.from && (
              <p className="pt-3 text-xs text-muted">
                Comparing {range.from} through {range.to} with the preceding period of equal length.
                {range.to === today && ' Today is still in progress.'}
              </p>
            )}
          </div>
        )}
      </ShadcnCardContent>
    </ShadcnCard>
  );
}
