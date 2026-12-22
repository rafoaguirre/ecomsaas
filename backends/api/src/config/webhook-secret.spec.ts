import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import type { AppConfig } from './app-config';
import { StripePaymentGateway } from '../checkout/stripe-payment.gateway';
import { checkSigningFile } from './webhook-secret';

it('uses only the active test signing file and rejects stale signatures after rotation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stripe-fixture-'));
  try {
    const file = join(dir, 'signing');
    const env = {
      STRIPE_WEBHOOK_SECRET_FILE: file,
      REQUIRE_STRIPE_TEST_KEY: 'true',
      SECRETS_PROVIDER: 'env',
      STRIPE_SECRET_KEY: 'sk_test_fixture',
    };
    expect(checkSigningFile({})).toBe(false);
    expect(() => checkSigningFile(env)).toThrow('unavailable');
    writeFileSync(file, 'invalid');
    expect(() => checkSigningFile(env)).toThrow('Invalid test signing secret');
    writeFileSync(file, 'whsec_fixture');
    expect(() => checkSigningFile({ ...env, REQUIRE_STRIPE_TEST_KEY: 'false' })).toThrow(
      'single signing source'
    );
    expect(() => checkSigningFile({ ...env, STRIPE_WEBHOOK_SECRET: 'old' })).toThrow(
      'single signing source'
    );
    expect(checkSigningFile(env)).toBe(true);
    const gateway = new StripePaymentGateway(new ConfigService<AppConfig, true>(env));
    const payload = JSON.stringify({
      id: 'evt_fixture',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_fixture',
          amount: 100,
          amount_received: 100,
          currency: 'cad',
          metadata: { orderId: 'ord_fixture' },
        },
      },
    });
    const t = Math.floor(Date.now() / 1000);
    function deliver(secret: string) {
      const sig = createHmac('sha256', secret)
        .update(t + '.' + payload)
        .digest('hex');
      return gateway.parseWebhookEvent(Buffer.from(payload), 't=' + t + ',v1=' + sig);
    }
    expect(deliver('whsec_fixture')).toBeDefined();
    writeFileSync(file, 'whsec_updated');
    expect(() => deliver('whsec_fixture')).toThrow();
    expect(deliver('whsec_updated')).toBeDefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
