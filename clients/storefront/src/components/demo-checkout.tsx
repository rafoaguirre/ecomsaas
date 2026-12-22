'use client';
import { useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { useCartApi } from '@/lib/cart-provider';
import { completeDemo } from '@/lib/portfolio/complete-demo';

type Widget = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Widget;
  }
}

export function DemoCheckout({ siteKey, onComplete }: { siteKey: string; onComplete: () => void }) {
  const cart = useCartApi();
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState('');
  const unavailable = () => {
    setToken('');
    setProblem('Verification unavailable. Refresh to try again. Your cart is saved.');
  };
  useEffect(() => {
    const api = window.turnstile;
    if (!ready || !container.current || !api) return;
    const id = api.render(container.current, {
      sitekey: siteKey,
      action: 'portfolio_checkout',
      size: 'flexible',
      callback: (value: string) => {
        setToken(value);
        setProblem('');
      },
      'expired-callback': () => setToken(''),
      'error-callback': unavailable,
    });
    widget.current = id;
    return () => {
      api.remove(id);
      widget.current = undefined;
    };
  }, [ready, siteKey]);

  async function submit() {
    if (busy || !token) return;
    setBusy(true);
    setProblem('');
    try {
      await completeDemo(cart, token);
      onComplete();
    } catch {
      setProblem('Could not finish the demo. Review your cart and try again in a minute.');
      setToken('');
      if (widget.current) window.turnstile?.reset(widget.current);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-6 rounded-xl border border-border bg-white p-5">
      <h2 className="font-display text-lg font-semibold">Try checkout</h2>
      <p className="my-3 text-sm text-muted">
        Simulate your purchase without entering a shipping address or card details.
      </p>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        onReady={() => setReady(true)}
        onError={unavailable}
      />
      <div ref={container} />
      {problem && (
        <p role="alert" className="my-3 text-sm text-red-700">
          {problem}
        </p>
      )}
      <ShadcnButton className="mt-4 w-full" disabled={!token || busy} onClick={submit}>
        {busy ? 'Verifying…' : 'Complete demo checkout'}
      </ShadcnButton>
    </section>
  );
}
