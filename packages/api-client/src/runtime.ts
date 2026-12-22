declare const process: { env: Record<string, string | undefined> };
// Explicit allowlist shared by the two Next.js applications. No generic env serialization.
type PublicField =
  | 'SITE_URL'
  | 'VENDOR_URL'
  | 'STOREFRONT_URL'
  | 'SUPABASE_URL'
  | 'SUPABASE_ANON_KEY'
  | 'STRIPE_PUBLISHABLE_KEY';

function publicKey(value: string) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  try {
    const [header, payload, signature, extra] = value.split('.');
    const decode = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    // Legacy anon tokens. This prevents accidental publication; Supabase verifies signatures.
    return (
      !!header &&
      !!payload &&
      !!signature &&
      extra === undefined &&
      JSON.parse(decode(header)).alg === 'HS256' &&
      JSON.parse(decode(payload)).role === 'anon' &&
      decode(signature).length === 32
    );
  } catch {
    return false;
  }
}

function origin(value: string, local: boolean) {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === 'https:' ||
        (local &&
          url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

export function runtimeValue(field: PublicField): string | undefined {
  if (typeof document !== 'undefined') {
    const data = document.getElementById('ecomsaas-public-settings')?.textContent;
    if (!data) throw new Error('Missing runtime web settings');
    return JSON.parse(data)[field];
  }
  // Indexed reads prevent Next from replacing values when compiling bundles.
  const env = process.env;
  const managed = env.WEB_RUNTIME === 'test';
  const value = env['WEB_' + field] ?? (managed ? undefined : env['NEXT_PUBLIC_' + field]);
  if (!managed && !value) return undefined;
  if (
    !value ||
    !(field === 'SUPABASE_ANON_KEY'
      ? publicKey(value)
      : field === 'STRIPE_PUBLISHABLE_KEY'
        ? /^pk_test_[A-Za-z0-9_-]+$/.test(value)
        : origin(value, !managed))
  ) {
    throw new Error('Invalid public setting ' + field);
  }
  return value;
}

export function publicSettings() {
  const settings = {
    SITE_URL: runtimeValue('SITE_URL'),
    SUPABASE_URL: runtimeValue('SUPABASE_URL'),
    SUPABASE_ANON_KEY: runtimeValue('SUPABASE_ANON_KEY'),
    VENDOR_URL: runtimeValue('VENDOR_URL'),
    STRIPE_PUBLISHABLE_KEY: runtimeValue('STRIPE_PUBLISHABLE_KEY'),
  };
  return JSON.stringify(settings).replace(/</g, '\\u003c');
}

// Server requests only. The browser sends checkout requests to its own origin.
export function serverApiOrigin() {
  const env = process.env;
  return env.INTERNAL_API_URL || env['NEXT_PUBLIC_' + 'API_URL'] || 'http://localhost:3000';
}
