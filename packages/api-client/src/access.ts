declare const process: { env: Record<string, string | undefined> };
// Server entrypoint for both web applications. Never derive a trusted origin from forwarded headers.
import { createRemoteJWKSet, jwtVerify } from 'jose';

type RequestHeaders = Pick<Headers, 'get'>;
type Audience = 'private' | 'public' | 'deny';
const keys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function origin(value: string | undefined, allowPort = false) {
  if (!value?.startsWith('https://')) return;
  try {
    const { hostname, port, origin } = new URL(value);
    if (
      origin === value &&
      (!port || (allowPort && port !== '0')) &&
      hostname.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) &&
      !/\.(localhost|local|internal|home|lan|arpa|localdomain)$/.test(hostname)
    )
      return value;
  } catch {
    // An invalid origin grants no access.
  }
  return undefined;
}

export function privateOnly() {
  return (
    (process.env.STOREFRONT_MODE ?? 'private') === 'private' &&
    !process.env.PUBLIC_STOREFRONT_ORIGIN
  );
}

export async function webAudience(
  headers: RequestHeaders,
  app: 'storefront' | 'vendor'
): Promise<Audience> {
  const otherSite = app === 'vendor' ? process.env.WEB_STOREFRONT_URL : process.env.WEB_VENDOR_URL;
  if (privateOnly()) {
    if (process.env.WEB_RUNTIME !== 'test') return 'private';
    // An old public route must not become the full storefront on a private profile rollback.
    const host = headers.get('host');
    if (!host) return 'deny';
    const requested = 'https://' + host;
    if (requested === process.env.WEB_SITE_URL || /^127\.0\.0\.1:(3001|3002)$/.test(host))
      return 'private';
    // Only the private template can opt in. Never use this alias for Access or public routing.
    const alias = origin(process.env.WEB_PRIVATE_ORIGIN, true);
    return alias === requested && alias !== otherSite && alias !== process.env.WEB_SUPABASE_URL
      ? 'private'
      : 'deny';
  }
  const site = origin(process.env.WEB_SITE_URL);
  const peer = origin(otherSite);
  const demo = origin(process.env.PUBLIC_STOREFRONT_ORIGIN);
  const issuer = process.env.CF_ACCESS_TEAM_URL;
  const audience = process.env.WEB_ACCESS_AUD;
  if (
    process.env.STOREFRONT_MODE !== 'portfolio' ||
    !site ||
    !peer ||
    !demo ||
    new Set([site, peer, demo]).size !== 3 ||
    demo === process.env.WEB_SUPABASE_URL ||
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !audience ||
    !/^[a-f0-9]{64}$/.test(audience)
  )
    return 'deny';

  const host = 'https://' + headers.get('host');
  if (app === 'storefront' && host === demo) return 'public';
  const token = headers.get('cf-access-jwt-assertion');
  if (host !== site || !token) return 'deny';
  try {
    let jwks = keys.get(issuer);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), {
        timeoutDuration: 3500,
      });
      keys.set(issuer, jwks);
    }
    await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat'],
    });
    return 'private';
  } catch {
    return 'deny';
  }
}
