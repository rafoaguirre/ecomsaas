'use client';

import { runtimeValue } from '@ecomsaas/api-client';
import { loadStripe } from '@stripe/stripe-js/pure';
import { Elements } from '@stripe/react-stripe-js';
import type { ReactNode } from 'react';

let stripePromise: ReturnType<typeof loadStripe> | undefined;

interface StripeProviderProps {
  clientSecret: string;
  children: ReactNode;
}

export function StripeProvider({ clientSecret, children }: StripeProviderProps) {
  const key = runtimeValue('STRIPE_PUBLISHABLE_KEY');
  if (!key) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        Stripe is not configured. Set <code>NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY</code> in your
        environment.
      </div>
    );
  }

  return (
    <Elements
      stripe={(stripePromise ??= loadStripe(key))}
      options={{
        clientSecret,
        appearance: {
          theme: 'stripe',
          variables: {
            colorPrimary: '#6366f1',
            borderRadius: '8px',
          },
        },
      }}
    >
      {children}
    </Elements>
  );
}
