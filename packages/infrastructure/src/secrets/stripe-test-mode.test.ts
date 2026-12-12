import { describe, expect, it } from 'vitest';
import { enforceStripeTestMode } from './index';

describe('Stripe test stack', () => {
  const check = (key?: string) =>
    enforceStripeTestMode({ REQUIRE_STRIPE_TEST_KEY: 'true', STRIPE_SECRET_KEY: key });

  it.each([undefined, '', 'sk_live_fixture', 'rk_live_fixture', 'pk_test_fixture', 'sk_test_'])(
    'rejects missing or unsuitable credentials %#',
    (key) => {
      expect(() => check(key)).toThrow('This stack requires a Stripe test key');
    }
  );
  it('accepts standard and restricted test keys and leaves other deployments alone', () => {
    check('sk_test_fixture');
    check('rk_test_fixture');
    enforceStripeTestMode({});
  });
});
