import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { webAudience } from '../../../packages/api-client/src/access.ts';

test('only a signed, current application-specific Access assertion grants private access', async (t) => {
  const issuer = 'https://fixture.cloudflareaccess.com';
  const privateSite = 'shop.example.test';
  const vendor = 'vendor.example.test';
  const demo = 'demo.example.test';
  const aud = 'a'.repeat(64);
  const now = Math.floor(Date.now() / 1000);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  function identity(claims = {}) {
    const body =
      encode({ alg: 'RS256', kid: 'test' }) +
      '.' +
      encode({ iat: now, exp: now + 60, aud: [aud], iss: issuer, ...claims });
    return body + '.' + sign('sha256', Buffer.from(body), privateKey).toString('base64url');
  }
  const fetcher = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs');
    return Response.json({
      keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }],
    });
  });
  const check = (host, token = '', client = 'storefront') =>
    webAudience(
      new Headers({
        host,
        'cf-access-jwt-assertion': token,
        'x-forwarded-host': privateSite,
        'cf-access-authenticated-user-email': 'ignored@example.test',
      }),
      client
    );
  const original = process.env;
  process.env = {
    ...original,
    WEB_RUNTIME: 'test',
    WEB_SITE_URL: 'https://' + privateSite,
    WEB_VENDOR_URL: 'https://' + vendor,
    WEB_STOREFRONT_URL: 'https://' + privateSite,
    CF_ACCESS_TEAM_URL: issuer,
    WEB_ACCESS_AUD: aud,
  };
  t.after(() => {
    process.env = original;
  });
  delete process.env.PUBLIC_STOREFRONT_ORIGIN;
  delete process.env.STOREFRONT_MODE;
  assert.equal(await check(privateSite), 'private');
  assert.equal(await check(demo), 'deny');
  process.env.STOREFRONT_MODE = 'portfolio';
  assert.equal(await check(privateSite), 'deny');
  process.env.PUBLIC_STOREFRONT_ORIGIN = 'https://' + demo;
  assert.equal(await check(demo, identity()), 'public');
  assert.equal(await check(privateSite), 'deny');
  assert.equal(await check('other.example.test', identity()), 'deny');
  assert.equal(await check(privateSite, 'untrusted'), 'deny');
  assert.equal(await check(privateSite, identity({ aud: ['wrong'] })), 'deny');
  assert.equal(await check(privateSite, identity({ exp: now - 1 })), 'deny');
  assert.equal(await check(privateSite, identity({ iss: 'https://other.example.test' })), 'deny');
  assert.equal(await check(privateSite, identity()), 'private');
  process.env.WEB_SITE_URL = 'https://' + vendor;
  process.env.WEB_ACCESS_AUD = 'b'.repeat(64);
  assert.equal(await check(vendor, identity(), 'vendor'), 'deny');
  assert.equal(await check(demo, identity(), 'vendor'), 'deny');
  assert.equal(
    await check(vendor, identity({ aud: [process.env.WEB_ACCESS_AUD] }), 'vendor'),
    'private'
  );
  assert.equal(fetcher.mock.callCount(), 1);
  process.env.PUBLIC_STOREFRONT_ORIGIN = process.env.WEB_SITE_URL;
  assert.equal(await check(vendor), 'deny');
});
