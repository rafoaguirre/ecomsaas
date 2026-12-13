import { describe, it, expect } from 'vitest';
import { loginDestination, emailSite } from '@ecomsaas/api-client';
describe('auth destinations', () => {
  it('accepts only browser origins', () => {
    expect(emailSite('https://shop.example.test/')).toBe('https://shop.example.test');
    for (const origin of [
      undefined,
      '',
      'http://example.test',
      'http://localhost:3000',
      'https://web.test/path',
      'https://api.test',
      'https://user@web.test',
    ])
      expect(() => emailSite(origin, 'https://api.test')).toThrow();
  });
  it('returns a shopper only to supported pages', () => {
    for (const next of ['/orders', '/checkout']) {
      expect(loginDestination(next, 'Customer')).toBe(next);
      expect(loginDestination(next, 'Vendor')).toBe('/');
    }
    for (const next of ['/checkout?payment_intent=invalid', '//example.test', '/login', null])
      expect(loginDestination(next, 'Customer')).toBe('/');
  });
});
