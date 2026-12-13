'use client';
import { toast } from 'sonner';
import { ForgotPasswordForm } from '@ecomsaas/ui/auth';
import { forgotPassword } from '../actions';
export default function Page() {
  return <ForgotPasswordForm forgotPassword={forgotPassword} onError={toast.error} />;
}
