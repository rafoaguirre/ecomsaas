import type { ReactNode } from 'react';
import { cn } from '@ecomsaas/ui/shadcn';

// Repeat the column label visually when dashboard table rows stack on phones.
export function ListCell({
  label,
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <td className={cn('min-w-0 [overflow-wrap:anywhere] sm:px-6 sm:py-4', className)}>
      {label && (
        <span
          aria-hidden="true"
          className="mr-2 inline-block min-w-20 text-xs text-gray-500 sm:hidden"
        >
          {label}
        </span>
      )}
      {children}
    </td>
  );
}
