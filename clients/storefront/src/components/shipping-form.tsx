'use client';
import { useState } from 'react';
import { ShadcnButton, ShadcnInput } from '@ecomsaas/ui/shadcn';

export const emptyShipping = {
  fullName: '',
  street: '',
  city: '',
  state: '',
  postalCode: '',
  country: 'CA',
};
export type ShippingInfo = typeof emptyShipping;
const fields = [
  ['fullName', 'Full Name', 'name'],
  ['street', 'Street Address', 'street-address'],
  ['city', 'City', 'address-level2'],
  ['state', 'Province / State', 'address-level1'],
  ['postalCode', 'Postal / Zip Code', 'postal-code'],
  ['country', 'Country', 'country-name'],
] as const;
interface ShippingFormProps {
  value: ShippingInfo;
  onChange: (value: ShippingInfo) => void;
  onSubmit: () => void;
  isLoading: boolean;
}
export function ShippingAddress({ value }: { value: ShippingInfo }) {
  const { fullName, street, city, state, postalCode, country } = value;
  return (
    <address className="break-words not-italic">
      {fullName}
      <br />
      {street}
      <br />
      {city}, {state} {postalCode}
      <br />
      {country}
    </address>
  );
}

export function ShippingForm({ value, onChange, onSubmit, isLoading }: ShippingFormProps) {
  const [checked, setChecked] = useState(false);
  function validate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setChecked(true);
    const missing = fields.find(([id]) => !value[id].trim() || value[id].trim().length > 160);
    if (missing) {
      document.getElementById(missing[0])?.focus();
      return;
    }
    onSubmit();
  }
  return (
    <form noValidate onSubmit={validate} className="grid grid-cols-2 gap-4">
      <h2 className="col-span-2 font-display text-lg font-semibold text-foreground">
        Shipping Address
      </h2>
      {fields.map(([id, label, autocomplete], index) => {
        const invalid = checked && (!value[id].trim() || value[id].trim().length > 160);
        return (
          <div className={index < 2 ? 'col-span-2' : ''} key={id}>
            <label htmlFor={id} className="mb-1 block text-sm font-medium text-foreground">
              {label}
            </label>
            <ShadcnInput
              id={id}
              maxLength={160}
              required
              disabled={isLoading}
              value={value[id]}
              autoComplete={'shipping ' + autocomplete}
              aria-invalid={invalid}
              aria-describedby={invalid ? id + '-error' : undefined}
              onChange={(e) => onChange({ ...value, [id]: e.target.value })}
            />
            {invalid && (
              <p id={id + '-error'} role="alert" className="mt-1 text-sm text-red-700">
                {value[id].trim()
                  ? 'Use at most 160 characters.'
                  : 'Enter ' + label.toLowerCase() + '.'}
              </p>
            )}
          </div>
        );
      })}
      <ShadcnButton
        type="submit"
        className="col-span-2"
        size="lg"
        variant="primary"
        disabled={isLoading}
      >
        Review shipping address
      </ShadcnButton>
    </form>
  );
}
