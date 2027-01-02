# NestJS API

- Load secrets before importing AppModule. Check schema readiness before serving production or Cloud Run traffic. Preserve route-specific throttles and private no-store responses.
- Verify bearer tokens. Read roles from `app_metadata`. Use `OwnershipVerifier` for stores and orders. Sanitize validation errors.
- Store edits compare changed fields under lock. Publishing checks the reviewed address. Address edits check visibility. Expose street details only with `showFullAddress`. Guests see locality only.
- In [repositories](REPOSITORY_CONVENTIONS.md), distinguish rejection from uncertain writes.

For HTTP changes run `pnpm --filter @ecomsaas/api test:e2e` with relevant spec names.
