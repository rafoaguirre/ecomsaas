'use client';

import { useActionState, useEffect } from 'react';

import { ShadcnButton } from './ui/button';
import {
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardDescription,
  ShadcnCardHeader,
  ShadcnCardTitle,
} from './ui/card';

import { PasswordInput } from './password-input';
type ActionState = { error: string } | null;

export function ResetPasswordForm({
  resetPassword,
  onError,
}: {
  resetPassword: (state: ActionState, data: FormData) => Promise<ActionState>;
  onError: (message: string) => void;
}) {
  const [state, formAction, isPending] = useActionState(resetPassword, null);

  useEffect(() => {
    if (state?.error) onError(state.error);
  }, [state, onError]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <ShadcnCard className="w-full max-w-sm">
        <ShadcnCardHeader className="text-center">
          <ShadcnCardTitle>Set New Password</ShadcnCardTitle>
          <ShadcnCardDescription>Enter your new password below</ShadcnCardDescription>
        </ShadcnCardHeader>
        <ShadcnCardContent className="space-y-6">
          <form action={formAction} className="space-y-4">
            {state?.error && (
              <p role="alert" className="text-sm text-red-700">
                {state.error}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor="password" className="text-sm font-semibold text-foreground">
                New Password
              </label>
              <PasswordInput id="password" name="password" required minLength={6} />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="confirmPassword" className="text-sm font-semibold text-foreground">
                Confirm Password
              </label>
              <PasswordInput id="confirmPassword" name="confirmPassword" required minLength={6} />
            </div>

            <ShadcnButton type="submit" variant="primary" className="w-full" disabled={isPending}>
              {isPending ? 'Updating…' : 'Update Password'}
            </ShadcnButton>
          </form>
        </ShadcnCardContent>
      </ShadcnCard>
    </main>
  );
}
