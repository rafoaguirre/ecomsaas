import { emailAuth } from '@/lib/email-auth';
import { resend, correctEmail } from '../actions';
import { EmailNotice } from '../forms';
export default async function CheckEmail() {
  return (
    <EmailNotice
      label={(await emailAuth()).pendingLabel()}
      resend={resend}
      correct={correctEmail}
    />
  );
}
