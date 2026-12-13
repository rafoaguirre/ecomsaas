'use client';
import { toast } from 'sonner';
import { ResetPasswordForm } from '@ecomsaas/ui/auth';
import { resetPassword } from '../actions';
export default function Page() {
  return <ResetPasswordForm resetPassword={resetPassword} onError={toast.error} />;
}
