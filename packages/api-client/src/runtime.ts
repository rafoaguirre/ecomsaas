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

function browserSettings() {
  const data = document.getElementById('ecomsaas-public-settings')?.textContent;
  if (!data) throw new Error('Missing runtime web settings');
  return JSON.parse(data) as Partial<Record<PublicField, string>> & { IMAGE_ORIGINS?: string[] };
}

// This list also enters the browser's img-src policy. Only publish canonical,
// exact HTTPS origins. A malformed list leaves the bundled catalog available.
export function imageOrigins(): string[] {
  if (typeof document !== 'undefined') return browserSettings().IMAGE_ORIGINS ?? [];
  const input = process.env.STOREFRONT_IMAGE_ORIGINS?.trim();
  if (!input || input.length > 2048) return [];
  const origins = new Set(input.split(',').map((value) => value.trim()));
  for (const value of origins) {
    if (!origin(value, false)) return [];
    const { hostname, port } = new URL(value);
    if (
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) ||
      /\.(?:localhost|local|internal|home|lan|arpa|localdomain)$/.test(hostname) ||
      port === '0'
    )
      return [];
  }
  return [...origins];
}

export function runtimeValue(field: PublicField): string | undefined {
  if (typeof document !== 'undefined') return browserSettings()[field];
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
    IMAGE_ORIGINS: imageOrigins(),
  };
  return JSON.stringify(settings).replace(/</g, '\\u003c');
}

// Server requests only. The browser sends checkout requests to its own origin.
export function serverApiOrigin() {
  const env = process.env;
  return env.INTERNAL_API_URL || env['NEXT_PUBLIC_' + 'API_URL'] || 'http://localhost:3000';
}
