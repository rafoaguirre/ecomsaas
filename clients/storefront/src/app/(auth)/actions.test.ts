import { describe, it, expect, vi, beforeEach } from 'vitest';
import { login, register, resend, resetPassword, forgotPassword } from './actions';
import { GET as confirm } from '../auth/confirm/route';
import { GET as callback } from '../auth/callback/route';

const { auth, jar } = vi.hoisted(() => ({
  auth: {
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    resend: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    getSession: vi.fn(),
  },
  jar: new Map<string, string>(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth }) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (key: string) => ({ value: jar.get(key) }),
    set: (key: string, val: string) => jar.set(key, val),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error('redirect ' + path);
  },
}));
const site = 'http://localhost:3001';
const email = 'buyer@example.test';
const credentials = new FormData();
credentials.set('email', email);
credentials.set('password', 'sample');
const empty = { data: { session: null }, error: null };
const session = { data: { session: { access_token: 'synthetic' } }, error: null };
beforeEach(() => {
  vi.resetAllMocks();
  jar.clear();
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', site);
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://localhost:3000');
});
describe('Customer email flow', () => {
  it('sends signup and resend links to this web app and never stores a password', async () => {
    auth.signUp.mockResolvedValue(empty);
    await expect(register(null, credentials)).rejects.toThrow('redirect /check-email');
    expect(auth.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        options: { data: { role: 'Customer' }, emailRedirectTo: site + '/auth/callback' },
      })
    );
    expect([...jar.values()]).toEqual([email]);
    auth.resend.mockResolvedValue({ error: null });
    await expect(resend(null, new FormData())).resolves.toEqual({ error: '' });
    expect(auth.resend).toHaveBeenCalledWith({
      email,
      type: 'signup',
      options: { emailRedirectTo: site + '/auth/callback' },
    });
    auth.resend.mockResolvedValue({ error: { status: 429 } });
    expect((await resend(null, credentials)).error).toMatch(/wait/);
  });
  it('handles immediate sessions and unconfirmed login', async () => {
    auth.signUp.mockResolvedValue(session);
    await expect(register(null, credentials)).rejects.toThrow(/^redirect \/$/);
    auth.signInWithPassword.mockResolvedValue({ ...empty, error: { code: 'email_not_confirmed' } });
    await expect(login(null, credentials)).rejects.toThrow('redirect /check-email');
  });
  it('never trusts a return host or arbitrary next destination', async () => {
    const form = new FormData();
    credentials.forEach((val, key) => form.set(key, val));
    form.set('next', '//other.example.test');
    auth.signInWithPassword.mockResolvedValue(session);
    await expect(login(null, form)).rejects.toThrow(/^redirect \/$/);
    auth.exchangeCodeForSession.mockResolvedValue(session);
    const result = await callback(
      new Request('https://internal.test/auth/callback?code=ok&next=//other.example.test')
    );
    expect(result.status).toBe(303);
    expect(result.headers.get('location')).toBe(site + '/');
    expect(auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });
  it('replaces inherited fragments and discards failed exchange details', async () => {
    const url = site + '/auth/callback';
    const failed = site + '/email-error?flow=signup#_';
    for (const query of ['', '?error=error', '?code=one&code=two']) {
      expect((await callback(new Request(url + query))).headers.get('location')).toBe(failed);
    }
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    auth.exchangeCodeForSession.mockRejectedValue(new Error('provider details'));
    expect((await callback(new Request(url + '?code=bad'))).headers.get('location')).toBe(failed);
  });
  it('allows a password change only on the matching recovery session and redirects after success', async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    await forgotPassword(null, credentials);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(email, {
      redirectTo: site + '/auth/confirm?next=/reset-password',
    });
    const req = new Request(site + '/auth/confirm?code=sample');
    auth.exchangeCodeForSession.mockResolvedValue(session);
    expect((await confirm(req)).headers.get('location')).toBe(
      site + '/email-error?flow=recovery#_'
    );
    const form = new FormData();
    form.set('password', 'updated');
    form.set('confirmPassword', 'updated');
    expect((await resetPassword(null, form)).error).toMatch(/new password reset/);
    auth.exchangeCodeForSession.mockResolvedValue({
      data: { ...session.data, redirectType: 'PASSWORD_RECOVERY' },
      error: null,
    });
    expect((await confirm(req)).headers.get('location')).toBe(site + '/reset-password');
    auth.getSession.mockResolvedValue({ data: { session: { access_token: 'other' } } });
    expect((await resetPassword(null, form)).error).toMatch(/new password reset/);
    expect(auth.updateUser).not.toHaveBeenCalled();
    auth.getSession.mockResolvedValue(session);
    auth.updateUser.mockResolvedValue({ error: null });
    await expect(resetPassword(null, form)).rejects.toThrow(/^redirect \/$/);
    expect((await resetPassword(null, form)).error).toMatch(/new password reset/);
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });
});
