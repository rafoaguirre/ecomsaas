import { ApiError } from '@ecomsaas/api-client';

export const addressFields = ['street', 'city', 'province', 'postalCode', 'country'] as const;
export const detailFields = ['name', 'slug', 'storeType', 'description'] as const;
export const fieldOrder = [...detailFields, 'email', 'phone', ...addressFields] as const;
export type Field = (typeof fieldOrder)[number];
export type FieldErrors = Partial<Record<Field, string>>;
export type StoreResult = {
  error?: string;
  fields?: FieldErrors;
  signIn?: boolean;
  success?: string;
};
export interface Store {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  email: string | null;
  phone_number: string | null;
  store_type: string;
  is_active: boolean;
  showFullAddress: boolean;
  address: Partial<Record<(typeof addressFields)[number], string>> | null;
}
export const addressNotice =
  'By default, only your city, province and country are public. Buyer invoices always include your full business address.';
export function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 50)
    .replace(/-$/, '');
}
export function readStoreForm(data: FormData, mode: 'details' | 'create' | 'settings') {
  const text = (name: Field) => String(data.get(name) ?? '').trim();
  const fields: FieldErrors = {};
  const name = text('name'),
    slug = text('slug'),
    email = text('email'),
    phone = text('phone');
  if (!name) fields.name = 'Enter a store name.';
  if (
    mode !== 'settings' &&
    (slug.length < 3 || slug.length > 50 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
  )
    fields.slug = 'Use 3–50 lowercase letters or numbers with single hyphens between words.';
  const address = Object.fromEntries(addressFields.map((k) => [k, text(k)]));
  const includeAddress =
    mode === 'create' || (mode === 'settings' && addressFields.some((k) => data.has(k)));
  if (includeAddress)
    for (const key of addressFields)
      if (!address[key]) fields[key] = 'Complete this required field.';
  if (mode !== 'details') {
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      fields.email = 'Enter a valid email address.';
    if (phone && (phone.length < 5 || phone.length > 30))
      fields.phone = 'Enter a phone number with 5–30 characters.';
  }
  const storeType = text('storeType');
  const showFullAddress = data.get('showFullAddress');
  const payload = {
    name,
    description: text('description') || undefined,
    email: email || undefined,
    phoneNumber: phone || undefined,
    ...(includeAddress ? { address } : {}),
    ...(mode === 'settings' && (showFullAddress === 'true' || showFullAddress === 'false')
      ? { metadata: { showFullAddress: showFullAddress === 'true' } }
      : {}),
    ...(mode === 'settings'
      ? { isActive: data.get('isActive') === 'on', storeType: storeType || undefined }
      : { slug, storeType: storeType || 'GENERAL' }),
  };
  return { payload, fields };
}
// Compare against what this tab rendered, retaining the raw originals for the
// database check. Empty optional inputs have always meant "keep the saved value".
export function storePatch(store: Store, payload: ReturnType<typeof readStoreForm>['payload']) {
  const original = {
    name: store.name,
    description: store.description,
    email: store.email,
    phoneNumber: store.phone_number,
    storeType: store.store_type,
    isActive: store.is_active,
  };
  const submitted: Partial<typeof original> = payload;
  const changes: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  for (const key of Object.keys(original) as (keyof typeof original)[]) {
    const value = submitted[key];
    const saved = original[key];
    if (value !== undefined && value !== (typeof saved === 'string' ? saved.trim() : saved)) {
      changes[key] = value;
      expected[key] = saved;
    }
  }
  const address = payload.address;
  if (address && addressFields.some((key) => address[key] !== store.address?.[key]?.trim())) {
    changes.address = { ...store.address, ...address };
    expected.address = store.address ?? {};
  }
  if (payload.metadata && payload.metadata.showFullAddress !== store.showFullAddress) {
    changes.metadata = payload.metadata;
    expected.showFullAddress = store.showFullAddress;
  }
  return { ...changes, expected };
}
export function fieldFailure(fields: FieldErrors): StoreResult {
  return { error: 'Check the highlighted fields and try again.', fields };
}
export function storeFailure(error: unknown): StoreResult {
  if (error instanceof ApiError) {
    if (error.status === 401) return { error: 'Your session has expired.', signIn: true };
    if (error.status === 400 || error.status === 409) {
      const fields: FieldErrors = {};
      const messages = { ...error.fieldErrors };
      if (error.field) messages[error.field] = error.message;
      for (const [path, message] of Object.entries(messages)) {
        const key =
          path === 'phoneNumber'
            ? 'phone'
            : path === 'address'
              ? 'street'
              : path.replace(/^address\./, '');
        const field = fieldOrder.find((f) => f === key);
        if (field) fields[field] = message;
      }
      if (
        (error.field === 'slug' && /already|taken|in use/i.test(error.message)) ||
        (error.status === 409 && /\bslug\b/i.test(error.message))
      )
        fields.slug = 'This store URL is already taken. Choose another.';
      if (Object.keys(fields).length) return fieldFailure(fields);
      return {
        error:
          error.status === 409
            ? 'Store details changed. Reload and review your changes.'
            : 'Check your store details and try again.',
      };
    }
    if (error.status === 403) return { error: 'You do not have permission to change this store.' };
  }
  return { error: 'We couldn’t confirm the save. Your entries are still here. Try again.' };
}
