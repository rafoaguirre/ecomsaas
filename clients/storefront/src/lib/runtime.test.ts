import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publicSettings, runtimeValue } from '@ecomsaas/api-client';

beforeEach(() => {
  vi.stubEnv('WEB_RUNTIME', 'test');
  vi.stubEnv('WEB_SITE_URL', 'https://shop.example.test');
  vi.stubEnv('WEB_VENDOR_URL', 'https://vendor.example.test');
  vi.stubEnv('WEB_STOREFRONT_URL', 'https://shop.example.test');
  vi.stubEnv('WEB_STRIPE_PUBLISHABLE_KEY', 'pk_test_fixture');
  vi.stubEnv('WEB_SUPABASE_URL', 'https://auth.example.test');
  vi.stubEnv('WEB_SUPABASE_ANON_KEY', 'sb_publishable_fixture');
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', 'https://assets.example.test');
  for (const key of [
    'INTERNAL_API_URL',
    'STRIPE_SECRET_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'CLOUDFLARE_TUNNEL_TOKEN',
    'NEXT_PUBLIC_API_URL',
    'WEB_EXTRA',
  ])
    vi.stubEnv(key, 'hidden');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('publishes a per-client allowlist and changes settings without recompiling', () => {
  const shop = publicSettings();
  expect(shop).not.toContain('hidden');
  expect(shop).toContain('pk_test_fixture');
  expect(JSON.parse(shop).IMAGE_ORIGINS).toEqual(['https://assets.example.test']);
  vi.stubEnv('WEB_VENDOR_URL', 'https://seller.example.test');
  expect(publicSettings()).toContain('https://seller.example.test');
  vi.stubGlobal('document', { getElementById: () => ({ textContent: shop }) });
  expect(runtimeValue('VENDOR_URL')).toBe('https://vendor.example.test');
});

it('never serializes credentials or unvalidated tokens in the image configuration', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', 'https://assets.example.test,https://hidden@private.test');
  const page = publicSettings();
  expect(JSON.parse(page).IMAGE_ORIGINS).toEqual([]);
  expect(page).not.toContain('hidden');
  expect(page).not.toContain('private.test');
});

it.each([
  ['WEB_STRIPE_PUBLISHABLE_KEY', 'sk_test_fixture'],
  ['WEB_STRIPE_PUBLISHABLE_KEY', 'pk_live_fixture'],
  ['WEB_SUPABASE_ANON_KEY', 'sb_secret_fixture'],
  ['WEB_SUPABASE_ANON_KEY', ''],
  ['WEB_SITE_URL', 'http://shop.example.test'],
  ['WEB_VENDOR_URL', 'https://user:pw@example.test'],
  ['WEB_VENDOR_URL', 'https://example.test/</script>'],
])('rejects unsafe or missing %s without echoing its value', (name, value) => {
  vi.stubEnv(name, value);
  expect(() => publicSettings()).toThrow(/^Invalid public setting [A-Z_]+$/);
});

it('accepts legacy anon keys but rejects service-role tokens', () => {
  for (const role of ['anon', 'service_role']) {
    const parts = [JSON.stringify({ alg: 'HS256' }), JSON.stringify({ role }), 'a'.repeat(32)];
    vi.stubEnv(
      'WEB_SUPABASE_ANON_KEY',
      parts.map((p) => Buffer.from(p).toString('base64url')).join('.')
    );
    if (role === 'anon') expect(publicSettings()).toContain('SUPABASE_ANON_KEY');
    else expect(() => publicSettings()).toThrow('Invalid public setting');
  }
});
