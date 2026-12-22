// Only carry identifiers across navigation. Neither is evidence of payment.
export function paymentReturn(params: URLSearchParams) {
  const clean = new URLSearchParams();
  const order = params.get('order');
  const intent = params.get('payment_intent');
  if (
    order &&
    params.getAll('order').length === 1 &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(order)
  )
    clean.set('order', order);
  if (params.has('order') && !clean.has('order')) return clean;
  if (
    intent &&
    params.getAll('payment_intent').length === 1 &&
    /^pi_[A-Za-z0-9]{1,128}$/.test(intent)
  )
    clean.set('payment_intent', intent);
  return clean;
}
