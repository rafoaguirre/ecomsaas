'use client';
import { useState, useActionState, useEffect, useRef } from 'react';
import { ShadcnButton } from './ui/button';
import { ShadcnInput } from './ui/input';
import {
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnCardDescription,
} from './ui/card';
import { PasswordInput } from './password-input';
type State = { error: string; email?: string } | null;
type Action = (state: State, form: FormData) => Promise<State>;

function Feedback({ state }: { state: State }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state) ref.current?.focus();
  }, [state]);
  if (!state) return null;
  return (
    <p
      tabIndex={-1}
      ref={ref}
      role={state.error ? 'alert' : 'status'}
      className={state.error ? 'text-sm text-red-700' : 'text-sm text-foreground'}
    >
      {state.error || 'If confirmation is still needed, check your inbox for a new link.'}
    </p>
  );
}
export function CredentialsForm({
  submit,
  register = false,
  vendor = false,
  next = '/',
}: {
  submit: Action;
  register?: boolean;
  vendor?: boolean;
  next?: string;
}) {
  const [state, action, pending] = useActionState(submit, null);
  const title = register
    ? vendor
      ? 'Create Vendor Account'
      : 'Create Account'
    : vendor
      ? 'Vendor Login'
      : 'Sign In';
  const description = register
    ? vendor
      ? 'Start selling on EcomSaaS'
      : 'Join EcomSaaS marketplace'
    : vendor
      ? 'Sign in to manage your store'
      : 'Welcome back to EcomSaaS';
  return (
    <section className="flex min-h-screen items-center justify-center bg-background p-4">
      <ShadcnCard className="w-full max-w-sm">
        <ShadcnCardHeader className="text-center">
          <ShadcnCardTitle>{title}</ShadcnCardTitle>
          <ShadcnCardDescription>{description}</ShadcnCardDescription>
        </ShadcnCardHeader>
        <ShadcnCardContent className="space-y-6">
          <form action={action} className="space-y-4">
            <Feedback state={state} />
            <input type="hidden" name="next" value={next} />
            <div className="space-y-1.5">
              <label className="text-sm font-semibold" htmlFor="email">
                Email
              </label>
              <ShadcnInput
                key={state?.email}
                defaultValue={state?.email}
                autoComplete="email"
                id="email"
                name="email"
                type="email"
                maxLength={254}
                required
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-sm font-semibold" htmlFor="password">
                  Password
                </label>
                {!register && (
                  <a className="text-sm text-brand-600 hover:underline" href="/forgot-password">
                    Forgot password?
                  </a>
                )}
              </div>
              <PasswordInput
                id="password"
                name="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                required
                minLength={6}
              />
            </div>
            <ShadcnButton className="w-full" type="submit" disabled={pending}>
              {pending ? 'Please wait…' : register ? 'Create Account' : 'Sign In'}
            </ShadcnButton>
          </form>
          <p className="text-center text-sm text-muted">
            {register ? 'Already have an account? ' : "Don't have an account? "}
            <a
              className="font-medium text-brand-600 hover:underline"
              href={register ? '/login' : '/register'}
            >
              {register ? 'Sign In' : 'Register'}
            </a>
          </p>
        </ShadcnCardContent>
      </ShadcnCard>
    </section>
  );
}

export function EmailNotice({
  resend,
  label,
  failed,
  recovery = false,
  correct,
}: {
  resend: Action;
  label: string;
  failed?: boolean;
  recovery?: boolean;
  correct: () => Promise<void>;
}) {
  const [state, action, pending] = useActionState(resend, null);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (state) setSeconds(60);
  }, [state]);
  useEffect(() => {
    if (!seconds) return;
    const id = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);
  return (
    <section className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <ShadcnCard className="w-full">
        <ShadcnCardHeader>
          <ShadcnCardTitle>
            {failed
              ? recovery
                ? 'Request a fresh reset link'
                : 'Sign in to continue'
              : 'Check your email'}
          </ShadcnCardTitle>
          <ShadcnCardDescription>
            {failed
              ? recovery
                ? 'This reset link could not be verified.'
                : 'Your email may already be confirmed. Try signing in first. If your link expired, request another below.'
              : 'If confirmation is needed, look for a message' +
                (label ? ' at ' + label : '') +
                '. Check your spam folder too.'}
          </ShadcnCardDescription>
        </ShadcnCardHeader>
        <ShadcnCardContent className="space-y-5 text-sm">
          {failed && !recovery && (
            <a href="/login" className="block font-semibold text-brand-600 underline">
              Sign in
            </a>
          )}
          <p>
            Open the latest link on the same device and in the same browser where you requested it.
          </p>
          {recovery ? (
            <a className="block font-medium text-brand-600 underline" href="/forgot-password">
              Request a new password reset link
            </a>
          ) : (
            <>
              <form action={action} className="space-y-3">
                {(!label || failed) && (
                  <>
                    <label htmlFor="email">Email to confirm</label>
                    <ShadcnInput
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      maxLength={254}
                    />
                  </>
                )}
                <Feedback state={state} />
                <ShadcnButton type="submit" className="w-full" disabled={pending || seconds > 0}>
                  {pending
                    ? 'Sending…'
                    : seconds
                      ? 'Resend in ' + seconds + 's'
                      : 'Resend confirmation email'}
                </ShadcnButton>
              </form>
              <form action={correct}>
                <button className="text-brand-600 underline" type="submit">
                  Use a different email
                </button>
              </form>
            </>
          )}
          {(!failed || recovery) && (
            <p>
              Already confirmed?{' '}
              <a className="font-medium text-brand-600 underline" href="/login">
                Sign in
              </a>
            </p>
          )}
        </ShadcnCardContent>
      </ShadcnCard>
    </section>
  );
}
