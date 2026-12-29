import { StoreForm } from '@/components/store-form';
import type { Store } from '@/lib/store-form';
import { updateStore } from './actions';
export function SettingsForm({ store }: { store: Store }) {
  return <StoreForm store={store} save={updateStore.bind(null, store)} />;
}
