# Deployment and monitoring

Use this guide for infrastructure, root Compose files, delivery workflows and the corresponding [operator scripts](../scripts/ops). For database upgrades also read [database tools](../tools/db/AGENTS.md).

## Identify the deployment first

- [Terraform](terraform/README.md) has separate `gcp` and `gcp-scale` compositions. Demo runs scheduled work in the API without Redis or a worker VM. CI owns demo image updates. Scale uses Redis and a persistent worker, with Terraform owning image rollout. Check both callers when changing shared modules. Keep bootstrap, deployer and runtime permissions separate.
- [Portainer](../docs/PORTAINER_DEPLOYMENT.md) runs both web clients, the API, Redis, a worker and a test Stripe listener. Preserve the separate [backend-only stack](../docker-compose.ecomsaas.local.yml). Keep published app ports on loopback, private API origins server-side, Redis authenticated and isolated from web clients, and real credentials out of builds. The tunnel is optional. [Guest publication](../docs/PUBLIC_PORTFOLIO.md) requires staging and approval. Keep both private hosts behind Access and [alternate origins](../docs/PORTAINER_DEPLOYMENT.md#alternate-private-origins) confined to private mode.
- [Release tooling](../scripts/ops/release_portainer.py) uses the verified Git archive and image digests. Keep Portainer updates operator-initiated and access outside CI. Apply [required migrations](../README.md#backend-compatibility) before the matching API and worker, then update the clients. Check for restarts before upgrading. Verify actual serving traffic and digests after rollout or rollback. For queue or schema changes, follow [drain and rollback instructions](../docs/PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) and [database checks](../supabase/AGENTS.md).
- [Monitoring](monitoring/README.md) is private and opt-in. Keep failed collection, unavailable sources and valid zero counts distinct. Local tests cannot establish hosted alert delivery.

## Validate without deploying

After `pnpm build` run `node --test scripts/ops/tests/*.test.mjs infra/tests/*.test.mjs` with Docker Compose v2 and Terraform on PATH. Use `python3 -B -m unittest discover -s scripts/ops/tests -p 'test_*.py'` for operator scripts. For Terraform, mirror [infra lint](../.github/workflows/infra-lint.yml) in each affected layer.

For queue or image changes, follow [CI image checks](../.github/workflows/ci.yml) with [smoke-image.sh](../scripts/ops/smoke-image.sh). Exercise the default command on isolated networks for the [cloud API](docker/api.Dockerfile), [Portainer API](../backends/api/Dockerfile) and [worker](../backends/worker/Dockerfile). Check the [standalone client build](docker/clients.Dockerfile) separately for web changes.
