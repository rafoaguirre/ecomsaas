# Release a five-service Portainer test stack

Use one isolated **Docker Standalone** stack for the API, worker, Redis, storefront and vendor dashboard. Supabase, Stripe test mode, email and durable media storage remain external. The existing [backend-only stack](../docker-compose.ecomsaas.local.yml) remains available. A Git pull updates source. An operator publishes or changes the running release explicitly.

For an isolated test catalog or hands-free sandbox webhooks, follow the [portfolio demo runbook](PORTFOLIO_DEMO.md). Both are optional. Run the listener as a separate Compose project on the same host to keep the release template and rollback procedure unchanged.

## Prepare the host once

Use a trusted Linux host with a local Docker Engine 28+ on `/var/run/docker.sock`, BuildKit/buildx, Bash, Git, Python 3.12+ and GitHub CLI with repository and Actions read access. Use the same operator account for releases and rollback. Restrict Docker access to trusted operators. No application container needs the Docker socket. Keep Portainer, the registry and the Docker API private. Never run unreviewed pull request code on this host or attach the host to public CI.

Use a private HTTPS registry with push access for the builder and pull access configured for the target. Alternatively, on a trusted single-host test setup, use an existing registry bound exclusively to loopback with persistent storage. `localhost:5000` only works when the target Docker daemon can reach that registry on its own loopback. Keep previously verified digests available.

The new [Compose file](../docker-compose.portainer.yml) binds only to IPv4 loopback. Route distinct HTTPS origins through a trusted host proxy or tunnel.

| Origin     | Stack variable         | Default destination |
| ---------- | ---------------------- | ------------------- |
| API        | `API_HOST_PORT`        | `127.0.0.1:3000`    |
| Storefront | `STOREFRONT_HOST_PORT` | `127.0.0.1:3001`    |
| Vendor     | `VENDOR_HOST_PORT`     | `127.0.0.1:3002`    |

Choose distinct, available TCP ports in the stack environment. For example, `VENDOR_HOST_PORT=4102` sends traffic from `127.0.0.1:4102` to the vendor container on port 3002. Update the host proxy target accordingly. The internal container ports stay fixed and Redis stays private. If a browser-facing HTTPS origin also changes, rebuild both clients with the new URLs and update CORS and Supabase redirects before testing.

Compose sets `INTERNAL_API_URL=http://api:3000` for both Next.js servers. The API joins the clients' default network and the private backend network. Redis and the worker stay on the backend network. Server-rendered catalog pages and vendor server actions use Docker DNS even when the host publishes a different port. Browsers and email redirects continue to use the public HTTPS origins. Outside Compose, leave `INTERNAL_API_URL` unset to use `NEXT_PUBLIC_API_URL`.

For existing installations, deploy the updated Compose template and client images together. Verify the marketplace shows a store count or an empty catalog. An HTTP 200 alone can also indicate a rendered error page.

