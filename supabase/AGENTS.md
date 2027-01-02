# Schema and access

- Find the latest RPC or policy and its callers. Add a forward migration with a unique 14-digit prefix and snake_case suffix. Preserve earlier migrations, upgrade fixtures, legacy and v2 notification claims and readiness probes for rollback.
- Test buyer and seller isolation. Pin definer search paths, qualify objects and restrict grants. Keep stock and order writes atomic. Store settings conflicts use `PT409` over PostgREST.
- Align new requirements with `backend-readiness.ts` and `release_portainer.py`. Keep demo imports manual and insert-only.

For migrations run `node --test test/db/*.test.mjs` plus the DB tools rehearsal.
