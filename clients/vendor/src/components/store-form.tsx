'use client';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import {
  ShadcnButton,
  ShadcnCard,
  ShadcnInput,
  ShadcnSelect,
  ShadcnTextarea,
} from '@ecomsaas/ui/shadcn';
import {
  addressFields,
  addressNotice,
  detailFields,
  fieldOrder,
  fieldFailure,
  readStoreForm,
  slugify,
  storeFailure,
  type Field,
  type StoreResult,
} from '@/lib/store-form';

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
const labels: Record<Field, string> = {
  name: 'Store name',
  slug: 'Store URL slug',
  description: 'Description (optional)',
  storeType: 'Store type',
  email: 'Store email (optional)',
  phone: 'Phone number (optional)',
  street: 'Street address',
  city: 'City',
  province: 'State / Province',
  postalCode: 'Postal code',
  country: 'Country',
};
const types = {
  GENERAL: 'General Store',
  RESTAURANT: 'Restaurant',
  SCHOOL: 'School Store',
  CAFETERIA: 'Cafeteria',
  EVENTS: 'Events',
  MARKETPLACE: 'Marketplace',
};
export function StoreForm({
  store,
  save,
}: {
  store?: Store;
  save: (data: FormData) => Promise<StoreResult>;
}) {
  const [step, setStep] = useState(1);
  const [slug, setSlug] = useState(store?.slug ?? '');
  const [addressVisibility, setAddressVisibility] = useState<boolean>();
  const focusError = useRef(false);
  const manual = useRef(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<StoreResult>({});
  const form = useRef<HTMLFormElement>(null);
  const detailsOnly = !store && step === 1;
  const initial: Partial<Record<Field, string>> = {
    name: store?.name,
    description: store?.description ?? '',
    email: store?.email ?? '',
    phone: store?.phone_number ?? '',
    ...store?.address,
  };
  useEffect(() => {
    if (!focusError.current || !result.error || pending) return;
    focusError.current = false;
    const first = fieldOrder.find((k) => result.fields?.[k]);
    const target = first ? form.current?.querySelector<HTMLElement>('#' + first) : null;
    (target ?? form.current?.querySelector<HTMLElement>('[role="alert"]'))?.focus();
  }, [result, pending]);
  function report(next: StoreResult) {
    focusError.current = !!next.error;
    if (!store && next.fields) setStep(detailFields.some((k) => next.fields?.[k]) ? 1 : 2);
    setResult(next);
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const el = e.currentTarget;
    const data = new FormData(el);
    // An unrelated save from an older tab must never republish the address.
    if (store && addressVisibility !== undefined)
      data.set('showFullAddress', String(addressVisibility));
    const unchanged =
      store && addressFields.every((k) => data.get(k) === (store.address?.[k] ?? ''));
    if (unchanged) for (const k of addressFields) data.delete(k);
    const { fields } = readStoreForm(data, store ? 'settings' : detailsOnly ? 'details' : 'create');
    if (!el.checkValidity()) {
      for (const k of fieldOrder) {
        const input = el.elements.namedItem(k);
        if (
          input instanceof HTMLInputElement &&
          !input.validity.valid &&
          !(unchanged && addressFields.some((a) => a === k))
        )
          fields[k] ??= input.validationMessage;
      }
    }
    if (Object.keys(fields).length) {
      report(fieldFailure(fields));
      return;
    }
    setResult({});
    if (detailsOnly) {
      setStep(2);
      requestAnimationFrame(() => document.getElementById('email')?.focus());
      return;
    }
    start(async () => {
      try {
        const next = await save(data);
        if (next.success) setAddressVisibility(undefined);
        report(next);
      } catch (error) {
        // Preserve Next navigation. A dropped action response may follow a successful write.
        unstable_rethrow(error);
        report(storeFailure(error));
      }
    });
  }
  function field(k: Field) {
    const error = result.fields?.[k];
    const attrs = {
      id: k,
      name: k,
      'aria-invalid': !!error,
      'aria-describedby': error ? k + '-error' : undefined,
    };
    const address = addressFields.some((a) => a === k);
    return (
      <div key={k} className={'min-w-0 space-y-1.5 ' + (k === 'street' ? 'sm:col-span-2' : '')}>
        <label htmlFor={k} className="block text-sm font-medium">
          {labels[k]}
          {address ? ' (required)' : ''}
        </label>
        {k === 'storeType' ? (
          <ShadcnSelect {...attrs} defaultValue={store?.store_type ?? 'GENERAL'}>
            {Object.entries(types).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </ShadcnSelect>
        ) : k === 'description' ? (
          <ShadcnTextarea {...attrs} rows={3} defaultValue={initial[k]} />
        ) : k === 'slug' ? (
          <ShadcnInput
            {...attrs}
            required
            minLength={3}
            maxLength={50}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            value={slug}
            onChange={(e) => {
              manual.current = true;
              setSlug(e.target.value);
            }}
          />
        ) : (
          <ShadcnInput
            {...attrs}
            defaultValue={initial[k]}
            type={k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text'}
            required={address || k === 'name'}
            minLength={k === 'phone' ? 5 : undefined}
            maxLength={k === 'phone' ? 30 : undefined}
            onChange={(e) => {
              if (k === 'name' && !store && !manual.current) setSlug(slugify(e.target.value));
            }}
          />
        )}
        {error && (
          <p className="text-sm text-red-700" id={k + '-error'}>
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <form
      noValidate
      ref={form}
      onSubmit={submit}
      className="space-y-5"
      aria-busy={pending}
      onInput={(e) => {
        const key = (e.target as HTMLInputElement).name as Field;
        if (result.success) setResult({});
        else if (result.fields?.[key]) {
          const fields = { ...result.fields };
          delete fields[key];
          setResult(Object.keys(fields).length ? fieldFailure(fields) : {});
        }
      }}
    >
      {!store && (
        <div className="space-y-2">
          <p className="text-center text-sm text-muted">
            Step {step} of 2 · {detailsOnly ? 'Store details' : 'Address & contact'}
          </p>
          <div className="mx-auto flex max-w-xs gap-2">
            <div className="h-1.5 flex-1 rounded-full bg-brand-500" />
            <div
              className={
                'h-1.5 flex-1 rounded-full ' + (detailsOnly ? 'bg-border' : 'bg-brand-500')
              }
            />
          </div>
        </div>
      )}
      {result.error && (
        <div role="alert" tabIndex={-1} className="rounded-lg bg-red-50 p-4 text-sm text-red-800">
          {result.error}{' '}
          {result.signIn && (
            <Link className="underline" href="/login">
              Sign in
            </Link>
          )}
        </div>
      )}
      {result.success && (
        <p role="status" className="rounded-lg bg-green-50 p-4 text-sm text-green-800">
          {result.success}
        </p>
      )}
      <fieldset className="min-w-0 space-y-5" disabled={pending}>
        <div hidden={!store && step === 2}>
          <ShadcnCard className="space-y-5 p-4 sm:p-6">
            <h2 className="font-display text-lg font-semibold">Store details</h2>
            {field('name')}
            {!store && field('slug')}
            <div className="rounded-lg bg-neutral-50 p-3 text-sm">
              <span className="font-medium">Storefront path</span>
              <p className="mt-1 break-all text-muted">/stores/{slug.trim() || 'your-store'}</p>
            </div>
            {field('storeType')}
            {field('description')}
            {store && (
              <>
                <input type="hidden" name="storeId" value={store.id} />
                <div className="space-y-2">
                  <label className="flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      name="isActive"
                      defaultChecked={store.is_active}
                      className="h-4 w-4"
                    />
                    Store is active
                  </label>
                  <p className="text-sm text-muted">
                    Listings can take a short time to refresh after activation.
                  </p>
                </div>
              </>
            )}
          </ShadcnCard>
        </div>
        <fieldset hidden={detailsOnly} disabled={detailsOnly} className="min-w-0">
          <ShadcnCard className="space-y-5 p-4 sm:p-6">
            <h2 className="font-display text-lg font-semibold">Address &amp; contact</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {field('email')}
              {field('phone')}
            </div>
            {store && (
              <p className="text-sm text-muted">
                Leaving a contact field blank keeps the saved value.
              </p>
            )}
            <div className="space-y-2">
              {store && (
                <label className="flex items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={addressVisibility ?? store.showFullAddress}
                    onChange={(event) => setAddressVisibility(event.currentTarget.checked)}
                    aria-describedby="address-notice"
                    className="h-4 w-4 shrink-0"
                  />
                  Show my full business address publicly
                </label>
              )}
              <p id="address-notice" className="text-sm text-muted">
                {addressNotice}
                {!store && ' You can publish your full address in Store Settings.'}
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">{addressFields.map(field)}</div>
          </ShadcnCard>
        </fieldset>
        <div className="flex flex-wrap justify-end gap-3">
          {!store && step === 2 && (
            <ShadcnButton
              type="button"
              variant="ghost"
              onClick={() => {
                setStep(1);
                setResult({});
              }}
            >
              Back
            </ShadcnButton>
          )}
          <ShadcnButton type="submit" variant="primary" disabled={pending}>
            {pending
              ? 'Saving…'
              : store
                ? 'Save changes'
                : detailsOnly
                  ? 'Continue'
                  : 'Create store'}
          </ShadcnButton>
        </div>
      </fieldset>
    </form>
  );
}
