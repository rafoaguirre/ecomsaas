'use client';

import { runtimeValue } from '@ecomsaas/api-client';
import { useState, useCallback, useEffect } from 'react';
import { sharesCartLine, type CartItem } from '@/lib/cart-store';
import { CartLine } from '@/components/cart-line';
import Link from 'next/link';
import { buttonVariants, ShadcnButton, ShadcnSeparator } from '@ecomsaas/ui/shadcn';
import { DemoCheckout } from '@/components/demo-checkout';
import { CartBoundary, useCartApi, useCartStore, useDemoSiteKey } from '@/lib/cart-provider';
import { GuestItems } from '@/components/guest-items';
import { PaymentCheck, OrderSummary as Confirmation } from '@/components/payment-check';
import { formatPrice } from '@/lib/formatting';

import { ShippingAddress, ShippingForm, emptyShipping } from '@/components/shipping-form';
import { StripeProvider } from '@/components/stripe-provider';
import { PaymentForm } from '@/components/payment-form';

import type { PaymentIssue } from '@/lib/payment-approval';
import { CheckoutConflict } from '@/lib/checkout-receipt';
import { prepareCheckout, type Receipt } from '@/lib/checkout';

type Step = 'review' | 'shipping' | 'payment' | 'success' | 'verify' | 'address';
type CheckoutSessionResponse = Awaited<ReturnType<typeof prepareCheckout>>['sessions'][number];
export default function CheckoutPage() {
  return (
    <CartBoundary>
      <Checkout />
    </CartBoundary>
  );
}
function Checkout() {
  const cart = useCartApi();
  const demoKey = useDemoSiteKey();
  const [demoReceipt, setDemoReceipt] = useState<{ amount: string; currency: string }[]>();
  const [shipping, setShipping] = useState(emptyShipping);
  const [draftLines, setDraftLines] = useState<CartItem[]>([]);
  const [issue, setIssue] = useState<PaymentIssue>();
  const [conflictOrderId, setConflictOrderId] = useState<string>();
  const [problem, setProblem] = useState('');
  const items = useCartStore((s) => s.items);
  const groupedByStore = useCartStore((s) => s.groupedByStore);
  const subtotalsByCurrency = useCartStore((s) => s.subtotalsByCurrency);

  const [deferred, setDeferred] = useState(false);
  const [step, setStep] = useState<Step>('review');
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [checkoutSessions, setCheckoutSessions] = useState<CheckoutSessionResponse[]>([]);
  const [currentSessionIndex, setCurrentSessionIndex] = useState(0);
  const [completed, setCompleted] = useState<Receipt[]>([]);

  useEffect(() => {
    const abandoned =
      !items.length || (draftLines.length > 0 && !sharesCartLine(draftLines, items));
    if (
      abandoned &&
      !isCreatingOrder &&
      (step === 'review' || step === 'address' || step === 'shipping')
    ) {
      if (draftLines.length) setDraftLines([]);
      setShipping(emptyShipping);
      setStep('review');
      setProblem('');
    }
  }, [items, draftLines, isCreatingOrder, step]);
  const groups = groupedByStore();
  const subtotals = subtotalsByCurrency();

  const currentSession = checkoutSessions[currentSessionIndex];
  const onPaid = useCallback(
    (receipt: Receipt) => {
      setCompleted((previous) => [...previous, receipt]);
      if (currentSessionIndex + 1 < checkoutSessions.length) {
        setCurrentSessionIndex(currentSessionIndex + 1);
        setStep('payment');
      } else {
        setShipping(emptyShipping);
        setCheckoutSessions([]);
        setStep('success');
      }
    },
    [currentSessionIndex, checkoutSessions.length]
  );
  if (demoKey && demoReceipt)
    return (
      <section className="mx-auto max-w-xl px-4 py-16">
        <h1 className="font-display text-2xl font-bold">Demo checkout complete</h1>
        <p className="mt-3 text-muted">
          This was a simulation. No order was placed and no payment was taken.
        </p>
        <OrderSummary subtotals={demoReceipt} />
        <Link href="/" className={buttonVariants({ className: 'mt-6' })}>
          Continue shopping
        </Link>
      </section>
    );
  if (cart.scope.kind === 'buyer' && cart.scope.restricted)
    return (
      <section className="mx-auto max-w-lg p-8 text-center">
        <h1 className="font-display text-xl font-bold">Checkout needs a customer account</h1>
        <p className="mt-3">Switch accounts above. Each account keeps its own cart.</p>
      </section>
    );
  if (step === 'verify' && currentSession)
    return (
      <PaymentCheck
        key={currentSessionIndex}
        intent={currentSession.paymentIntentId}
        expectedOrderId={currentSession.orderId}
        issue={issue}
        onPaid={onPaid}
      />
    );
  if (step === 'success')
    return (
      <Confirmation orders={completed} deferred={deferred} onRemaining={() => setStep('review')} />
    );
  const signedIn = cart.scope.kind === 'buyer';
  if (items.length === 0 && step !== 'payment' && !isCreatingOrder) {
    return (
      <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:px-6">
        {signedIn && <GuestItems />}
        <h1 className="font-display text-2xl font-bold text-foreground">Your cart is empty</h1>
        <p className="mt-2 text-muted">Add some products before checking out.</p>
        <Link href="/" className={buttonVariants({ className: 'mt-6' })}>
          Browse Marketplace
        </Link>
      </section>
    );
  }

  const createOrders = async () => {
    if (demoKey || isCreatingOrder) return;
    setProblem('');
    setConflictOrderId(undefined);
    setIsCreatingOrder(true);
    try {
      const { sessions, paid, deferred } = await prepareCheckout(cart, groups, shipping);
      setDeferred(deferred);
      setCompleted(paid);
      setShipping(emptyShipping);
      setDraftLines([]);
      setCheckoutSessions(sessions);
      setCurrentSessionIndex(0);
      setStep(sessions.length ? 'payment' : 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create checkout session';
      if (cart.isActive()) {
        if (error instanceof CheckoutConflict) setConflictOrderId(error.orderId);
        setProblem(message);
      }
    } finally {
      setIsCreatingOrder(false);
    }
  };

  function verify(problem?: PaymentIssue) {
    setIssue(problem);
    setStep('verify');
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      {/* Header with step indicator */}
      <div className="mb-8">
        <h1 className="font-display text-2xl font-bold text-foreground sm:text-3xl">Checkout</h1>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <StepIndicator label="Review" active={step === 'review'} completed={step !== 'review'} />
          <StepDivider />
          {demoKey ? (
            <StepIndicator label="Simulate purchase" active={false} completed={false} />
          ) : (
            <>
              <StepIndicator
                label="Shipping"
                active={step === 'shipping' || step === 'address'}
                completed={step === 'payment'}
              />
              <StepDivider />
              <StepIndicator label="Payment" active={step === 'payment'} completed={false} />
            </>
          )}
        </div>
      </div>

      {/* Step: Review */}
      {step === 'review' && (
        <>
          {signedIn && <GuestItems />}
          <div className="space-y-8">
            {groups.map((group) => (
              <div
                key={group.storeId}
                className="rounded-lg border border-border bg-white p-4 sm:p-6"
              >
                <div className="mb-4 flex items-center gap-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brand-100 text-sm font-bold text-brand-600">
                    {group.storeName.charAt(0).toUpperCase()}
                  </div>
                  <Link
                    href={`/stores/${group.storeSlug}`}
                    style={{ overflowWrap: 'anywhere' }}
                    className="font-semibold text-foreground hover:text-brand-600"
                  >
                    {group.storeName}
                  </Link>
                </div>

                <ShadcnSeparator className="mb-4" />

                <div className="space-y-4">
                  {group.items.map((item) => (
                    <CartLine key={item.productId} item={item} />
                  ))}
                </div>
              </div>
            ))}
          </div>

          <OrderSummary subtotals={subtotals} />

          {demoKey ? (
            <DemoCheckout siteKey={demoKey} onComplete={() => setDemoReceipt(subtotals)} />
          ) : !signedIn ? (
            <Link
              className="mt-6 block rounded-lg bg-brand-600 p-3 text-center font-semibold text-white"
              href="/login?next=/checkout"
            >
              Sign in to continue checkout
            </Link>
          ) : (
            <ShadcnButton
              variant="primary"
              className="mt-6 w-full"
              size="lg"
              onClick={() => setStep('shipping')}
            >
              Continue to Shipping
            </ShadcnButton>
          )}
        </>
      )}

      {/* Step: Shipping */}
      {step === 'shipping' && (
        <div className="space-y-6">
          <OrderSummary subtotals={subtotals} compact />
          <div className="rounded-lg border border-border bg-white p-4 sm:p-6">
            <ShippingForm
              value={shipping}
              onChange={(value) => {
                setShipping(value);
                setDraftLines(items);
              }}
              onSubmit={() => {
                setProblem('');
                setStep('address');
              }}
              isLoading={isCreatingOrder}
            />
          </div>
          <button
            type="button"
            disabled={isCreatingOrder}
            onClick={() => setStep('review')}
            className="text-sm text-muted hover:text-foreground"
          >
            &larr; Back to Review
          </button>
        </div>
      )}

      {step === 'address' && (
        <div className="space-y-5">
          <OrderSummary subtotals={subtotals} compact />
          <section className="space-y-3 rounded-lg border border-border bg-white p-5">
            <h2 className="font-display text-lg font-semibold">Confirm shipping address</h2>
            <ShippingAddress value={shipping} />
            <button
              disabled={isCreatingOrder}
              className="text-brand-600 underline"
              onClick={() => setStep('shipping')}
            >
              Edit address
            </button>
            <p className="text-sm">
              This address applies to new orders. Correct an unpaid reservation in{' '}
              <Link className="underline" href="/orders">
                My Orders
              </Link>{' '}
              before resuming it.
            </p>
          </section>
          {problem && (
            <p role="alert" className="text-red-700">
              {problem}{' '}
              {conflictOrderId ? (
                // Start recovery from a fresh document, outside the checkout navigation.
                <a
                  className="inline-block underline"
                  href={'/orders/' + encodeURIComponent(conflictOrderId)}
                >
                  Review existing order
                </a>
              ) : (
                <Link className="inline-block underline" href="/orders">
                  My Orders
                </Link>
              )}
            </p>
          )}
          <ShadcnButton
            variant="primary"
            className="w-full"
            size="lg"
            disabled={isCreatingOrder}
            onClick={createOrders}
          >
            {isCreatingOrder ? 'Creating order…' : 'Continue to Payment'}
          </ShadcnButton>
        </div>
      )}
      {/* Step: Payment */}
      {step === 'payment' && currentSession && (
        <div className="space-y-6">
          {deferred && (
            <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Some stores could not be verified. You can pay for the orders shown here. Wait a
              minute and check{' '}
              <Link href="/orders" className="underline">
                My Orders
              </Link>{' '}
              before retrying the remaining items.
            </p>
          )}
          {checkoutSessions.length > 1 && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-700">
              Payment {currentSessionIndex + 1} of {checkoutSessions.length} —{' '}
              {currentSession.storeName}
            </div>
          )}

          <div className="rounded-lg border border-border bg-white p-4 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="min-w-0 flex-1 basis-36 font-display text-lg font-semibold text-foreground [overflow-wrap:anywhere]">
                Payment for {currentSession.storeName}
              </h3>
              <span className="shrink-0 whitespace-nowrap text-sm font-medium text-muted">
                {formatPrice({
                  amount: currentSession.amount,
                  currency: currentSession.currency,
                })}
              </span>
            </div>
            <Link
              className="mb-4 inline-block text-sm underline"
              href={'/orders/' + encodeURIComponent(currentSession.orderId)}
            >
              Review or correct shipping for this order
            </Link>
            <StripeProvider key={currentSessionIndex} clientSecret={currentSession.clientSecret}>
              <PaymentForm
                payment={currentSession}
                onSuccess={() => verify()}
                onUncertain={verify}
              />
            </StripeProvider>
          </div>

          {runtimeValue('STRIPE_PUBLISHABLE_KEY')?.startsWith('pk_test_') && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
              <strong>Test Mode:</strong> Use card number{' '}
              <code className="rounded bg-amber-100 px-1 py-0.5 text-xs">4242 4242 4242 4242</code>{' '}
              with any future expiry and any CVC.
            </div>
          )}
        </div>
      )}

      {/* Back link */}
      {step === 'review' && (
        <div className="mt-6 text-center">
          <Link href="/" className="text-sm text-muted hover:text-foreground">
            &larr; Continue Shopping
          </Link>
        </div>
      )}
    </section>
  );
}

