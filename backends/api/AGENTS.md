# NestJS API

- Load secrets before AppModule. Check schema before production or Cloud Run traffic. Preserve route throttles and private no-store responses.
- Verify bearer tokens and `app_metadata` roles. Use `OwnershipVerifier` for stores and orders. Sanitize validation errors.
- Compare changed fields under lock. Publish only reviewed addresses. Address edits check visibility. Test store conflicts with `pnpm test:db-cli`.
- Public street and postal fields require `showFullAddress === true`. Owners and buyer invoices retain full addresses. Demo shows locality only.
- Separate rejected from uncertain [writes](REPOSITORY_CONVENTIONS.md).

Run `pnpm --filter @ecomsaas/api test:e2e` with spec names.
