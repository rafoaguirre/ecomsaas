import { useState } from 'react';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { ShippingAddress, ShippingForm, type ShippingInfo } from '@/components/shipping-form';

export function ShippingCorrection({
  original,
  reference,
  onSave,
  onCancel,
}: {
  original: ShippingInfo;
  reference: string;
  onSave: (value: ShippingInfo) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(original);
  const [review, setReview] = useState(false);
  const [unchanged, setUnchanged] = useState(false);

  function preview() {
    const next = { ...draft };
    for (const key of Object.keys(next) as (keyof ShippingInfo)[]) next[key] = next[key].trim();
    if (
      Object.keys(next).every(
        (key) => next[key as keyof ShippingInfo] === original[key as keyof ShippingInfo]
      )
    ) {
      setUnchanged(true);
      return;
    }
    setDraft(next);
    setReview(true);
  }

  return (
    <section className="mb-6 space-y-4 rounded-lg border border-border bg-white p-5">
      <h2 className="font-display text-lg font-semibold">
        {review ? 'Confirm shipping change' : 'Edit shipping'} · {reference}
      </h2>
      <p>This changes only this unpaid reservation. Other orders and payments stay unchanged.</p>
      {review ? (
        <>
          <h3 className="font-semibold">Current address</h3>
          <ShippingAddress value={original} />
          <h3 className="font-semibold">New address</h3>
          <ShippingAddress value={draft} />
          <div className="flex flex-wrap gap-4">
            <ShadcnButton variant="primary" onClick={() => onSave(draft)}>
              Save shipping address
            </ShadcnButton>
            <button type="button" className="underline" onClick={() => setReview(false)}>
              Edit again
            </button>
          </div>
        </>
      ) : (
        <>
          <ShippingForm
            value={draft}
            onChange={(v) => {
              setUnchanged(false);
              setDraft(v);
            }}
            onSubmit={preview}
            isLoading={false}
          />
          {unchanged && <p role="alert">Enter a different address or keep the current one.</p>}
        </>
      )}
      <button type="button" className="underline" onClick={onCancel}>
        Keep current address
      </button>
    </section>
  );
}
