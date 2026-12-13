import { Sidebar } from '@/components/sidebar';
import { DashHeader } from '@/components/dash-header';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh print:block print:h-auto bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col print:block">
        <DashHeader />
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-6 print:overflow-visible print:p-0">
          {children}
        </main>
      </div>
    </div>
  );
}
