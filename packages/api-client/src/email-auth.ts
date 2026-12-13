import { authRedirect } from './auth-redirect';

type Role = 'Customer' | 'Vendor';
type Credentials = { email: string; password: string };
type Result = { error: { code?: string; status?: number } | null };
type SessionResult = Result & { data: { session: { access_token: string } | null } };
interface EmailProvider {
  signUp(
    input: Credentials & { options: { emailRedirectTo: string; data: { role: Role } } }
  ): Promise<SessionResult>;
  signInWithPassword(input: Credentials): Promise<SessionResult>;
  resend(input: {
    type: 'signup';
    email: string;
    options: { emailRedirectTo: string };
  }): Promise<Result>;
  resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<Result>;
  exchangeCodeForSession(code: string): Promise<SessionResult>;
  getSession(): Promise<SessionResult>;
  updateUser(input: { password: string }): Promise<Result>;
}
interface EmailContext {
  role: Role;
  site: string | undefined;
  api: string | undefined;
  auth: EmailProvider;
  cookies: {
    get(name: string): { value: string } | undefined;
    set(
      name: string,
      value: string,
      options: { httpOnly: boolean; secure: boolean; sameSite: 'lax'; path: string; maxAge: number }
    ): unknown;
  };
}
export type EmailState = { error: string; email?: string } | null;
export function emailSite(site: string | undefined, api?: string) {
  if (!site) throw new Error('NEXT_PUBLIC_SITE_URL is missing');
  const url = new URL(site);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    (api && new URL(api).origin === url.origin) ||
    (local && url.port === '3000')
  )
    throw new Error('Set NEXT_PUBLIC_SITE_URL to the public web origin');
  return url.origin;
}
export function loginDestination(value: unknown, role: Role) {
  return role === 'Customer' && (value === '/orders' || value === '/checkout') ? value : '/';
}

const retry = 'We could not reach the sign-in service. Please try again.';
const expired = 'Request a new password reset email and open it in this browser.';
const wait = 'Please wait a minute before trying again.';
function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
async function fingerprint(token: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export function createEmailAuth({ role, site, api, auth, cookies }: EmailContext) {
  const origin = () => emailSite(site, api);
  const signupURL = () => origin() + '/auth/callback';
  const pending = 'ecom-' + role + '-pending';
  const recovery = 'ecom-' + role + '-recovery';
  const read = (name: string) => cookies.get(name)?.value;
  const write = (name: string, value: string) =>
    cookies.set(name, value, {
      httpOnly: true,
      secure: site?.startsWith('https:') ?? false,
      sameSite: 'lax',
      path: '/',
      maxAge: value ? 900 : 0,
    });
  function clear() {
    write(pending, '');
    write(recovery, '');
  }
  async function canReset() {
    const marker = read(recovery);
    if (!marker) return false;
    const { data, error } = await auth.getSession();
    return !error && !!data.session && (await fingerprint(data.session.access_token)) === marker;
  }
  return {
    clear,
    canReset,
    pendingLabel() {
      const value = read(pending);
      if (!value?.includes('@')) return '';
      return value.slice(0, 1) + '•••' + value.slice(value.lastIndexOf('@'));
    },
    async credentials(form: FormData, action: 'login' | 'register') {
      const email = field(form, 'email').trim();
      const password = field(form, 'password');
      if (!email || email.length > 254 || !password)
        return { error: 'Enter your email and password.', email: '' };
      try {
        const { data, error } =
          action === 'register'
            ? await auth.signUp({
                email,
                password,
                options: { data: { role }, emailRedirectTo: signupURL() },
              })
            : await auth.signInWithPassword({ email, password });
        if (
          error?.code === 'email_not_confirmed' ||
          (!error && !data.session && action === 'register')
        ) {
          write(pending, email);
          return { destination: '/check-email' } as const;
        }
        if (error || !data.session) {
          if (error?.status === 429) return { error: wait, email };
          if ((error?.status ?? 0) >= 500) return { error: retry, email };
          return {
            error:
              action === 'login'
                ? 'Check your email and password and try again.'
                : error?.code === 'weak_password'
                  ? 'Choose a stronger password.'
                  : 'Could not create your account. Check your details or try signing in.',
            email,
          };
        }
        clear();
        return {
          destination: action === 'login' ? loginDestination(form.get('next'), role) : '/',
        } as const;
      } catch {
        return { error: retry, email };
      }
    },
    async resend(form: FormData) {
      const email = field(form, 'email').trim() || read(pending);
      if (!email || email.length > 254 || !email.includes('@'))
        return { error: 'Enter a valid email address.' };
      try {
        const { error } = await auth.resend({
          type: 'signup',
          email,
          options: { emailRedirectTo: signupURL() },
        });
        if (error?.status === 429) return { error: wait };
        if (
          error &&
          !['user_not_found', 'email_exists', 'user_already_exists'].includes(error.code ?? '')
        )
          return { error: retry };
        return { error: '' };
      } catch {
        return { error: retry };
      }
    },
    async forgot(form: FormData) {
      try {
        const { error } = await auth.resetPasswordForEmail(field(form, 'email').trim(), {
          redirectTo: origin() + '/auth/confirm?next=/reset-password',
        });
        if (error?.status === 429) return { error: wait };
        return { error: error && error.code !== 'user_not_found' ? retry : '' };
      } catch {
        return { error: retry };
      }
    },
    async reset(form: FormData) {
      const password = field(form, 'password');
      if (!password || password !== field(form, 'confirmPassword'))
        return { error: 'Passwords do not match' };
      try {
        if (!(await canReset())) return { error: expired };
        const { error } = await auth.updateUser({ password });
        if (error)
          return {
            error:
              error.status === 429 ? wait : 'Try a different password or request a new reset link.',
          };
        clear();
        return { error: '' };
      } catch {
        return { error: retry };
      }
    },
    async exchange(request: Request, kind: 'signup' | 'recovery') {
      const siteURL = origin();
      const params = new URL(request.url).searchParams;
      const code = params.get('code');
      // A resend may return an implicit fragment. Replace it in the redirect
      // instead of inheriting provider credentials or errors on the next page.
      const failed = authRedirect(siteURL, '/email-error?flow=' + kind + '#_');
      if (!code || params.has('error') || params.getAll('code').length !== 1) return failed;
      try {
        const { data, error } = await auth.exchangeCodeForSession(code);
        if (error || !data.session) return failed;
        clear();
        if (kind === 'recovery') {
          // The SDK stores the recovery type with the PKCE verifier.
          if (!('redirectType' in data) || data.redirectType !== 'PASSWORD_RECOVERY') return failed;
          write(recovery, await fingerprint(data.session.access_token));
          return authRedirect(siteURL, '/reset-password');
        }
        return authRedirect(siteURL, '/');
      } catch {
        return failed;
      }
    },
  };
}
