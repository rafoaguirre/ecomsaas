import { VendorSignOut } from '@/components/vendor-sign-out';
import { StoreForm } from '@/components/store-form';
import { createStore } from './actions';
import { onboardingState } from '@/lib/auth';
export default async function OnboardingPage() {
  const state = await onboardingState();
  return (
    <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-8 sm:py-12">
      <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <div className="col-start-2 flex h-10 w-10 items-center justify-center rounded-full bg-brand-500 font-bold text-white">
          E
        </div>
        <div className="justify-self-end">
          <VendorSignOut />
        </div>
      </header>
      {state === 'missing-store' ? (
        <p role="alert">
          Your store setup is complete, but we couldn’t find your store. Contact support before
          continuing.
        </p>
      ) : (
        <>
          <h1 className="text-center font-display text-2xl font-bold text-foreground">
            Set up your store
          </h1>
          <StoreForm save={createStore} />
        </>
      )}
    </main>
  );
}
