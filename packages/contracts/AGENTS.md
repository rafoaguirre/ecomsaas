# API contracts

This package defines the public TypeScript shapes exchanged by the API and web apps. Its only workspace dependency is domain. Keep request parsing in [validation](../validation/AGENTS.md), behavior in application and serialization in the API mappers.

- Add plain interfaces or type unions under `src/dtos/<area>`. Follow `Create…Request`, `Update…Request`, `…Response` and `…Summary`. Re-export through the area barrel and [DTO index](src/dtos/index.ts). Shared errors, response and pagination types live in `src/common`. The public subpaths are `/dtos` and `/common`.
- [MoneyDTO](src/dtos/MoneyDTO.ts) carries minor units as a string. Check the actual mapper for dates, optional fields and public projections. Keep [guest catalog fields](src/dtos/PortfolioCatalog.ts) explicitly limited when expanding seller responses.
- Preserve distinctions clients branch on. [Checkout lookup](src/dtos/orders/CheckoutSession.ts) separates `conflictOrderId` from `orderId`. In [product edits](src/dtos/products/UpdateProductRequest.ts), an omitted threshold leaves it alone and `null` clears it. Test changes through the consuming flow.

Run `pnpm --filter @ecomsaas/contracts... build` to build domain declarations first. There is no package test script. Type-check the affected consumers, for example `pnpm --filter @ecomsaas/storefront type-check`, and run the [API suite](../../backends/api/AGENTS.md) that exercises the response.
