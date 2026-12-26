# Terraform — EcomSaaS

Two compositions share infrastructure modules. The demo's Cloud Run module gives CI ownership of the image field. The scale module keeps Terraform ownership of image rollouts.

## First demo deployment

Use `gcp/` for one test backend in a dedicated, billing-enabled GCP project. The built-in Cloud Run URL works without a domain, DNS or a Cloudflare account. Run both web clients locally. Leave `GCP_DEMO_AUTO_DEPLOY` unset and use isolated test data. For an existing environment, follow the [upgrade procedure](#backend-upgrade-and-rollback) before changing anything.

1. Set up the project, [budget alerts](#billing-guardrail-gcp), Supabase test project, Stripe test account and an Infisical machine identity with read access to the `demo` environment at `/`. Use the [pinned Supabase CLI](../../README.md#database-setup) against the intended project to review and apply all pending migrations through `20261226000002`. As `service_role`, verify that `select public.backend_ready_20261226();` returns `true`.
2. In Infisical, set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Follow the [Supabase Auth runbook](../../docs/SUPABASE_AUTH.md). The API defaults to ES256 with public key discovery. Legacy HS256 projects require `SUPABASE_JWT_MODE=hs256` and `SUPABASE_JWT_SECRET`. For initial startup you can use a Stripe CLI test listener secret. Replace it with the hosted endpoint's own signing secret before testing hosted events. Set `CORS_ORIGIN=http://localhost:3001,http://localhost:3002` for the local apps and configure their Supabase redirects. Add a test email provider and verified sender to exercise external mail delivery.
3. Create the three CLI-driven workspaces in the [workspace checklist](#gcp-workspace-checklist) in HCP Terraform organization `rafoaguirre`. Set their working directories, Terraform version and state sharing. Give each workspace four tags, `ecomsaas`, `stack:gcp`, `env:demo` and its own `layer:access`, `layer:data` or `layer:deployments`. Restrict state access because the data layer contains the Infisical credentials.
4. Authenticate `gcloud` with bootstrap permissions. Set `PROJECT_ID` and preview all three identities from the repository root. The preview reads project and IAM metadata. Review the output and repeat without `--dry-run` to create the identities. Copy the four printed `TFC_GCP_*` environment variables into each corresponding workspace. The [GCP federation setup](https://developer.hashicorp.com/terraform/cloud-docs/dynamic-provider-credentials/gcp-configuration) is separate from GitHub Actions authentication.

   ```bash
   for layer in access data deployments; do
     infra/scripts/bootstrap_tfc_gcp.sh \
       --service-account-email "tfc-gcp-${layer}-demo@${PROJECT_ID:?set PROJECT_ID}.iam.gserviceaccount.com" \
       --role-profile "demo-${layer}" --workspace "ecomsaas-gcp-${layer}-demo" \
       --dry-run || break
   done
   ```

5. Run `terraform login` and work from each layer directory. Run `terraform init -lockfile=readonly`, check `terraform workspace show`, review `terraform plan` and approve the intended `terraform apply`. Apply **access** first with `github_repository=rafoaguirre/ecomsass`, then **data** with the sensitive Infisical client credentials. Data grants [registry read access](https://docs.cloud.google.com/run/docs/deploying#required-roles) to the deployments identity. Set `terraform_deployments_sa_email` on data if this identity uses a different name.
6. Set GitHub Actions repository variables `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER` (access output `workload_identity_provider`) and `GCP_DEPLOYER_SA_EMAIL` (access output `deployer_service_account_email`). Set `GCP_REGION` if different from `us-central1`. After push CI succeeds for current `main`, run **Deploy API (gcp demo)** on `main` with **publish-only**. This tests and publishes a unique API image without requiring an existing revision.
7. Copy just the `sha256:…` digest from the workflow summary into `api_image_digest` on **deployments**. Set `infisical_project_id` and `project_id`. Leave all three DNS inputs unset. Review and apply this last layer. Its default schedule starts three jobs. To defer them during verification in a new project, set `scheduler_jobs = {}` as HCL and remove that override after testing the API.
8. Check `GET <api_url>/health` for `status=ok` and `checks.database=ok`. Register `<api_url>/api/v1/webhooks/stripe` in test mode. Update the signing secret, start a fresh revision to reload it and verify a test payment. Check one Scheduler invocation and its completion in API logs. Record the bootstrap digest and protect it with a `deployed-demo` registry tag before retention can remove it.

For subsequent releases, choose **deploy** to update an existing service by digest. Set the repository variable `GCP_DEMO_AUTO_DEPLOY=true` only if every successful current-main push should roll out. Disable it during schema upgrades. The workflow neither applies Terraform nor migrates Supabase. Keep the bootstrap digest current for deliberate service recreation.

## Stacks

| Stack        | Purpose                        | Target cost                 | Notes                                                                                                                                                                                                                                                                                       |
| ------------ | ------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gcp/`       | Lightweight low-cost demo      | US$20 monthly budget target | Single `demo` env. API scales to zero. Three Scheduler jobs execute directly in the API. Supabase, Infisical, DNS zone, domain registration, and client hosting are external.                                                                                                               |
| `gcp-scale/` | Portfolio production reference | Variable (per env)          | Multi-env (`dev`/`stage`/`prod`). API on Cloud Run, worker on a sized Compute Engine VM, Cloud Scheduler for cron, Cloudflare DNS, Redis-backed queueing/caching, Infisical bootstrap via Secret Manager. Modeled after the AWS reference under `~/Dev/clayno/claynos/infra/terraform/aws`. |

## Deployment profiles and costs

| Profile                  | Included runtime                                                                                                   | Cost claim                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local Docker / Portainer | API, Redis, and a persistent worker on an existing host                                                            | Zero additional cloud compute usage is possible. Hardware, electricity, registry hosting, and external services still have costs.                                                                    |
| GCP demo                 | API with request-based billing and zero minimum instances, three direct Scheduler jobs                             | A small backend can remain within free allowances. US$20/month is an operator budget target. Usage and other projects sharing the billing account can increase charges.                              |
| GCP scale                | Autoscaled HTTP API, one persistent worker VM, managed Redis, VPC connector, NAT, load balancer, Armor, monitoring | Paid infrastructure with a fixed idle floor. It demonstrates API scaling and durable queued processing. The single worker has replacement downtime and requires load testing before capacity claims. |

Both GCP profiles need separate frontend hosting. The optional [Portainer test stack](../../docs/PORTAINER_DEPLOYMENT.md) includes the storefront and vendor Next.js applications. Supabase, Infisical, domain registration, transactional email, and product storage are separately configured services. Live Stripe transactions incur processor fees.

Pricing checked December 4, 2026 in USD. For the demo in `us-central1`, request-based Cloud Run includes 2 million requests, 180,000 vCPU-seconds, and 360,000 GiB-seconds monthly. North American outbound internet transfer has a 1 GiB allowance. The three schedules generate 26 calls per day before retries, so runtime duration and outbound traffic matter more than the scheduled request count. Allowances are shared at billing-account scope. [Cloud Run pricing](https://cloud.google.com/run/pricing)

Cloud Scheduler includes three jobs per billing account and charges US$0.10 per additional job per month. The demo consumes the entire three-job allowance if it is otherwise unused. Artifact Registry includes 0.5 GiB of storage across the account. Keeping three recent images and 30 days of releases does not guarantee that their combined size fits this allowance. [Scheduler pricing](https://cloud.google.com/scheduler/pricing) · [Registry pricing](https://cloud.google.com/artifact-registry/pricing)

Secret Manager includes six active versions and 10,000 accesses monthly. Rotated versions also count until destroyed. Supabase Free includes 500 MB database storage and two active projects, and can pause projects after a week of inactivity. Infisical Free supports up to five human or machine identities. Confirm each external account's plan before describing a whole installation as zero cost. [Secret Manager pricing](https://cloud.google.com/secret-manager/pricing) · [Supabase pricing](https://supabase.com/pricing) · [Infisical pricing](https://infisical.com/pricing)

At the default 1 GiB size in `us-central1`, Memorystore costs approximately US$35.77/month for Basic or US$46.72/month for Standard HA, using 730 hours. The scale stack adds worker compute/disk, at least two connector instances, NAT, HTTPS load balancing, Cloud Armor, logs, and traffic. Each additional environment adds its own resources. These Redis figures are components of the bill, and an environment-specific plan with usage assumptions is needed for a total estimate. [Memorystore pricing](https://cloud.google.com/memorystore/docs/redis/pricing)

## Image retention and rollout ownership

The registry deletes any tagged or untagged version older than 30 days unless a keep rule protects it. It retains the newest configured versions and tags beginning `deployed-` or `rollback-`. Keep rules exempt versions from deletion. The demo rollout resolves the intended image digest and protects the outgoing serving digest under `deployed-demo-outgoing`. It deploys with zero traffic, verifies the new revision digest, restores latest-revision traffic and verifies the serving revision and digest before updating `deployed-demo`. Only a successful digest change rotates `rollback-demo` to the outgoing digest. Retrying the same digest preserves the previous rollback image. Serialize CI and Terraform changes to this service. After a successful release, configuration-only Terraform revisions receive traffic automatically. While traffic is pinned after a rollback, verify the latest ready revision and image before explicitly promoting it. Traffic-switch, verification, and final-pin failures report an error and attempt to restore the previous serving revision. If tag readback is unavailable, compare the serving revision with all three protected pins and repair the rollback tag from the outgoing digest before retrying.

Before enabling this policy in an existing scale repository, add stable pins for each currently deployed and rollback API/worker digest. For example, tag the current API digest as `deployed-prod-api` and its previous release as `rollback-prod-api`. Move those stable tags on each release and remove retired environment pins. An unpinned old live worker image could otherwise be removed before a VM reboot. Verify pins and use the registry's cleanup dry run before applying a changed retention policy. [Cleanup policy behavior](https://docs.cloud.google.com/artifact-registry/docs/repositories/cleanup-policy)

## Backend upgrade and rollback

1. Pause Scheduler and in-process cron, stop producers, and gracefully drain API and worker consumers. Confirm in-flight sends have completed. Older consumers update notification rows without tokens, so draining prevents an expired old owner completing over a newer lease.
2. Run the [migration preflight](../../README.md#database-setup) on existing projects. Review [order email holds and retention](../../docs/PORTAINER_DEPLOYMENT.md#order-email-holds) before restarting producers. Back up the database and apply all pending migrations in order through `20261226000002_operator_health.sql`. The first five migrations cover atomic payment outcomes, versioned notification claims, notification compatibility repair, atomic order placement, and the forward payment recovery upgrade. Preserve the versions already recorded in `supabase_migrations.schema_migrations`. Migration `20261204000005_payment_recovery_upgrade.sql` refreshes payment candidate selection and guarded cancellation for databases that already applied an earlier `00001`, and adds the paginated stale-order query used by the new backend. Migration `20261204000006_payment_cleanup_claims.sql` adds the cancellation claim and trusted direct-placement receipt. Existing orders and orders placed by rollback images have no receipt. Hold their stock when a provider ID is missing, including for cash-labeled orders. Investigate the provider outcome before manual resolution. The notification upgrade retains `claim_notification_delivery(...) returns boolean` and adds `claim_notification_delivery_v2(...) returns jsonb`. Migration `20261204000003_notification_claim_compatibility.sql` repairs installations that applied the earlier JSON contract under the original name. Keep consumers drained until the matching new images are running. The legacy cleanup RPC safely defers electronic cancellation until upgraded consumers can verify the provider outcome.
   The [operations migration](../../supabase/migrations/20261226000002_operator_health.sql) adds a read-only aggregate function for the [private worker command](../../docs/OPERATIONS.md). Startup readiness stays unchanged. Retain the function when rolling back images.
   The catalog migration tightens signed-in shopper reads, replaces the guest projection and adds service-only catalog and setup operations. It preserves existing rows and the previous readiness check. Verify `public.backend_ready_20261226()` under the service role before starting the new API and worker. Release both clients after the API and reload open editor tabs. Keep the schema on image rollback. Older clients and APIs lack conflict protection, so pause edits and setup during rollback.
   The shipping migration updates the placement guard and adds a service-only correction operation for unpaid reservations. Keep the guard on rollback. The checkout recovery migration adds the duplicate purchase guard and payment approvals. Before the portfolio migration, [check for anonymous readers](../../docs/PUBLIC_PORTFOLIO.md). The buyer cancellation migration adds a service-only operation, makes stale cleanup respect approvals and retains the prior readiness check for rollback. Deploy the API before the storefront and reload existing checkout tabs. Retain the schema and its older readiness probes on rollback. The commerce migration adds order eligibility checks, payment gates, intent attachment, the email outbox and revenue reporting. Coordinate both client releases with the API because checkout requires an `attemptId`. The December 12 migrations add payment review, per-product reservation evidence, transactional signup and the service-role schema check. Check historical Stripe amounts with the provider when older records contain only the requested amount. A `REVIEW_REQUIRED` payment blocks fulfillment until a matching provider receipt resolves it. Orders placed before reservation tracking stay held for review. Only backfill from verified deductions, including an explicit zero for known untracked products. Current tracking settings cannot reconstruct historical stock.

3. Deploy the API and worker from the same release. Verify HTTP health on each profile. On GCP trigger a test Cloud Scheduler job with its configured OIDC identity. Check the direct result in demo or the queued completion on the scale worker. On Portainer use a test stack with isolated Redis and test credentials, start the worker in its configured `all` mode and verify `Cron registered: cron.payment-reconciliation`. At the next UTC hour match `Scheduled job enqueued: cron.payment-reconciliation` with `Payment reconciliation complete` by job ID in the worker logs. Check the consumer result before resuming production schedules. A synthetic email job tests delivery handlers only. Order outbox wired, deployment proof pending.
4. Select a compatible rollback target from the table below and keep the additive recovery schema installed. Drain current consumers, deploy the previously verified immutable API/worker image pair, and restore that release's queue and runtime configuration before resuming schedules. Verify HTTP health, scheduled processing, and notification delivery for that target. For a rollback worker that calls Stripe cancellation without first acquiring the database claim, keep stale cleanup paused throughout rollback. On Portainer, run that worker in consumer-only mode, disable in-process scheduling, and keep queued stale jobs drained. Resume cleanup with a claim-aware worker. A timed-out cancellation claim retains stock and blocks unpaid fulfillment. Retry cleanup for the same intent, or reconcile a verified provider success before resuming fulfillment.

### Supported rollback targets

Use a release that understands payment review and reservation evidence. Keep incompatible payment, fulfillment and cleanup paths paused until a compatible build is running. The following table covers notification compatibility only. The installed schema exposes a boolean legacy RPC and a versioned JSON RPC. Keep email delivery paused during rollback until outstanding holds are reviewed. Older versioned consumers can reject a `held` response and log failed jobs. They cannot acquire a held lease. Classify the client bundled in each exact image digest using this table.

| Notification client in the target image | RPC and expected result                                             | Rollback compatibility                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Original boolean client                 | `claim_notification_delivery(...)` returning `boolean`              | Supported with the legacy retry and unfenced-completion limits. The legacy cleanup RPC defers electronic cancellations until a provider-aware worker handles them. |
| Versioned v2 client                     | `claim_notification_delivery_v2(...)` returning JSON claim outcomes | Supported. This is the preferred rollback contract and includes busy-lease deferral and fenced completion.                                                         |
| Earlier unversioned JSON client         | `claim_notification_delivery(...)` returning JSON claim outcomes    | Unsupported with the retained schema. Migration `00003` restores this function's boolean result, which this client rejects.                                        |

For a desired historical release containing the unversioned JSON client, build a patched image using the versioned-v2 adapter and verify it against the installed schema before recording it as a rollback target. Consumer drainage resolves in-flight ownership, while the target image must also use a compatible RPC contract. A rejected JSON-client claim can still acquire a database lease before the client fails, delaying subsequent delivery until that lease expires.

Record the immutable API and worker digests, each image's notification contract, and its queue/runtime settings in the release record. A commit SHA or mutable tag alone cannot identify the bundled contract, because builds made from an uncommitted working tree can share a commit SHA. The table defines notification-contract compatibility. Use image pairs previously verified for the intended deployment profile.

`node --test test/db/*.test.mjs` executes fresh installs and an upgrade with frozen earlier `00001` and JSON-returning `00002` definitions recorded in the migration ledger. It covers historical payment repair, compatible boolean/v2 notification clients sharing leases, rejection of the earlier unversioned JSON client after compatibility repair, and cleanup pagination through retained rows. External sends remain at least once when a process exits between provider delivery and its database marker.

The JSON-client regression uses the exact historical adapter extracted from the earlier worker image, with its image ID and source checksum recorded in the fixture. When that image is retained locally, run the same PostgreSQL-response checks against the actual image with `LEGACY_JSON_CLIENT_IMAGE=ecomsaas-review-worker:e043e2d node --test test/db/notification-upgrade.test.mjs`. This optional mode verifies the adapter checksum, uses `--pull=never`, and disables container networking. The regular CI test uses the frozen fixture.

## Layers

Each stack uses three layers (mirrors the claynos AWS layout):

1. **`access/`** — APIs enabled, service accounts (deployer, api runtime, worker runtime, scheduler), IAM bindings, GitHub OIDC Workload Identity Federation.
2. **`data/`** — Stateful primitives: Artifact Registry, Secret Manager bootstrap secrets.
3. **`deployments/`** — Cloud Run API services, optional worker VMs, Cloud Scheduler jobs, Cloudflare DNS records.

## State & secrets

- State lives in **Terraform Cloud** (org `rafoaguirre`).
- Workspaces use **Terraform 1.5.5-compatible key-only tags**.
- `gcp/` pins `["ecomsaas", "stack:gcp", "layer:<...>", "env:demo"]` directly in each backend file.
- `gcp-scale/` pins `["ecomsaas", "stack:gcp-scale", "layer:<...>"]`; keep separate Terraform Cloud workspaces per environment using the naming convention below because Terraform 1.5.5 allows only constant values in the `terraform` block.
- TFC variable sets supply only:
  - GCP project ID + region (or use TFC dynamic credentials via WIF — preferred).
  - Cloudflare API token (DNS edit scope on the zone only).
  - Infisical Universal Auth client ID/secret (bootstrap; everything else is fetched from Infisical at app boot).
- Real application secrets live in **Infisical** for both stacks; Secret Manager stores only the bootstrap machine identity used to reach Infisical.

## Workspace naming convention

`ecomsaas-<stack>-<layer>-<env>` — e.g. `ecomsaas-gcp-deployments-demo`, `ecomsaas-gcp-scale-data-prod`.

## Terraform Cloud bootstrap

For CLI-driven remote runs in Terraform Cloud, configure each workspace before the first real `plan`:

- Set **Terraform Version** to `1.5.5` so the remote runner matches the repo constraint.
- Set **Terraform Working Directory** to the exact layer path, for example `infra/terraform/gcp/access` or `infra/terraform/gcp-scale/deployments`.
  This repo keeps shared local modules under `infra/terraform/modules`, so a workspace without a working directory will upload too little content and fail with `Unreadable module directory` for `../../modules/...`.
- Keep **Execution Mode** on `Remote` if Terraform Cloud should run plans/applies; use `Local` only if you want local CLI execution with Terraform Cloud state storage.
- Add the layer's required Terraform variables and provider credentials in the workspace or an attached variable set. For example, `gcp/access` needs `project_id` and `github_repository` as Terraform variables, plus GCP provider credentials as workspace environment variables or dynamic credentials.

### `gcp` workspace checklist

Use these three workspaces for the demo stack:

| Workspace                       | Working directory                 | Required Terraform variables                                                | Required environment variables | Remote state sharing                                                     |
| ------------------------------- | --------------------------------- | --------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| `ecomsaas-gcp-access-demo`      | `infra/terraform/gcp/access`      | `project_id`, `github_repository`                                           | GCP auth only                  | Share with both data and deployments                                     |
| `ecomsaas-gcp-data-demo`        | `infra/terraform/gcp/data`        | `project_id`, `infisical_client_id`, `infisical_client_secret`              | GCP auth only                  | Needs access workspace state; share with `ecomsaas-gcp-deployments-demo` |
| `ecomsaas-gcp-deployments-demo` | `infra/terraform/gcp/deployments` | `project_id`, `infisical_project_id`, `api_image_digest` for first creation | GCP dynamic credentials        | None                                                                     |

For a custom hostname only, set `public_base_domain`, `cloudflare_zone_id` and `cloudflare_api_token` together. To retire an existing mapping, omit the domain, retain both Cloudflare inputs and set `remove_custom_domain=true` for one reviewed apply. Then remove the flag and both credentials. For a new demo, omit all four variables.

Create `cloudflare_api_token` as a **Terraform** variable and mark it sensitive in the workspace or variable set. An alternative is a sensitive environment variable named `TF_VAR_cloudflare_api_token`. Terraform consumes that prefix when resolving input variables. Use the same convention in scale deployments. [Terraform variable assignment](https://developer.hashicorp.com/terraform/language/values/variables#environment-variables)

Optional Terraform variables:

- `region` if not `us-central1`
- `github_allowed_refs` is an explicit deployment-ref allowlist (defaults to `refs/heads/main`); never share the deployment identity with feature-branch image builds
- `github_allowed_workflow_refs` if GitHub OIDC should trust workflow files other than the default dedicated path `.github/workflows/deploy.yml@refs/heads/main`
- `zone` in `gcp/deployments` is retained only for workspace compatibility after the low-idle redesign
- `api_image_tag` defaults to `latest` for older workspaces. The verified `api_image_digest` takes precedence. A publish-only run does not move `latest`.
- `terraform_deployments_sa_email` on either data layer overrides the registry reader. Match the actual deployments run identity. Defaults use `tfc-gcp-deployments-demo` or `tfc-gcp-scale-deployments-{dev,stg,prod}` in the same project. The `stage` service account uses `stg` to fit the length limit.
- `worker_image_tag` remains relevant for `gcp-scale`; the demo `gcp/deployments` layer no longer deploys a worker image
- `infisical_environment`, `infisical_secret_path`, and `infisical_site_url` in `gcp/deployments` if you are not using the defaults
- `shared_env` in `gcp/deployments` if you want extra non-secret runtime environment variables

Hostname convention:

- `gcp/deployments` and `gcp-scale/deployments` now derive the API hostname as `api.<public_base_domain>`.
- Example: `public_base_domain = "ecomsaas.example.com"` produces `api.ecomsaas.example.com`.

### Terraform Cloud dynamic credentials for GCP

Recommended path: use Terraform Cloud dynamic credentials instead of `GOOGLE_CREDENTIALS`.

Important constraints for this repo:

- The current Terraform code provisions **GitHub Actions OIDC** in `gcp/access`; it does **not** bootstrap Terraform Cloud's own GCP federation.
- That means Terraform Cloud dynamic credentials need a one-time bootstrap outside this stack, either in the GCP console or with `gcloud`, before the first remote run can work without a static service account key.
- Do **not** set `GOOGLE_CREDENTIALS` or `GOOGLE_APPLICATION_CREDENTIALS` in the workspace if you use dynamic credentials.
- Safest pattern: use a **dedicated Terraform Cloud bootstrap pool/provider** plus **separate run service accounts per layer**. Do not reuse a single high-privilege service account across `access`, `data`, and `deployments`.
- Runtime identities should get `roles/secretmanager.secretAccessor` only on the two Infisical bootstrap secrets, not at project scope.
- If a worker VM is enabled in a higher-cost environment, keep it on a dedicated custom VPC/subnet with **no ingress rules by default** and `enable_iap_ssh=false` unless you explicitly need SSH via Google IAP.

One-time GCP bootstrap for Terraform Cloud:

1. Create a Workload Identity Pool for Terraform Cloud.
2. Create an OIDC provider in that pool with issuer `https://app.terraform.io`.
3. Set attribute mapping at minimum to `google.subject=assertion.sub`.
4. Add extra mappings for safer policy conditions:
   `attribute.tfc_org=assertion.terraform_organization_name`
   `attribute.tfc_workspace=assertion.terraform_workspace_name`
   `attribute.tfc_run_phase=assertion.terraform_run_phase`
5. Restrict the provider with an **exact workspace allowlist**, for example:
   `assertion.terraform_organization_name == "rafoaguirre" && assertion.terraform_workspace_name in ["ecomsaas-gcp-access-demo", "ecomsaas-gcp-data-demo", "ecomsaas-gcp-deployments-demo"] && assertion.terraform_run_phase in ["plan", "apply"]`
6. Create **one Terraform Cloud run service account per layer** instead of one shared bootstrap account, for example:
   `tfc-gcp-access-demo@<project>.iam.gserviceaccount.com`
   `tfc-gcp-data-demo@<project>.iam.gserviceaccount.com`
   `tfc-gcp-deployments-demo@<project>.iam.gserviceaccount.com`
7. Grant the Workload Identity principal `roles/iam.workloadIdentityUser` on only the matching layer service account.
8. Grant each service account only the roles needed by that layer.

Suggested layer-specific service-account roles for the `gcp` demo stack:

- `ecomsaas-gcp-access-demo`
  `roles/serviceusage.serviceUsageAdmin`
  `roles/iam.serviceAccountAdmin`
  `roles/resourcemanager.projectIamAdmin`
  `roles/iam.workloadIdentityPoolAdmin`
- `ecomsaas-gcp-data-demo`
  `roles/artifactregistry.admin`
  `roles/secretmanager.admin`
- `ecomsaas-gcp-deployments-demo`
  `roles/run.admin`
  `roles/cloudscheduler.admin`
  `roles/iam.serviceAccountUser`

If possible, keep these Terraform Cloud bootstrap identities in a **separate bootstrap project or workspace boundary** from the application runtime identities so the run path cannot rewrite its own trust root.

Terraform Cloud workspace environment variables for dynamic credentials:

- `TFC_GCP_PROVIDER_AUTH=true`
- `TFC_GCP_PRINCIPAL_TYPE=service_account`
- `TFC_GCP_WORKLOAD_PROVIDER_NAME=projects/<project-number>/locations/global/workloadIdentityPools/<pool-id>/providers/<provider-id>`
- `TFC_GCP_RUN_SERVICE_ACCOUNT_EMAIL=<layer-specific-run-service-account-email>`

Operator helper:

- To bootstrap the Terraform Cloud pool/provider, run service account, workspace bindings, and baseline project roles with `gcloud`, use `infra/scripts/bootstrap_tfc_gcp.sh`.
- Example for the demo access workspace:
  `infra/scripts/bootstrap_tfc_gcp.sh --service-account-email tfc-gcp-access-demo@<project-id>.iam.gserviceaccount.com --role-profile demo-access --workspace ecomsaas-gcp-access-demo`
- Example for the demo data workspace:
  `infra/scripts/bootstrap_tfc_gcp.sh --service-account-email tfc-gcp-data-demo@<project-id>.iam.gserviceaccount.com --role-profile demo-data --workspace ecomsaas-gcp-data-demo`
- Example for the demo deployments workspace:
  `infra/scripts/bootstrap_tfc_gcp.sh --service-account-email tfc-gcp-deployments-demo@<project-id>.iam.gserviceaccount.com --role-profile demo-deployments --workspace ecomsaas-gcp-deployments-demo`
- Example for a scale deployments workspace:
  `infra/scripts/bootstrap_tfc_gcp.sh --service-account-email tfc-gcp-scale-deployments-prod@<project-id>.iam.gserviceaccount.com --role-profile scale-deployments --workspace ecomsaas-gcp-scale-deployments-prod --organization-id <organization-id>`
- The script no longer assumes default workspace names or default role profiles. Pass the exact Terraform Cloud workspace name(s) and an explicit `--role-profile` every time.
- `demo-shared` and `scale-shared` still exist for break-glass migration work, but the helper now rejects them unless you also pass `--allow-shared-role-profile`.
- By default the script derives one provider per workspace and refuses to rewrite an existing provider's workspace condition unless you pass `--allow-provider-update`.
- The script prints the exact `TFC_GCP_*` workspace environment variables to paste back into Terraform Cloud.

### Scale organization policies and Binary Authorization permissions

The scale deployments profile grants project roles for Cloud Run, networking, Redis, monitoring, and Binary Authorization. It includes `roles/binaryauthorization.policyEditor` and `roles/binaryauthorization.attestorsEditor`, covering both the admission policy and the attestor created when Binary Authorization is enabled. Image signing and attestation still need to be configured before enabling that option. [Binary Authorization permissions](https://docs.cloud.google.com/iam/docs/roles-permissions/binaryauthorization)

`roles/orgpolicy.policyAdmin` is granted at organization scope. Passing `--organization-id` explicitly requests that grant for the scale deployments run identity. The helper checks that the selected organization is an ancestor of the application project before making changes. The operator running bootstrap needs permission to update that organization's IAM policy. The resulting role permits policy administration across that organization, so select the run identity and workspace trust accordingly. [Organization Policy role scope](https://docs.cloud.google.com/iam/docs/roles-permissions/orgpolicy)

The scale Terraform input `manage_org_policies` defaults to `true`, preserving the existing module addresses and managed policy baseline. A fresh project outside an organization can bootstrap its project roles without `--organization-id` and set `manage_org_policies=false` in the deployments workspace. For an organization-managed project, grant the organization permission explicitly or use an identity that already inherits it. Keep existing Terraform-managed baselines enabled. Transferring an existing baseline to external management requires a deliberate state handoff before disabling management, because an apply that disables populated policy resources would remove them.

GitHub deployer identity scope:

- The GitHub OIDC deployer service account is intentionally narrower than the Terraform Cloud run identities.
- It now receives repository-scoped Artifact Registry writer on the image repository, `roles/run.developer` on the target Cloud Run service, and `roles/iam.serviceAccountUser` on the API runtime service account only.
- Infra changes such as Cloud Scheduler, Secret Manager admin, Redis, networking, load balancer, org policy, mTLS, and Binary Authorization stay with the Terraform Cloud run identities, not the GitHub image deployer.

Scale deployment security toggles:

- `gcp-scale/deployments` can now provision Cloudflare Authenticated Origin Pull trust directly in GCP when `enable_mtls=true` and `cloudflare_aop_root_ca_pem` is supplied. If you already manage the trust policy outside Terraform, pass `server_tls_policy_id` instead.
- For a first scale rollout, keep `enable_binary_authorization=false`. Supply the signer public key and key ID, set `prepare_binary_authorization=true`, and apply. Verify the project's effective default policy requires the created attestor and publish and verify attestations for the exact release and rollback API digests. Then enable enforcement and apply again. Cloud Run depends on the policy module. Keep preparation enabled when turning off Cloud Run enforcement so the policy and attestor remain available. Signing and live admission proof are operator prerequisites.

Optional split-role variables if you want a stricter plan/apply split later:

- `TFC_GCP_PLAN_SERVICE_ACCOUNT_EMAIL=<plan-service-account-email>`
- `TFC_GCP_APPLY_SERVICE_ACCOUNT_EMAIL=<apply-service-account-email>`

### Layer-by-layer review before rerunning `plan`

`ecomsaas-gcp-access-demo`

- Terraform version: `1.5.5`
- Execution mode: `Remote`
- Working directory: `infra/terraform/gcp/access`
- Terraform variables: `project_id`, `github_repository`
- Environment variables: the Terraform Cloud dynamic-credentials variables above, with a run service account dedicated to this workspace
- Expected outputs after apply: deployer SA, api runtime SA, worker runtime SA, scheduler invoker SA, GitHub workload identity provider name
- Do not expect any remote state inputs here

`ecomsaas-gcp-data-demo`

- Terraform version: `1.5.5`
- Execution mode: `Remote`
- Working directory: `infra/terraform/gcp/data`
- Terraform variables: `project_id`, `infisical_client_id`, `infisical_client_secret`
- Environment variables: the same Terraform Cloud dynamic-credentials variables above, with a run service account dedicated to this workspace
- Remote state access needed:
  `ecomsaas-gcp-access-demo` must share state with this workspace so the data layer can grant Artifact Registry writer on the repo to the GitHub deployer service account
- Expected outputs after apply: `registry_url`, `bootstrap_secret_names`, `bootstrap_secret_resource_ids`

`ecomsaas-gcp-deployments-demo`

- Terraform version: `1.5.5`
- Execution mode: `Remote`
- Working directory: `infra/terraform/gcp/deployments`
- Terraform variables: `project_id`, `infisical_project_id`, `api_image_digest` for first creation and optional custom hostname inputs
- Environment variables: the Terraform Cloud dynamic-credentials variables above, with a run service account dedicated to this workspace. Use sensitive `TF_VAR_cloudflare_api_token` if supplying the token through an environment variable.
- Remote state access needed:
  `ecomsaas-gcp-access-demo` must share state with this workspace
  `ecomsaas-gcp-data-demo` must share state with this workspace
- Expected outputs after apply: `api_url`, `api_public_domain`, `scheduled_jobs`

## CI

- `.github/workflows/infra-lint.yml` — `terraform fmt -check` and per-layer `terraform validate` (no backend). Runs on every PR touching `infra/terraform/**`.
- `.github/workflows/infracost.yml` — Infracost diff posted as a PR comment when the `INFRACOST_API_KEY` repository secret is configured. An unavailable key produces an explicit skipped-estimate notice and job summary. Configured estimation failures still fail the job. The first infrastructure PR uses an empty baseline when the exact base revision has no Terraform directory.

When provider versions or lockfiles change, run `terraform providers lock -platform=darwin_arm64 -platform=linux_amd64` in each affected Terraform root. Commit the generated platform hashes and retain read-only CI initialization. Verify `init` and `validate` from a clean Linux AMD64 checkout before merging.

## Low-cost guardrails (`gcp/`)

| Resource          | Free tier                                              | This stack                                                                                                        |
| ----------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Cloud Run         | 2M requests / 360k GB-s / 180k vCPU-s, 1 GiB NA egress | API scale-to-zero, max 2 instances, 512 MiB                                                                       |
| Cloud Scheduler   | 3 jobs / billing account                               | 3 cron-driven automation jobs (payment reconciliation, low-stock alert, stale-order cleanup)                      |
| Artifact Registry | 0.5 GiB across the billing account                     | Delete tagged and untagged releases after 30 days, retaining the newest three and stable deployment/rollback pins |
| Secret Manager    | 6 versions + 10k accesses                              | Only Infisical bootstrap creds                                                                                    |
| Cloudflare DNS    | Free plan subject to provider limits                   | Optional for a custom hostname. The default URL needs no zone.                                                    |
| Supabase          | Free tier                                              | External; not provisioned by Terraform                                                                            |

The demo stack no longer keeps an always-on worker VM or attached external IPv4. Its fixed cost floor is now materially lower, with Cloud Run scale-to-zero plus the current Cloud Scheduler free-tier allowance covering the three implemented cron-driven jobs. By default, use the native `api_url`. For a custom hostname, Terraform creates a Cloud Run domain mapping and a DNS-only CNAME to `ghs.googlehosted.com`. Verify ownership of `public_base_domain` with Google before applying the mapping, and authorize the Terraform deployments run identity as a domain owner in Search Console. Native mappings are a limited-availability Cloud Run feature, suitable for this demo; use the load-balancer composition when production ingress controls are required.

## Deployment regression checks and rollout behavior

- Run `node --test infra/tests/*.test.mjs scripts/ops/tests/*.test.mjs test/db/*.test.mjs`, then `terraform fmt -check -recursive infra/terraform` and per-layer `terraform init -backend=false -lockfile=readonly` / `terraform validate`. With Terraform installed, the worker check renders the production shell template and executes its bootstrap with stubbed host commands. Build each Dockerfile and run `scripts/ops/smoke-image.sh <api|worker> <image>` to test the default container command using synthetic credentials and an isolated Redis. Live IAM, DNS, TLS issuance, and cloud health still require an environment plan and smoke test.
- Both GitHub deployment identities require an explicit ref allowlist and use the ordinary workflow's `workflow_ref` claim, pinned by default to `deploy.yml@refs/heads/main`. Feature branches do not receive Cloud Run deployment credentials.
- Secret containers and initial versions are selected by nonsensitive name sets; sensitive payloads never decide Terraform instance membership. Omit a name from `initial_secret_names` to create a container without an initial version.
- Scale TLS uses Certificate Manager with DNS authorization. Terraform creates the required **DNS-only** validation CNAMEs in Cloudflare; leave these records in place for renewal while the API A record remains proxied. Switching from the old Compute managed certificate changes the proxy certificate attachment; inspect the plan and verify the new certificate is active before production traffic cutover.

  For an already-serving load balancer, use a deliberate two-phase certificate migration: first apply only `module.api_lb.google_certificate_manager_certificate.this` and `cloudflare_record.certificate_validation` (with their dependencies), verify certificate state `ACTIVE` in Google, then apply the full deployment to attach the certificate map. Creating the certificate resource does not guarantee issuance has completed. A fresh environment can use the normal full apply and wait for issuance before routing production clients.

- Worker image or runtime configuration changes replace the stateless worker VM through `metadata_startup_script`, ensuring the requested image is started. Expect a worker interruption during replacement; Redis holds durable queued work. Use immutable image tags and confirm the running image after apply.
- Scale sets `AUTOMATION_QUEUE_ENABLED=true` and `EMAIL_CONSUMER_ENABLED=false` on the API. Scheduler HTTP calls await Redis enqueue on `ecomsaas-automation`, and the VM executes the same use cases. The VM also consumes email on `EMAIL_QUEUE_NAME=ecomsaas`. Its in-process cron is disabled with `WORKER_MODE=consumer`. Portainer uses `WORKER_MODE=all` for its own cron source. Missing business-runner credentials fail jobs and remain visible in BullMQ. Cloud Armor uses the trusted Cloudflare `CF-Connecting-IP` header for client rate limits and enforces the Cloudflare source-address allowlist.
- Scheduler permits five retries, spaced 300 seconds apart, with a 30-minute retry duration. Attempts after 900 seconds cover the longest notification claim lease. Queued workloads use BullMQ retries, including lease-aware delayed notification retries.
- Scale Infisical slugs default to the deployment environment (`dev`, `stage`, or `prod`). Set `infisical_environment` explicitly for a different slug and grant the runtime identity access only to that environment. Use a separate GCP project per deployed environment because several runtime resource names are shared.
- Demo image updates use the CI-owned module at the existing resource address. Terraform retains ownership of service configuration and ignores only image drift. Scale image tags remain Terraform inputs. Keep immutable release tags for reproducible rollouts.

Implemented direction: keep Redis in `gcp-scale/` as the scalable reference architecture, while the deployed demo `gcp/` stack now runs without Redis and without the always-on worker VM.

## Billing guardrail (`gcp/`)

The current Terraform compositions are project-scoped. GCP billing budgets are billing-account-scoped, so keep the demo budget as a manual control in the billing console or manage it in a separate bootstrap Terraform stack instead of forcing it into these per-project layers.

Recommended demo budget configuration:

| Setting                    | Recommended value                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Budget scope               | Demo project only                                                                                               |
| Budget amount              | `$20/month`                                                                                                     |
| Threshold alerts           | `50%`, `80%`, `100%` actual spend and `80%` forecast spend                                                      |
| Notification targets       | Billing admins plus the owner email or shared ops alias                                                         |
| First investigation points | Cloud Scheduler job count drift beyond the free tier, Artifact Registry growth, Cloud Run egress, log ingestion |

Important constraint: GCP budgets are alerting controls, not automatic kill switches. If you need a true hard stop, keep the budget alerts and add an operator runbook that disables billing on the demo project when the budget is breached.
