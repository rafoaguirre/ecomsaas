import assert from 'node:assert/strict';
import test from 'node:test';
import { authRedirect } from '../../../packages/api-client/src/auth-redirect.ts';

test('auth redirects retain public origin and internal destinations', () => {
  const site = 'https://shop.example.test';
  assert.equal(
    authRedirect(site, '/reset-password?from=email').href,
    site + '/reset-password?from=email'
  );
  for (const path of [
    '//other.example.test',
    'https://other.example.test',
    '/\\other.example.test',
    '/\t/other.example.test',
    'relative',
  ]) {
    assert.equal(authRedirect(site, path).href, site + '/');
  }
});
