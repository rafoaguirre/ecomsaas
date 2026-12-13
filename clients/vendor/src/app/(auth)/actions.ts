'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { EmailState } from '@ecomsaas/api-client';
import { emailAuth } from '@/lib/email-auth';
import { createClient } from '@/lib/supabase/server';

async function enter(form: FormData, action: 'login' | 'register') {
  const result = await (await emailAuth()).credentials(form, action);
  if (result.destination) {
    if (result.destination !== '/check-email') revalidatePath('/', 'layout');
    redirect(result.destination);
  }
  return { error: result.error, email: result.email };
}
export async function login(_prev: EmailState, form: FormData) {
  return enter(form, 'login');
}
export async function register(_prev: EmailState, form: FormData) {
  return enter(form, 'register');
}
export async function resend(_prev: EmailState, form: FormData) {
  return (await emailAuth()).resend(form);
}
export async function correctEmail() {
  (await emailAuth()).clear();
  redirect('/register');
}
export async function logout() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await emailAuth()).clear();
  revalidatePath('/', 'layout');
  redirect('/login');
}
export async function forgotPassword(_prev: EmailState, form: FormData) {
  return (await emailAuth()).forgot(form);
}
export async function resetPassword(_prev: EmailState, form: FormData) {
  const result = await (await emailAuth()).reset(form);
  if (result.error) return result;
  revalidatePath('/', 'layout');
  redirect('/');
}
