# Shared web transport

Both Next.js apps consume this package. Keep it independent of other workspaces. The [main entry](src/index.ts) exposes transport and web helpers. Middleware uses the separate [`@ecomsaas/api-client/access` entry](src/access.ts). Keep private and guest hosts distinct and verify the app-specific audience before granting private access in portfolio mode.

- [createApiClient](src/create-api-client.ts) gets auth headers per request. Preserve the browser-generated multipart boundary for `FormData`, empty `204` responses, and `ApiError` status and details used by form and retry handlers.
- [Runtime settings](src/runtime.ts) separate the server API origin from browser settings. Keep the public allowlist explicit, escape serialized settings and use the configured public web origin for [auth redirects](src/auth-redirect.ts). Check both apps' callbacks against [the auth guide](../../docs/SUPABASE_AUTH.md).
- [Image policy](src/catalog-image.ts) applies to old cart entries too. Only bundled artwork goes through the optimizer. External images require approved HTTPS origins. A blocked primary must not silently select a different image.
- [newestPage](src/pagination.ts) expects an already scoped query. Preserve its stable ordering and extra row for `hasMore`.

No package test script exists. Run `pnpm --filter @ecomsaas/api-client build` and `node --test scripts/ops/tests/auth-redirect.test.mjs scripts/ops/tests/portfolio-access.test.mjs`. Test the [storefront](../../clients/storefront/AGENTS.md) and [vendor](../../clients/vendor/AGENTS.md) callers affected by the change.
