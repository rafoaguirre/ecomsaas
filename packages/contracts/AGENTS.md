# API wire types

Export DTOs through the area barrel and `src/dtos/index.ts`. Keep parsing in validation and seller-only fields out of guest projections. `MoneyDTO` carries string minor units.

- Treat `conflictOrderId` as a review link only. Never substitute it for `orderId`.
- Omitting `lowStockThreshold` preserves it. Sending `null` clears it. Preserve zero.

No local test script exists. Test affected API routes and type-check consumers. For storefront run `pnpm --filter '@ecomsaas/storefront^...' build` then `pnpm --filter @ecomsaas/storefront type-check`.
