import { canManageStore } from '@ecomsaas/domain';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import type { User } from '@supabase/supabase-js';

/**
 * Returns the authenticated Supabase user, or redirects to /login.
 */
export async function getAuthUser(): Promise<User> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');
  if (!canManageStore(user.app_metadata?.role)) redirect('/vendor-account');
  return user;
}

async function vendorContext(userId: string) {
  const db = await createClient();
  const { data: vendorProfile, error: profileError } = await db
    .from('vendor_profiles')
    .select('id, verification_status, onboarding_completed')
    .eq('user_id', userId)
    .maybeSingle();
  if (profileError) throw new Error('Vendor lookup failed');
  if (!vendorProfile) return null;
  const { data: store, error } = await db
    .from('stores')
    .select('id, name, slug, store_type, is_active, created_at')
    .eq('vendor_profile_id', vendorProfile.id)
    .order('created_at')
    .order('id')
    .limit(1)
    .maybeSingle();
  if (error) throw new Error('Store lookup failed');
  return { vendorProfile, store };
}

export async function onboardingState() {
  const user = await getAuthUser();
  const context = await vendorContext(user.id);
  if (context?.store) redirect('/dashboard');
  return context?.vendorProfile.onboarding_completed ? 'missing-store' : 'new';
}
// The dashboard header and page share this lookup within one server render.
export const requireVendorContext = cache(async () => {
  const user = await getAuthUser();
  const context = await vendorContext(user.id);
  if (!context?.store) redirect('/onboarding');
  return { ...context, store: context.store, user };
});
export async function requireStoreId() {
  return (await requireVendorContext()).store.id as string;
}
export async function getStoreIdForAction(): Promise<{ storeId: string } | { error: string }> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { error: 'Not authenticated.' };
  if (!canManageStore(user.app_metadata?.role)) return { error: 'Sign in with a vendor account.' };
  try {
    const context = await vendorContext(user.id);
    return context?.store ? { storeId: context.store.id } : { error: 'Store not found.' };
  } catch {
    return { error: 'Unable to load store. Try again.' };
  }
}
