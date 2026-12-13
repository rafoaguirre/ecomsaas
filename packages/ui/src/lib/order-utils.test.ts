import { expect, it } from 'vitest';
import { paymentLabel, invoiceMessage } from './order-utils';

it.each([
  ['PENDING', 'Payment pending'],
  ['INITIATED', 'Payment initiated'],
  ['PROCESSING', 'Payment processing'],
  ['PAID', 'Paid'],
  ['PARTIALLY_PAID', 'Partially paid'],
  ['REVIEW_REQUIRED', 'Payment needs review'],
  ['FAILED', 'Payment failed'],
  ['REFUNDED', 'Refunded'],
  ['PARTIALLY_REFUNDED', 'Partially refunded'],
  ['CANCELLED', 'Payment cancelled'],
])('labels %s independently of fulfillment', (status, label) =>
  expect(paymentLabel(status)).toBe(label)
);

it.each([null, undefined, '', 'FUTURE', 'constructor', '__proto__'])(
  'handles unavailable status %s',
  (status) => expect(paymentLabel(status)).toBe('Payment status unavailable')
);
it('reserves the purchase acknowledgement for a confirmed payment', () => {
  expect(invoiceMessage('PAID')).toContain('Thank you');
  for (const status of ['FAILED', 'PENDING', 'PROCESSING', 'INITIATED', null])
    expect(invoiceMessage(status)).toContain('Payment has not been confirmed');
  for (const status of [
    'PARTIALLY_PAID',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
    'REVIEW_REQUIRED',
    'CANCELLED',
  ])
    expect(invoiceMessage(status)).not.toMatch(/Thank you/);
});
