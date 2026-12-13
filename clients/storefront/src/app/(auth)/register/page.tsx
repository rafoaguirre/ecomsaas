import { register } from '../actions';
import { CredentialsForm } from '../forms';
export default function RegisterPage() {
  return <CredentialsForm submit={register} register vendor={false} />;
}