A separate proxy container has its own loopback. Use a host-based proxy for this template. Check port availability and [Docker's loopback publishing requirements](https://docs.docker.com/engine/network/port-publishing/). Keep Redis unpublished. Allow only the intended testers and provider callbacks. Check that both apps, browsers and the release operator can reach their required origins.

Prepare a separate Supabase test project. Apply migrations through at least `20261213000001` and confirm `select public.backend_ready_20261213();` returns true as the service role. Follow the [upgrade and rollback procedure](../infra/terraform/README.md#backend-upgrade-and-rollback) for existing data. Follow the [Supabase Auth runbook](SUPABASE_AUTH.md) to select a signing mode, allow both clients' email return URLs and update the installed Compose template before digest-only releases. Register the Stripe **test** webhook at the API origin under `/api/v1/webhooks/stripe`. The worker runs both queues and cron. Disable competing schedulers for the same database.

For upgrades, pause checkout and schedulers, drain the API and worker and back up the database before migrating. Check readiness, then roll out all four images from the same commit together. Checkout requires an `attemptId` and old clients must reload. Keep the schema on rollback and use a tested compatible release. Exercise the new order email outbox only with test accounts and a test sender during rehearsal.

## First publication from an existing clone

Run these commands from a reviewed, clean checkout on `main`. Check the expected commit after pulling. Only source a private copy that you have edited and reviewed.

```bash
git switch main
git pull --ff-only
git log -1 --oneline
./scripts/ops/release-portainer.sh plan
umask 077
mkdir -p "$HOME/.config/ecomsaas"
cp -n portainer-build.env.example "$HOME/.config/ecomsaas/build.env"
```

Edit the external file before continuing. Use the target platform (`linux/amd64` or `linux/arm64`) and four distinct lowercase HTTPS origins without paths, trailing slashes or default ports. Use only browser-public Supabase and Stripe test publishable keys. [Build arguments may appear in image metadata](https://docs.docker.com/build/building/secrets/). Never put operator access, service role credentials, JWT secrets or private keys in build settings.

```bash
source "$HOME/.config/ecomsaas/build.env"
./scripts/ops/release-portainer.sh publish
```

Publication verifies the commit against upstream main and its successful push CI. It builds from a Git archive, tests both backend entrypoints, tests each client login page and a static asset, and records the four published digests. A failed build or push can leave unused images. Use only a completed release with all four digests. Protect the private JSON receipts in `~/.local/share/ecomsaas-releases/` and back them up separately. A receipt contains identifiers and a build configuration fingerprint. Keep it off Git and out of public logs.

## First stack creation

1. In [Portainer](https://docs.portainer.io/user/docker/stacks/add) select **Stacks → Add stack → Web editor** or **Upload**. Use a dedicated test name. Supply `docker-compose.portainer.yml` unchanged. The command `./scripts/ops/release-portainer.sh compose` prints the committed template with unexpanded variables.
2. Enter `REGISTRY` and the five release values from the successful publication in Portainer. They are `ECOMSAAS_IMAGE_TAG`, `API_DIGEST`, `WORKER_DIGEST`, `STOREFRONT_DIGEST` and `VENDOR_DIGEST`. Each application runs by digest. The tag identifies the release.
3. Use [portainer.env.example](../portainer.env.example) as a server-side checklist. Set a unique Redis password of exactly 64 lowercase hex characters from a password manager or `openssl rand -hex 32`. Provide the matching Supabase URL and public key, service role, JWT mode (plus the JWT secret only for `hs256`), Stripe test secret and webhook signing secret. Set `CORS_ORIGIN` to exactly the two HTTPS client origins separated by a comma. Use `LOG_LEVEL=info`. Configure a test sender and HTTPS object storage if needed. Without a test sender, email delivery is simulated and marked complete. Only generated message IDs are logged. Configure the test sender before creating orders to verify real delivery. Direct upload signing requires S3-compatible storage. Memory mode returns HTTP 501 for signing.
4. Keep credentials in the restricted stack settings. Portainer and Docker administrators can inspect container environments. Never put the Portainer token in the stack or paste a rendered Compose configuration, receipt or real logs in a public issue. Review all values before clicking **Deploy the stack**. The first manual deployment bypasses CLI preflight checks. Both backends enforce test-only Stripe credentials at startup through the fixed REQUIRE_STRIPE_TEST_KEY setting in this template. Keep that setting enabled.

## Verify and update

Manual operators can inspect the stack directly and update the five release fields together after each publication. For automation, give a dedicated account the narrowest access that allows reading and updating this stack and inspecting its containers, images and worker logs. [Portainer tokens inherit user permissions](https://docs.portainer.io/api/access). Keep the token outside Git, the build settings, command history and all CI jobs. Use a trusted secret manager to inject `PORTAINER_API_KEY` into the operator process. Never enable shell tracing.

Set `PORTAINER_URL` to the private HTTPS origin without a trailing slash. Set `PORTAINER_ENDPOINT_ID`, `PORTAINER_STACK_ID` and `PORTAINER_STACK_NAME` to the chosen target. Set `PORTAINER_CA_FILE` to a trusted CA bundle when using a private CA. Requests verify TLS and reject redirects. Only a single-file, active editor or upload stack with readable variables and the matching template is eligible. Git-managed stacks retain their Git connection.

```bash
source "$HOME/.config/ecomsaas/build.env"
./scripts/ops/release-portainer.sh check
```

For subsequent releases, check schema compatibility first. Retain the previous images and receipt. Use only one operator at a time.

```bash
git pull --ff-only
git log -1 --oneline
./scripts/ops/release-portainer.sh deploy
```

The updater checks the existing stack, test credentials, origins and receipt. It publishes images, rechecks main and the stack, then submits one update preserving unrelated variables. It waits for [asynchronous stack completion](https://docs.portainer.io/faqs/troubleshooting/stacks-deployments-and-updates/why-did-my-api-client-start-getting-409-errors-after-upgrading), two stable container samples, matching digests, healthy Redis, worker startup, API database and Redis health, both login forms and the storefront's rendered store count. The probes check availability. Confirm separately that the proxy serves this release. The client image smoke tests also check the public origin of authentication redirects. A proxy sign-in redirect can prevent these probes. Older worker startup messages may have rolled out of the log window. Inspect failures privately. Never retry a timed-out or conflicting update blindly.

## Recovery and M1 evidence

For an externally managed Compose project, use its original Compose deployment path. The Portainer rollback command below requires a managed stack. Preserve the runtime settings and Redis volume. Reject a target that fails to render the known store and product, even if the homepage returns HTTP 200.

Compose can briefly serve mixed versions. A concurrent writer can still race the final check. If the stack remains active and the schema, queues, template and public build settings are compatible, restore a known-good release with its previous tag.

```bash
./scripts/ops/release-portainer.sh rollback "$PREVIOUS_TAG"
```

Rollback reads the matching local receipt and restores all four digests even if the release tag already matches. For a failed or stopped stack, wait for all pending changes to finish, then restore all five release values manually. Preserve Redis data. Handle changes to configuration, database schema, queue ownership and template separately. The script never migrates data, changes DNS, prunes images or rolls back automatically.

Record the commit, schema, image identities and recovery results privately. Verify scheduled execution, authenticated checkout, test webhook delivery, vendor fulfillment and tracking. Rehearse backup and restore on disposable data. The [M1 rehearsal](M1_RELEASE_PROOF.md) records the selected recovery target, the catalog check and the deferred email work. Watch memory, Redis backlog and disk use with Portainer or `docker stats`. The stack has no fixed memory ceiling.

## Local regression checks

```bash
python3 -B -m unittest discover -s scripts/ops/tests -p 'test_*.py'
bash scripts/ops/tests/test-clients.sh
bash scripts/ops/tests/test-publish.sh
node --test scripts/ops/tests/portainer-compose.test.mjs
```

The publication simulation uses the committed archive and stubbed Docker and GitHub commands. Compose rendering needs Docker Compose v2. The CI job also exercises a disposable Redis volume and builds both client images using synthetic inputs without publishing. Review pinned base image updates periodically.
