# Shared web transport

- Resolve auth per request. Let the browser set multipart boundaries. Preserve empty 204 responses and `ApiError` details.
- Keep internal origins server-side. Allowlist and escape public settings. Use the configured web origin for redirects. Check each private app's audience separately.
- Apply image policy to persisted carts too. Optimize bundled images only. Block unapproved origins without silently replacing the primary image.
- Scope queries before `newestPage`. Keep stable ordering and the extra row for `hasMore`.

No local test script exists. Build and test affected callers. For auth run `node --test scripts/ops/tests/auth-redirect.test.mjs scripts/ops/tests/portfolio-access.test.mjs`.
