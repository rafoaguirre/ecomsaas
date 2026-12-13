import { StoreForm, type Store } from '@/components/store-form';
import { updateStore } from './actions';
export function SettingsForm({ store }: { store: Store }) {
  return <StoreForm store={store} save={updateStore} />;
}
