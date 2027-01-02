# Catalog and uploads

- Use `catalog_products_v1` for public reads. Check active products and stores at checkout. Keep stable ID ordering and owner access to hidden rows.
- Send changes and originals to `edit_catalog_product`. Omit unchanged stock. Compare original quantity, tracking and threshold together under lock. Map `40001` to conflict.
- Authenticate before parsing uploads. Verify ownership before encoding. Publish validated WebP only to approved origins. Verify the gallery digest, then compare originals at write time. Delete only the new upload on definite rejection, including failed pre-insert checks. A lost response may mean success.

Check HTTP specs `products product-images` and `node --test test/db/catalog-integrity.test.mjs`.
