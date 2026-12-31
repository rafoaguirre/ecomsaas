# Catalog reads, edits and uploads

Follow the [API guide](../../AGENTS.md). Start with [ProductsService](products.service.ts) and the [product repository](repositories/supabase-product.repository.ts).

- Scope shopper queries to active products in active stores before counting or paging. Use `catalog_products_v1` for public listing and detail, and retain both active checks in the checkout batch lookup. Owner edits still need hidden rows. Preserve a stable ID tie-breaker for paged reads.
- `updateCatalog` sends just the changed keys and matching originals to `edit_catalog_product`. Keep an unchanged inventory out of the patch. When edited, compare the full original count, tracking flag and threshold under lock. Keep zero distinct from an absent compare-at price. Map product conflicts using the code returned by this RPC (`40001`). Store settings use `PT409` instead. Coordinate [vendor edits](../../../../clients/vendor/AGENTS.md), validation and [SQL](../../../../supabase/AGENTS.md).

## Image changes

[ProductBody](product-body.ts) accepts JSON or a bounded multipart product and image. Preserve authentication before upload parsing and ownership checks before encoding or storage. Keep signature, type, size and animation checks in [the encoder](product-image.ts). Publish only re-encoded WebP through an approved [public read origin](../../../../docs/PORTAINER_DEPLOYMENT.md#product-image-storage).

[Image edits](product-images.ts) verify the gallery digest and compare the original gallery at write time. Keep unrelated legacy entries. Discard only the new upload on definite rejection, including pre-insert check failures. A lost write response may mean the database committed. Never delete the prior artwork during that cleanup.

Run `pnpm --filter @ecomsaas/api test src/products`, `pnpm --filter @ecomsaas/api test:e2e products product-images` and `node --test test/db/catalog-integrity.test.mjs` for the affected paths.
