export type CartScope = { kind: 'unknown' } | { kind: 'guest' } | { kind: 'buyer'; id: string };
export const legacyCartKey = 'ecomsaas-cart';
export function cartKey(scope: CartScope) {
  if (scope.kind === 'guest') return 'ecomsaas-cart:v2:guest';
  if (scope.kind === 'buyer' && scope.id.trim()) return 'ecomsaas-cart:v2:user:' + scope.id;
  return null;
}
export function shopper(user: { id: string } | null, error: { name: string } | null): CartScope {
  if (error && error.name !== 'AuthSessionMissingError') return { kind: 'unknown' };
  return user ? { kind: 'buyer', id: user.id } : { kind: 'guest' };
}
