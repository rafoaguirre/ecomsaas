import { loginDestination } from '@ecomsaas/api-client';
import { login } from '../actions';
import { CredentialsForm } from '../forms';
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const next = loginDestination((await searchParams).next, 'Customer');
  return <CredentialsForm submit={login} next={next} vendor={false} />;
}
