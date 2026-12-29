# Release the Portainer test stack

Use one isolated **Docker Standalone** stack for the API, worker, Redis, storefront, vendor dashboard and automatic test listener. Cloudflare Tunnel is opt-in. Supabase, Stripe test mode, email and durable media storage remain external. The existing [backend-only stack](../docker-compose.ecomsaas.local.yml) remains available. A Git pull updates source. An operator publishes or changes the running release explicitly.

The [demo catalog](PORTFOLIO_DEMO.md) remains a separate, operator-run import. Deployment never seeds a database. The [Stripe listener](PORTFOLIO_DEMO.md#stripe-test-listener) starts with the stack. Use a dedicated sandbox and stop prior listeners or competing destinations before switching.

## Prepare the host once

Use a trusted Linux host with a local Docker Engine 28+ on `/var/run/docker.sock`, BuildKit/buildx, Bash, Git, Python 3.12+ and GitHub CLI with repository and Actions read access. Use the same operator account for releases and rollback. Restrict Docker access to trusted operators. No application container needs the Docker socket. Keep Portainer, the registry and the Docker API private. Never run unreviewed pull request code on this host or attach the host to public CI.

Use a private HTTPS registry with push access for the builder and pull access configured for the target. Alternatively, on a trusted single-host test setup, use an existing registry bound exclusively to loopback with persistent storage. `localhost:5000` only works when the target Docker daemon can reach that registry on its own loopback. Keep previously verified digests available.

The new [Compose file](../docker-compose.portainer.yml) binds only to IPv4 loopback. Route distinct HTTPS origins through a trusted host proxy or tunnel.

| Origin     | Stack variable         | Default destination |
| ---------- | ---------------------- | ------------------- |
| API        | `API_HOST_PORT`        | `127.0.0.1:3000`    |
| Storefront | `STOREFRONT_HOST_PORT` | `127.0.0.1:3001`    |
| Vendor     | `VENDOR_HOST_PORT`     | `127.0.0.1:3002`    |

Keep host ports distinct. Only the storefront and vendor dashboard need HTTPS routes. The browser uses its storefront origin for a [narrow checkout proxy](../clients/storefront/src/app/api/v1/[...path]/route.ts) that forwards bearer-authenticated order lookup and checkout requests. It excludes webhook routes and strips cookies and Access headers. Vendor actions and server rendering also use `INTERNAL_API_URL=http://api:3000`. Keep the API host port private. The API checks database and Redis health inside its container.

Set `STOREFRONT_URL` and `VENDOR_URL` in the stack to distinct, lowercase HTTPS origins without paths, credentials, trailing slashes or default ports. Use a different origin for Supabase. Both clients read settings at runtime and Compose derives API CORS from the two web URLs. When domains change, update proxy routes, Supabase redirect allowlists, stack variables and any probe allowlist, then redeploy the containers and reload open tabs. Reuse the same image digests.

Prepare a separate Supabase test project. Use the [pinned workspace CLI](../README.md#database-setup) from the operator checkout. Apply migrations through `20261229000002` and confirm `select public.backend_ready_20261229();` returns true as the service role. Follow the [upgrade and rollback procedure](../infra/terraform/README.md#backend-upgrade-and-rollback) for existing data. Follow the [Supabase Auth runbook](SUPABASE_AUTH.md) to select a signing mode, allow both clients' email return URLs and update the installed Compose template before digest-only releases. The worker runs both queues and cron. Disable competing schedulers for the same database.

The [vendor inventory editor](PORTFOLIO_DEMO.md#manage-inventory) uses the existing catalog migration. Upgrade the API and vendor dashboard together. An older API rejects the new inventory comparison fields. Reload open editors and verify a stale save, a last-unit reservation and a hidden storefront link after the upgrade.

For upgrades, pause checkout and schedulers, drain the API and worker and back up the database before migrating. Check readiness, then roll out all four images from the same commit together. Checkout requires an `attemptId` and old clients must reload. Keep the schema on rollback and use a tested compatible release. Earlier reconciliation workers do not check the provider order reference. Keep automated reconciliation paused on those versions until an identity-aware worker is restored, and preserve any payment review holds. Exercise the new order email outbox only with test accounts and a test sender during rehearsal.

## Alternate private origins

Before upgrading, inventory any secondary HTTPS addresses used to reach the private apps. The default managed profile accepts only each configured site and the loopback probes. An unlisted private hostname will return 403. Keep the default template if nobody uses an alternate address.

For a private network proxy that preserves the incoming Host, use `--private-aliases` on the **private** profile. For example, run `./scripts/ops/release-portainer.sh compose --tunnel --private-aliases` if you also use the tunnel. Keep the same flags on publish, check, deploy and rollback. The first switch requires [replacing the template with its matching release](#upgrade-an-existing-test-deployment). The default profiles retain their original templates and fingerprints.

Set `STOREFRONT_PRIVATE_ORIGIN` or `VENDOR_PRIVATE_ORIGIN`, or both, in the stack. Each accepts one distinct, lowercase HTTPS DNS origin, including the exact non-default port when applicable. Omit paths, credentials, trailing slashes, wildcards and port 443. Only the corresponding web server receives the value as `WEB_PRIVATE_ORIGIN`. Keep the proxy private and the published ports on loopback. Host matching alone does not authenticate a visitor.

Verify each alternate login from the private network and confirm that the opposite application's address and unapproved hosts are denied by each server. Release probes and email redirects continue to use the canonical URLs. Do not add aliases to CORS, Auth redirects or public routes. Before [staging the guest profile](PUBLIC_PORTFOLIO.md), switch users to the Access-protected URLs and remove both alias settings and the flag. Portfolio mode rejects alternate hosts.

## Storefront image origins

Bundled `/catalog/*.webp` artwork needs no configuration. Before adopting this template, inventory existing product image sources and approve only the public HTTPS origins you trust. Enter a comma-separated list in the shared stack setting, for example `STOREFRONT_IMAGE_ORIGINS=https://images.example.test,https://assets.example.test:8443`. The list is public in the page settings and image policy. Keep credentials, private endpoints and signed URLs out of it.

Use exact lowercase DNS names, with a non-default port if needed. Omit trailing slashes, paths, query strings and wildcards. An empty, invalid or oversized list (over 2048 characters) disables external images. Other products and previously saved cart items still render with placeholders. The browser loads approved images directly without a referrer. The server optimizer handles bundled artwork only. Make sure public storage accepts direct browser requests and any redirect destination is also approved.

The extra optional setting changes the template fingerprint. The release command refuses to overwrite an older template. Save its images, receipt and settings before the [one-time template upgrade](#upgrade-an-existing-test-deployment). Afterward, changing the list requires recreating the API and both web clients with their existing digests and reloading open pages. Check a store, a product detail page and a saved cart. No rebuild, database migration or catalog import is needed.

## Product image storage

Uploads are optional and disabled by default. The editor remains usable for text, price and inventory edits without storage. No database migration or bucket provisioning runs on startup.

Use a dedicated bucket for public product artwork. Set `STORAGE_PROVIDER=s3` and `STORAGE_BUCKET` on the API for either provider. The same adapter signs writes and deletes.

| API setting                | Cloudflare R2 Standard                                                                               | AWS S3                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `STORAGE_REGION`           | `auto`                                                                                               | Bucket region, e.g. `ca-central-1`                                               |
| `STORAGE_ENDPOINT`         | Account S3 endpoint, e.g. `https://<account-id>.r2.cloudflarestorage.com`                            | Leave unset                                                                      |
| `STORAGE_FORCE_PATH_STYLE` | `true`                                                                                               | `false`                                                                          |
| API credentials            | [Object Read & Write](https://developers.cloudflare.com/r2/api/tokens/) token scoped to this bucket  | Prefer a workload role with `s3:PutObject` and `s3:DeleteObject` on `products/*` |
| Public reads               | [Custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/) with `r2.dev` disabled | HTTPS distribution backed by the private bucket                                  |

1. If using keys, set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` only on the API. Never put them in a web client or build. The R2 token grants access to the whole selected bucket. Keep unrelated files out. At the edge, allow public reads only for the `products/` object prefix under the configured read base. Keep listing and writes private.
2. Set `STORAGE_PUBLIC_BASE_URL` to the HTTPS read base, e.g. `https://images.example.test`. Add its exact origin to `STOREFRONT_IMAGE_ORIGINS` on the API and both web clients alongside any existing trusted origins. Keep the write endpoint, credentials, signed links, queries and fragments out of the read URL. An optional base path such as `/catalog` must map to the bucket root so `/catalog/products/<id>.webp` serves `products/<id>.webp`. Each path segment accepts letters, digits, hyphens and underscores.
3. Plan the [template upgrade](#upgrade-an-existing-test-deployment) for the API and both clients together. Allow a 5 MiB vendor form request for one 4 MiB image plus fields. Test [upload and display](PORTFOLIO_DEMO.md#manage-a-product-image) from the private apps. Confirm the saved public URL returns the WebP without credentials. A configured editor alone does not prove bucket permissions or read routing.

When switching providers, copy existing objects with their keys intact and keep the read base stable. Verify an existing product and saved cart before retiring the old origin.

Images are public assets. Removal and replacement preserve the previous object because saved carts or other records may reference it. The API tries to delete only the new upload if a store or slug lookup fails before insertion, validation fails, or an edit conflicts. If the database response is lost, the API keeps the upload because the write may have succeeded. This or a failed deletion can leave an unused object. Review references before any storage cleanup. Rollback retains the objects and uses the previous template and image digests.

## Optional Cloudflare Tunnel

The default template works behind an existing trusted HTTPS proxy. To use the [tunnel overlay](../docker-compose.tunnel.yml), create a dedicated remotely managed tunnel and configure [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) **before** publishing either hostname. Restrict both applications to invited testers. A tunnel alone can expose an application to the Internet.

| Stack value                    | Cloudflare published application service |
| ------------------------------ | ---------------------------------------- |
| Hostname from `STOREFRONT_URL` | `http://storefront:3001`                 |
| Hostname from `VENDOR_URL`     | `http://vendor:3002`                     |

Use these Docker service names even with different host ports. Preserve the public Host header. Do not route the API, Redis, management tools or registry. Keep default caching off for authenticated HTML, checkout and API responses. Verify the two login flows, email redirects and checkout under Access. Check from a signed-out browser that Access denies unauthenticated visitors.

Set `CLOUDFLARE_TUNNEL_TOKEN` only in restricted Portainer stack settings. Only the connector receives it. This [tunnel token](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/) permits running a connector. Keep account-wide API keys and DNS management credentials off the host. The dashboard owns DNS, routes and Access policies. A connector token cannot provision them. The connector joins only the two web applications on the edge network. Metrics bind inside the container.

Append `--tunnel` to **every** release command below for this profile, including publication, verification and rollback. To obtain one unexpanded Portainer editor file, run `./scripts/ops/release-portainer.sh compose --tunnel`. For a local Compose operator, use `-f docker-compose.portainer.yml -f docker-compose.tunnel.yml` together. Never run a second copy of the stack against the same database.

Tunnel automation requires a dedicated [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) with a Service Auth policy on the protected applications. Supply `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` and both exact approved origins (`STOREFRONT_URL`, `VENDOR_URL`) to the release operator process only. Keep those credentials out of Portainer, images and CI. Manual Portainer deployments require separate signed-out and authorized browser checks.

With `--tunnel`, `check`, `deploy` and `rollback` expect both apps to be private. Before an update and again during verification, the operator requests each root and login page, the vendor dashboard and storefront checkout without credentials. Protected routes must return the [standard Access login redirect](https://developers.cloudflare.com/pages/configuration/debugging-pages/) for that hostname. An application redirect, anonymous success, generic error or custom denial page fails verification. The operator never follows redirects. It then uses the token only on approved private origins to verify the login forms and storefront catalog. These probes sample routes. Review Access policies for the entire hostnames, including API paths.

To reuse the storefront for anonymous browsing, follow the [public demo runbook](PUBLIC_PORTFOLIO.md). The optional `--tunnel --public-storefront` profile adds runtime settings for a third hostname and dedicated anonymous probes. Both original applications stay private. Switching profiles requires a template change. The private-only templates remain unchanged.

## Health diagnostics

Budget all monitors sharing one client IP together. Each API instance allows
30 requests to `GET /health` per minute from that IP. A 15-second Docker interval
uses four. Stagger other checks and honor `Retry-After-strict` (seconds) on HTTP 429. A rejected request performs no dependency checks. Never add forwarded IP
headers to bypass a limit. The general strict limit remains 10 per minute
and checkout creation remains at five. Each route, client and policy has an
independent sliding window. Rejected retries do not extend an active block.

The API checks one database row with a header-only request and pings Redis concurrently.
Each check has a three-second deadline inside the five-second container probe.
Concurrent requests share the in-progress checks. The next request starts fresh
and HTTP responses carry `Cache-Control: no-store`.
The API logs changes between healthy, failed and timed-out checks using dependency
names only. The response still uses `ok`, `degraded` and optional Redis `disabled`.
This stack requires both dependencies to be healthy. If Docker reports failures,
compare probe timestamps with API transitions, HTTP status, restart count and
resource pressure. A missing transition can mean the request never reached the
controller. Check timeouts and rate limits before attributing a cause. Keep logs private.

The worker waits up to ten seconds for all enabled queue connections before
starting consumers and schedules or reporting `Worker ready`. If a connection
fails to become ready, it allows up to one second for cleanup and exits with
an error. Check Redis health, network access and matching credentials privately.
The cache, queue producers and consumers each report a fixed Redis error at
most once per minute per instance. Never paste raw connection errors into
support tickets. Readiness describes startup only. Check queue progress after
an interruption.

## Database operator access

Follow the [existing-project instructions](../README.md#upgrade-an-existing-project)
on a trusted operator machine. Prefer a private database password file. The
read-only check and the separately approved upgrade use a temporary, scoped
`PGPASSFILE` without a Keychain login. Keep these settings out of Portainer.
Neither stack updates nor health probes run migrations. The upgrade checks
history between individual writes. If a check fails, keep consumers paused
and reconcile any committed versions before approving a new plan.

## Checkout diagnostics

Use the [checkout troubleshooting guide](CHECKOUT_DIAGNOSTICS.md) to follow the private
request ID through payment, webhook, reconciliation and order email records. The API
and worker write structured records to standard output. No stack setting or external
exporter is required. Keep the public storefront restricted to simulation and
retain existing notification holds.

Run the [private operations check](OPERATIONS.md) from the worker console after
the upgrade. Confirm all three sources report counts, compare payment and
notification exceptions with the pre-release inventory and investigate unexpected
changes. An existing hold can legitimately return attention. Monitoring stays
off until an operator schedules collection. If using the [private collector](../infra/monitoring/README.md),
refresh its verified worker ID and image after every replacement or rollback.

## Order email holds

Before upgrading, pause the relay, schedulers and consumers. Back up PostgreSQL and
Redis and record failed-job counts privately. Existing failed deliveries start
with zero counted attempts. Expect eligible messages to be tried again once work
resumes. Keep deliberately parked events at `next_delivery = 'infinity'` and inspect
already queued copies separately. A relay hold alone cannot recall a queued job.

- The relay can claim an event three times, six minutes apart, even when dispatch fails.
  A separate limit of three delivery leases applies across all jobs for the same order
  message. A crash can consume a lease. A busy lease defers the job. A completed
  receipt suppresses duplicates.
- HTTP 400, 401, 403, 404 and 422 suspend order delivery on the first recorded
  failure. A 409 also suspends delivery unless Resend reports a concurrent request
  for the same key. Rate limits, concurrent requests and server errors can use the
  remaining attempts.
- A lost response, unreadable success body, missing or invalid message ID, or
  failure to save an accepted receipt stops the job and requests a database hold.
  If that write fails, a later relay can still reclaim the event. Review provider
  records before replay. Retries of the same order event reuse a key scoped to
  the project and channel. [Resend retains keys for 24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys).
  A replay after expiry or a change of project URL can send a duplicate.
- New email jobs request failed-job retention of seven days or 500 failures,
  whichever limit is reached first. BullMQ cleans up lazily on failures and can
  trim older failures in the same queue. Preserve evidence before rollout.
  Database receipts and unsent events remain. Automation queue settings stay unchanged.

For investigation, run this aggregate check privately with service access. Counts
include final attempts that may still be in flight.

```sql
select count(*) filter (where e.dispatch_attempts >= 3) as dispatch_limit,
       count(*) filter (where d.email_attempts >= 3) as lease_limit,
       count(*) filter (where d.email_suspended) as suspended,
       count(*) filter (where e.next_delivery = 'infinity') as parked
from public.order_email_outbox e
left join public.notification_deliveries d
  on d.channel = 'email.order-status-update'
 and d.idempotency_key = 'order-event-' || e.event_id
where d.status is distinct from 'sent';
```

A held event blocks later messages for that order. Check sender authorization,
recipient validity, provider acceptance and outstanding jobs before any replay.
Keep uncertain deliveries on hold. For a confirmed unsent message, correct the
cause and drain producers and consumers. With service access, lock the specific
event and matching delivery in one transaction. Recheck the key and status. For a
failed delivery reset only its `email_attempts` and `email_suspended`, then reset
that event's `dispatch_attempts` and schedule `next_delivery`. A lost dispatch can
have no delivery row. Escalate stale pending leases for reconciliation. Never
reset sent rows, bulk replay, flush Redis or clear manual holds during an upgrade.
Before resuming, separately hold later events and check for queued copies. A
successful receipt can immediately make the next event eligible for dispatch.
Verify that receipt before authorizing any further delivery. Keep the
migration on rollback. Older clients may report a held result as an invalid claim.

## Queue upgrade and rollback

The API, worker and infrastructure adapter use BullMQ 6 together. The protected dashboard uses Bull Board 8. The [guest storefront](PUBLIC_PORTFOLIO.md) shares this deployment. Follow these steps before its first BullMQ 6 rollout.

Before the first private upgrade from BullMQ 5, pause producers and scheduled tasks. Inspect the existing queue owners and repeatable jobs with the current version. The application schedules work through Croner or an external scheduler and adds ordinary jobs to Redis. If legacy repeatable jobs exist, stop the upgrade and follow the [BullMQ migration guide](https://docs.bullmq.io/guide/migrations/migrate-from-v5-to-v6) with their owner. Never remove a schedule, queue or volume as a shortcut.

Drain active work, record waiting and delayed counts and back up Redis alongside the normal release backups. Keep the same queue names, Redis database and volume. Roll producers and consumers together. Before resuming traffic, check queue progress, retries, application schedules and the authenticated dashboard if enabled. To roll back, pause new work again and restore the prior compatible images together. Check pending and delayed jobs before resuming schedules. Reconcile uncertain deliveries before replaying them.

The [API image test](../scripts/ops/fixtures/queue-smoke.mjs) checks dashboard authentication, Redis statistics, scheduling, duplicate suppression and retry. The [worker image test](../scripts/ops/fixtures/worker-smoke.mjs) verifies restart and delivery deduplication on an internal Docker network. In a separate disposable Redis rehearsal, BullMQ 6 consumed ordinary, delayed and retrying jobs queued by 5.73.5. The prior version also consumed ordinary and delayed work queued by 6.9.0. This rehearsal covered the application's job types, excluding legacy repeatable schedules and mixed-version operation under traffic.

## Upgrade an existing test deployment

Follow the [queue upgrade checks](#queue-upgrade-and-rollback) for the first BullMQ 6 release. Keep the prior template, settings, tag, image digests and receipt privately. Pause checkout, drain work, back up and check schema compatibility as above. Stop any old listener. Publish the new images and update the **same** stack in one operation with the new template, four digests, tag and runtime settings. Retain the stack name, Redis volume, database and loopback ports. Remove the old `STRIPE_WEBHOOK_SECRET` and `CORS_ORIGIN` variables. Use the matching publishable key and web URLs. The previous template and receipts cannot perform this first transition through the digest-only updater. For a failed transition, stop the new listener and restore the compatible previous template, images, settings and prior delivery path together. Remove obsolete connector containers explicitly when disabling a tunnel and revoke unused tokens. Never remove the Redis volume.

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

The build file needs only `REGISTRY` and `DOCKER_PLATFORM` (`linux/amd64` or `linux/arm64`). No application settings or credentials enter the client builds. Each standalone image is checked against two sets of disposable runtime settings.

```bash
source "$HOME/.config/ecomsaas/build.env"
./scripts/ops/release-portainer.sh publish
```

Publication verifies the commit against upstream main and its successful push CI. It builds from a Git archive, tests both backend entrypoints, tests each client login page and a static asset, and records the four published digests. A failed build or push can leave unused images. Use only a completed release with all four digests. Protect the private JSON receipts in `~/.local/share/ecomsaas-releases/` and back them up separately. A receipt contains identifiers and a template and platform fingerprint. Keep it off Git and out of public logs.

## First stack creation

1. In [Portainer](https://docs.portainer.io/user/docker/stacks/add) select **Stacks → Add stack → Web editor** or **Upload**. Use a dedicated test name. For the default private profile, supply `docker-compose.portainer.yml` unchanged. For other profiles, run `./scripts/ops/release-portainer.sh compose` with the same flags used for publication. Supply the resulting single template with unexpanded variables.
2. Enter `REGISTRY` and the five release values from the successful publication in Portainer. They are `ECOMSAAS_IMAGE_TAG`, `API_DIGEST`, `WORKER_DIGEST`, `STOREFRONT_DIGEST` and `VENDOR_DIGEST`. Each application runs by digest. The tag identifies the release.
3. Use [portainer.env.example](../portainer.env.example) as a server-side checklist. Set a unique Redis password of exactly 64 lowercase hex characters from a password manager or `openssl rand -hex 32`. Provide the matching Supabase URL and public key, service role, JWT mode (plus the JWT secret only for `hs256`), both web origins, `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` from the same sandbox. The CLI manages signing. Use `LOG_LEVEL=info`. Configure a test sender and HTTPS object storage if needed. Without a test sender, email delivery is simulated and marked complete. Only generated message IDs are logged. Configure the test sender before creating orders to verify real delivery. For [product image uploads](#product-image-storage), configure S3-compatible storage and an approved public read origin. Memory mode disables uploads.
4. Keep credentials in the restricted stack settings. Portainer and Docker administrators can inspect container environments. Never put the Portainer token in the stack or paste a rendered Compose configuration, receipt or real logs in a public issue. Review all values before clicking **Deploy the stack**. The first manual deployment bypasses CLI preflight checks. Both backends enforce test-only Stripe credentials at startup through the fixed REQUIRE_STRIPE_TEST_KEY setting in this template. Keep that setting enabled.

## Verify and update

Manual operators can inspect the stack directly and update the five release fields together after each publication. For automation, give a dedicated account the narrowest access that allows reading and updating this stack and inspecting its containers, images and worker logs. [Portainer tokens inherit user permissions](https://docs.portainer.io/api/access). Keep the token outside Git, the build settings, command history and all CI jobs. Use a trusted secret manager to inject `PORTAINER_API_KEY` into the operator process. Never enable shell tracing.

Set `PORTAINER_URL` to the private HTTPS origin without a trailing slash. Set `PORTAINER_ENDPOINT_ID`, `PORTAINER_STACK_ID` and `PORTAINER_STACK_NAME` to the chosen target. Set `PORTAINER_CA_FILE` to a trusted CA bundle when using a private CA. Requests verify TLS and reject redirects. Only a single-file, active editor or upload stack with readable variables and the matching template is eligible. Git-managed stacks retain their Git connection.

```bash
source "$HOME/.config/ecomsaas/build.env"
./scripts/ops/release-portainer.sh check
```

For subsequent releases, run the [linked migration preflight](../README.md#database-setup) separately and verify schema readiness first. The digest updater requires a running stack. For a drained, stopped stack use the [manual upgrade](#upgrade-an-existing-test-deployment) with the reviewed template and existing settings. Retain the previous images and receipt. Use only one operator at a time.

```bash
git pull --ff-only
git log -1 --oneline
./scripts/ops/release-portainer.sh deploy
```

For `deploy`, set the approved `SUPABASE_URL` and inject `SUPABASE_SERVICE_ROLE_KEY` from your secret manager into the operator process only. Both must match the selected stack. Keep credentials out of the build file and command history. The updater calls the service-only `backend_ready_20261229()` through PostgREST before publication and again before the stack update. A missing function or grant stops deployment. The updater never applies migrations. Standalone `publish`, `check` and `rollback` remain independent of this new probe. For manual upgrades run the same check before switching images. Verify [the buyer and vendor flows](PORTFOLIO_DEMO.md#check-store-edits-and-list-navigation) with synthetic accounts.

Before publishing, the updater checks the existing stack, test credentials, origins, receipt, live digests and container health. It rechecks main and the stack after publication. The updater compares each expected container's ID, restart count and start time before and after publishing. A restart, replacement or unhealthy sample stops the update. A stable historical restart count on the current release is allowed. These checks sample the stack at two points. Rollback remains available independently.

A successful check allows one update preserving unrelated variables. It waits for [asynchronous stack completion](https://docs.portainer.io/faqs/troubleshooting/stacks-deployments-and-updates/why-did-my-api-client-start-getting-409-errors-after-upgrading), two stable container samples, matching digests, healthy Redis, worker startup, listener health, optional tunnel readiness, API database and Redis health, both login forms and the storefront's rendered store count. The probes check availability. Confirm separately that the proxy serves this release. The client image smoke tests also check the public origin of authentication redirects. A proxy sign-in redirect can prevent these probes. Older worker startup messages may have rolled out of the log window. Inspect failures privately. Never retry a timed-out or conflicting update blindly.

## Recovery and M1 evidence

For an externally managed Compose project, use its original Compose deployment path. The Portainer rollback command below requires a managed stack. Preserve the runtime settings and Redis volume. Reject a target that fails to render the known store and product, even if the homepage returns HTTP 200.

Compose can briefly serve mixed versions. A concurrent writer can still race the final check. If the stack remains active and the schema, queues, template and platform are compatible, restore a known-good release with its previous tag.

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
bash scripts/ops/tests/smoke-stripe-test.sh
node --test scripts/ops/tests/portainer-compose.test.mjs
```

The publication simulation uses the committed archive and stubbed Docker and GitHub commands. Compose rendering needs Docker Compose v2. The CI job also exercises a disposable Redis volume and builds both client images using synthetic inputs without publishing. Review pinned base image updates periodically.