// ── Subcomponents ──────────────────────────────────────────────

function StepIndicator({
  label,
  active,
  completed,
}: {
  label: string;
  active: boolean;
  completed: boolean;
}) {
  return (
    <span
      className={`rounded-full px-3 py-1 text-xs font-medium ${
        active
          ? 'bg-brand-600 text-white'
          : completed
            ? 'bg-green-100 text-green-700'
            : 'bg-neutral-100 text-muted'
      }`}
    >
      {completed ? `✓ ${label}` : label}
    </span>
  );
}

function StepDivider() {
  return <span className="text-neutral-300">→</span>;
}

function OrderSummary({
  subtotals,
  compact,
}: {
  subtotals: { amount: string; currency: string }[];
  compact?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-border bg-white p-4 sm:p-6 ${compact ? 'mt-0' : 'mt-8'}`}
    >
      <h2 className="font-display text-lg font-bold text-foreground">Order Summary</h2>
      <ShadcnSeparator className="my-4" />
      <div className="space-y-2">
        {subtotals.map((s) => (
          <div key={s.currency} className="flex items-center justify-between text-sm">
            <span className="text-muted">Subtotal</span>
            <span className="font-semibold text-foreground">{formatPrice(s)}</span>
          </div>
        ))}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted">Taxes</span>
          <span className="text-muted">Included</span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted">Shipping</span>
          <span className="text-muted">Free</span>
        </div>
      </div>
      <ShadcnSeparator className="my-4" />
      <div className="flex items-center justify-between">
        <span className="text-lg font-bold text-foreground">Total</span>
        <div className="text-right">
          {subtotals.map((s) => (
            <span key={s.currency} className="block text-xl font-bold text-foreground">
              {formatPrice(s)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
