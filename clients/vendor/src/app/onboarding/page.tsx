import { StoreForm } from '@/components/store-form';
import { createStore } from './actions';
import { getAuthUser } from '@/lib/auth';
export default async function OnboardingPage() {
  await getAuthUser();
  return (
    <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-8 sm:py-12">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-brand-500 font-bold text-white">
        E
      </div>
      <h1 className="text-center font-display text-2xl font-bold text-foreground">
        Set up your store
      </h1>
      <StoreForm save={createStore} />
    </main>
  );
}
