import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '../middleware';
vi.mock('./supabase/middleware', () => ({
  updateSession: async () => new Response(null, { status: 200 }),
}));
import { paymentReturn } from './payment-return';

it('keeps only the order and intent IDs, never a payment secret or a claimed outcome', () => {
  const order = '00000000-0000-4000-a000-000000000001';
  const params = new URLSearchParams({
    order,
    payment_intent: 'pi_fixture',
    payment_intent_client_secret: 'example',
    redirect_status: 'succeeded',
    other: 'untrusted',
  });
  expect(Object.fromEntries(paymentReturn(params))).toEqual({
    order,
    payment_intent: 'pi_fixture',
  });
  params.append('payment_intent', 'pi_second');
  expect(paymentReturn(params).has('payment_intent')).toBe(false);
  params.set('payment_intent', 'pi_fixture');
  params.set('order', 'invalid');
  expect(paymentReturn(params).toString()).toBe('');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it('strips the provider query before rendering without redirecting clean returns again', async () => {
  const base = 'https://shop.example.test';
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', base);
  const path =
    '/checkout/confirmation?order=00000000-0000-4000-a000-000000000001&payment_intent=pi_fixture';
  const response = await middleware(
    new NextRequest(
      'http://internal.example.test' +
        path +
        '&payment_intent_client_secret=example&redirect_status=succeeded'
    )
  );
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(base + path);
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const clean = await middleware(new NextRequest(base + path));
  expect(clean.status).toBe(200);
  expect(clean.headers.get('referrer-policy')).toBe('no-referrer');
  expect(clean.headers.get('cache-control')).toBe('private, no-store');
});
