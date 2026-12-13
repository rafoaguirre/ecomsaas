import { redirect } from 'next/navigation';
import { emailAuth } from '@/lib/email-auth';
import ResetForm from './reset-form';
export default async function ResetPage() {
  if (!(await (await emailAuth()).canReset())) redirect('/email-error?flow=recovery');
  return <ResetForm />;
}
