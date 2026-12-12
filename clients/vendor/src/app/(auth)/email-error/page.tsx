import { resend, correctEmail } from '../actions';
import { EmailNotice } from '../forms';
export default async function EmailError({
  searchParams,
}: {
  searchParams: Promise<{ flow?: string }>;
}) {
  return (
    <EmailNotice
      failed
      recovery={(await searchParams).flow === 'recovery'}
      label=""
      resend={resend}
      correct={correctEmail}
    />
  );
}
