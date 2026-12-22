'use client';

import { useEffect, useRef, useState } from 'react';
import { useStripe, useElements, PaymentElement } from '@stripe/react-stripe-js';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';

import { useCartApi } from '@/lib/cart-provider';
import {
  confirmPurchase,
  paymentIsCurrent,
  type PaymentTarget,
  type PaymentIssue,
} from '@/lib/payment-approval';

interface PaymentFormProps {
  payment: PaymentTarget;
  onSuccess: () => void;
  onUncertain: (reason: PaymentIssue) => void;
}

export function PaymentForm({ payment, onSuccess, onUncertain }: PaymentFormProps) {
  const cart = useCartApi();
  const active = useRef<AbortController | null>(null);
  const stripe = useStripe();
  const elements = useElements();
  const [message, setMessage] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => () => active.current?.abort(), [cart, payment]);

  useEffect(() => {
    function check() {
      if (!active.current && !paymentIsCurrent(cart, payment)) onUncertain('stale');
    }
    check();
    const unsubscribe = cart.subscribe(check);
    window.addEventListener('storage', check);
    window.addEventListener('focus', check);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', check);
      window.removeEventListener('focus', check);
    };
  }, [cart, payment, onUncertain]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setMessage('');
    setIsProcessing(true);

    const result = await confirmPurchase(
      cart,
      payment,
      async () => (await stripe.retrievePaymentIntent(payment.clientSecret)).paymentIntent,
      async () => {
        const { error, paymentIntent } = await stripe.confirmPayment({
          elements,
          confirmParams: {
            return_url:
              window.location.origin +
              '/checkout/confirmation?order=' +
              encodeURIComponent(payment.orderId),
          },
          redirect: 'if_required',
        });
        if (error && ['card_error', 'validation_error'].includes(error.type))
          return { kind: 'retry', message: error.message ?? 'Payment failed. Please try again.' };
        return {
          kind: !error && paymentIntent?.id === payment.paymentIntentId ? 'submitted' : 'uncertain',
        };
      },
      controller.signal
    );
    if (controller.signal.aborted || !cart.isActive()) return;
    if (result.kind === 'retry') {
      active.current = null;
      setMessage(result.message);
      setIsProcessing(false);
    } else if (result.kind === 'submitted') onSuccess();
    else onUncertain(result.kind);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <PaymentElement />
      {message && (
        <p role="alert" className="text-sm text-red-700">
          {message}
        </p>
      )}
      <ShadcnButton
        type="submit"
        variant="primary"
        className="w-full"
        size="lg"
        disabled={!stripe || !elements || isProcessing}
      >
        {isProcessing ? 'Processing…' : 'Pay Now'}
      </ShadcnButton>
    </form>
  );
}
