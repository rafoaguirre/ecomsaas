# Vendor dashboard

This private Next.js App Router app reads seller data through session-scoped Supabase queries and sends commerce mutations to the [API](../../backends/api/AGENTS.md) via [serverApi](src/lib/server-api-client.ts). Keep the private audience check in [middleware](src/middleware.ts).

## Follow seller context

- [auth.ts](src/lib/auth.ts) verifies the user and role and selects the first owned store by creation time and ID. Use `requireVendorContext` or `requireStoreId` in pages and `getStoreIdForAction` in dashboard actions. Recheck ownership in the API. A submitted ID is insufficient.
- Preserve the [onboarding action](src/app/onboarding/actions.ts) for the first store. Distinguish a missing store from a failed lookup. Scope product and order queries before calling `newestPage`. [Packing slips](src/lib/order-query.ts) have their own smaller projection.
- Revenue comes from `vendor_paid_revenue` in [the dashboard](src/app/dashboard/page.tsx). Keep inclusive UTC ranges and currencies separate. Preserve the string minor units until conversion to bigint for display.

## Editing without losing work

- [Product actions](src/app/dashboard/products/actions.ts) share a form for creation and edits. Preserve price checks, the original inventory snapshot and image version. Omit unchanged stock. Coordinate uploads and conflicts with [products](../../backends/api/src/products/AGENTS.md).
- [Settings actions](src/app/dashboard/settings/actions.ts) compare the reviewed store and send only changed fields with their baselines. Keep full address publication opt-in. Preserve drafts on failure and surface conflicts for review before retrying.
- Use domain `vendorTransitions` for fulfillment actions. Preserve tracking and carrier on a rejected update. Keep payment status separate from shipping progress. Revalidate affected routes after successful writes.

Run `pnpm --filter @ecomsaas/vendor test`. For form or navigation changes, build both clients and run `node --test test/browser/*.test.mjs`. Check [database tests](../../supabase/AGENTS.md) for access, revenue and conflict behavior.
