import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { webAudience } from '../../../packages/api-client/src/access.ts';

test('managed private logins accept only their exact, explicitly configured private origin', async (t) => {
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  for (const app of ['storefront', 'vendor']) {
    const site = app + '.example.test';
    const peer = 'other.example.test';
    const alias = 'private.example.test:' + (app === 'vendor' ? '4102' : '4101');
    process.env = {
      WEB_RUNTIME: 'test',
      WEB_SITE_URL: 'https://' + site,
      WEB_SUPABASE_URL: 'https://db.example.test',
      [app === 'vendor' ? 'WEB_STOREFRONT_URL' : 'WEB_VENDOR_URL']: 'https://' + peer,
    };
    const check = (host) => webAudience(new Headers({ host, 'x-forwarded-host': alias }), app);
    assert.equal(await check(site), 'private');
    assert.equal(await check(alias), 'deny');
    process.env.WEB_PRIVATE_ORIGIN = 'https://' + alias;
    assert.equal(await check(alias), 'private');
    for (const host of [
      'private.example.test',
      'private.example.test:4103',
      peer,
      'demo.example.test',
    ])
      assert.equal(await check(host), 'deny');
    for (const host of [
      peer,
      'db.example.test',
      '*.example.test',
      'user@' + alias,
      alias + '/',
      alias + '?x',
      alias + '#x',
      'private.example.test:0',
      'private.example.test:443',
      'private.example.test:04101',
      'private.example.test:65536',
      '127.0.0.1:4101',
      'bad..example.test',
    ]) {
      process.env.WEB_PRIVATE_ORIGIN = 'https://' + host;
      assert.equal(await check(host), 'deny', host);
    }
    process.env.WEB_PRIVATE_ORIGIN = 'http://' + alias;
    assert.equal(await check(alias), 'deny');
    process.env.WEB_PRIVATE_ORIGIN = 'https://' + alias;
    process.env.PUBLIC_STOREFRONT_ORIGIN = 'https://demo.example.test';
    assert.equal(await check(alias), 'deny');
  }
});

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
    WEB_PRIVATE_ORIGIN: 'https://private.example.test:4101',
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
  assert.equal(await check('private.example.test:4101'), 'deny');
  assert.equal(await check('private.example.test:4101', identity()), 'deny');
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
  assert.equal(await check('private.example.test:4101', '', 'vendor'), 'deny');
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
