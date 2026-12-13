import { UserRole } from './enums';

export const vendorRoles = [UserRole.Vendor, UserRole.Admin] as const;
export const checkoutRoles = [UserRole.Customer, UserRole.Buyer, UserRole.Admin] as const;

// Preserve the existing customer fallback for missing or malformed application roles.
export function accountRole(role: unknown): UserRole {
  return Object.values(UserRole).find((value) => value === role) ?? UserRole.Customer;
}

export function canManageStore(role: unknown) {
  return vendorRoles.some((value) => value === role);
}

export function canCheckout(role: unknown) {
  const assigned = accountRole(role);
  return checkoutRoles.some((value) => value === assigned);
}
