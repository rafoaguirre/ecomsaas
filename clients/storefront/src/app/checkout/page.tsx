'use client';

import { useState, useCallback, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { toast } from 'sonner';
import { ShadcnButton, ShadcnSeparator } from '@ecomsaas/ui/shadcn';
import { CartBoundary, useCartApi, useCartStore } from '@/lib/cart-provider';
import { GuestItems } from '@/components/guest-items';
import { PaymentCheck, OrderSummary as Confirmation } from '@/components/payment-check';
import { formatPrice } from '@/lib/formatting';

import { ShippingForm, emptyShipping } from '@/components/shipping-form';
import { StripeProvider } from '@/components/stripe-provider';
import { PaymentForm } from '@/components/payment-form';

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
  const [shipping, setShipping] = useState(emptyShipping);
  const [uncertain, setUncertain] = useState(false);
  const [problem, setProblem] = useState('');
  const items = useCartStore((s) => s.items);
  const groupedByStore = useCartStore((s) => s.groupedByStore);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const removeItem = useCartStore((s) => s.removeItem);
  const subtotalsByCurrency = useCartStore((s) => s.subtotalsByCurrency);

  const [deferred, setDeferred] = useState(false);
  const [step, setStep] = useState<Step>('review');
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [checkoutSessions, setCheckoutSessions] = useState<CheckoutSessionResponse[]>([]);
  const [currentSessionIndex, setCurrentSessionIndex] = useState(0);
  const [completed, setCompleted] = useState<Receipt[]>([]);

  useEffect(() => {
    if (items.length === 0 && !isCreatingOrder && (step === 'address' || step === 'shipping')) {
      setShipping(emptyShipping);
      setStep('review');
      setProblem('');
    }
  }, [items.length, isCreatingOrder, step]);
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
  if (step === 'verify' && currentSession)
    return (
      <PaymentCheck
        key={currentSessionIndex}
        intent={currentSession.paymentIntentId}
        uncertain={uncertain}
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
        <Link href="/">
          <ShadcnButton variant="primary" className="mt-6">
            Browse Marketplace
          </ShadcnButton>
        </Link>
      </section>
    );
  }

  const createOrders = async () => {
    if (isCreatingOrder) return;
    setProblem('');
    setIsCreatingOrder(true);
    try {
      const { sessions, paid, deferred } = await prepareCheckout(cart, groups, shipping);
      setDeferred(deferred);
      setCompleted(paid);
      if (!sessions.length) setShipping(emptyShipping);
      setCheckoutSessions(sessions);
      setCurrentSessionIndex(0);
      setStep(sessions.length ? 'payment' : 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create checkout session';
      if (cart.isActive()) setProblem(message);
    } finally {
      setIsCreatingOrder(false);
    }
  };

  function verify(unknown: boolean) {
    setUncertain(unknown);
    setStep('verify');
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      {/* Header with step indicator */}
      <div className="mb-8">
        <h1 className="font-display text-2xl font-bold text-foreground sm:text-3xl">Checkout</h1>
        <div className="mt-4 flex items-center gap-2 text-sm">
          <StepIndicator label="Review" active={step === 'review'} completed={step !== 'review'} />
          <StepDivider />
          <StepIndicator
            label="Shipping"
            active={step === 'shipping' || step === 'address'}
            completed={step === 'payment'}
          />
          <StepDivider />
          <StepIndicator label="Payment" active={step === 'payment'} completed={false} />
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
                  <div className="flex h-8 w-8 items-center justify-center rounded-md bg-brand-100 text-sm font-bold text-brand-600">
                    {group.storeName.charAt(0).toUpperCase()}
                  </div>
                  <Link
                    href={`/stores/${group.storeSlug}`}
                    className="font-semibold text-foreground hover:text-brand-600"
                  >
                    {group.storeName}
                  </Link>
                </div>

                <ShadcnSeparator className="mb-4" />

                <div className="space-y-4">
                  {group.items.map((item) => (
                    <div key={item.productId} className="flex gap-4">
                      <div className="relative flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-border bg-neutral-50">
                        {item.image ? (
                          <Image
                            src={item.image}
                            alt={item.productName}
                            fill
                            sizes="80px"
                            className="rounded-md object-cover"
                          />
                        ) : (
                          <svg
                            className="h-8 w-8 text-neutral-300"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={1}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.41a2.25 2.25 0 013.182 0l2.909 2.91m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5z"
                            />
                          </svg>
                        )}
                      </div>

                      <div className="flex flex-1 flex-col sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex-1">
                          <Link
                            href={`/stores/${group.storeSlug}/products/${item.productId}`}
                            className="font-medium text-foreground hover:text-brand-600"
                          >
                            {item.productName}
                          </Link>
                          <p className="text-sm text-muted">{formatPrice(item.price)} each</p>
                        </div>

                        <div className="mt-2 flex items-center gap-3 sm:mt-0">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => updateQuantity(item.productId, item.quantity - 1)}
                              className="flex h-7 w-7 items-center justify-center rounded border border-border text-sm text-muted hover:text-foreground"
                              aria-label={`Decrease quantity of ${item.productName}`}
                            >
                              &minus;
                            </button>
                            <span className="min-w-[2rem] text-center text-sm font-medium">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateQuantity(item.productId, item.quantity + 1)}
                              className="flex h-7 w-7 items-center justify-center rounded border border-border text-sm text-muted hover:text-foreground"
                              aria-label={`Increase quantity of ${item.productName}`}
                            >
                              +
                            </button>
                          </div>

                          <span className="min-w-[5rem] text-right font-semibold text-foreground">
                            {formatPrice({
                              amount: String(Number(item.price.amount) * item.quantity),
                              currency: item.price.currency,
                            })}
                          </span>

                          <button
                            type="button"
                            onClick={() => removeItem(item.productId)}
                            className="ml-2 text-xs text-muted hover:text-red-500"
                            aria-label={`Remove ${item.productName}`}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <OrderSummary subtotals={subtotals} />

          {!signedIn ? (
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
              onChange={setShipping}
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
            <address className="break-words not-italic">
              {shipping.fullName}
              <br />
              {shipping.street}
              <br />
              {shipping.city}, {shipping.state} {shipping.postalCode}
              <br />
              {shipping.country}
            </address>
            <button
              disabled={isCreatingOrder}
              className="text-brand-600 underline"
              onClick={() => setStep('shipping')}
            >
              Edit address
            </button>
            <p className="text-sm">
              This address applies to new orders. Existing reservations keep the original address.
              Check{' '}
              <Link className="underline" href="/orders">
                My Orders
              </Link>{' '}
              before resuming an earlier checkout.
            </p>
          </section>
          {problem && (
            <p role="alert" className="text-red-700">
              {problem}{' '}
              <Link className="underline" href="/orders">
                My Orders
              </Link>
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
              Some stores need more time. You can pay for the stores shown here now and return to
              the remaining items in a minute.
            </p>
          )}
          {checkoutSessions.length > 1 && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-700">
              Payment {currentSessionIndex + 1} of {checkoutSessions.length} —{' '}
              {currentSession.storeName}
            </div>
          )}

          <div className="rounded-lg border border-border bg-white p-4 sm:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-foreground">
                Payment for {currentSession.storeName}
              </h3>
              <span className="text-sm font-medium text-muted">
                {formatPrice({
                  amount: currentSession.amount,
                  currency: currentSession.currency,
                })}
              </span>
            </div>
            <StripeProvider key={currentSessionIndex} clientSecret={currentSession.clientSecret}>
              <PaymentForm
                onSuccess={() => verify(false)}
                onUncertain={() => verify(true)}
                onError={(message) => toast.error(message)}
              />
            </StripeProvider>
          </div>

          {process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_') && (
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
