'use client';

import { useState } from 'react';
import { useStripe, useElements, PaymentElement } from '@stripe/react-stripe-js';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';

interface PaymentFormProps {
  onSuccess: () => void;
  onUncertain: () => void;
  onError: (message: string) => void;
}

export function PaymentForm({ onSuccess, onError, onUncertain }: PaymentFormProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements || isProcessing) return;

    setIsProcessing(true);

    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: `${window.location.origin}/checkout/confirmation`,
        },
        redirect: 'if_required',
      });

      if (error && ['card_error', 'validation_error'].includes(error.type)) {
        onError(error.message ?? 'Payment failed. Please try again.');
        setIsProcessing(false);
      } else if (error || !paymentIntent) onUncertain();
      else onSuccess();
    } catch {
      onUncertain();
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <PaymentElement />
      <ShadcnButton
        type="submit"
        variant="primary"
        className="w-full"
        size="lg"
        disabled={!stripe || isProcessing}
      >
        {isProcessing ? 'Processing…' : 'Pay Now'}
      </ShadcnButton>
    </form>
  );
}
