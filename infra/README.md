# Infra Status

This folder contains the infrastructure assets for EcomSaaS:

- `terraform/` — GCP demo and scale stacks, shared modules, and operator docs
- `scripts/` — bootstrap and operator helpers, including Terraform Cloud to GCP federation setup
- `docker/` — container build definitions used by infra workflows and deploy paths

## Current State

The infrastructure is split into two GCP compositions:

- `terraform/gcp/` is the low-cost demo path. It runs the API on Cloud Run, uses Cloud Scheduler for the three current automation jobs, avoids the always-on worker VM, and removes Redis from the deployed demo architecture.
- `terraform/gcp-scale/` is the higher-scale reference path. It adds a private worker VM, Memorystore Redis, Serverless VPC Access, Cloud NAT, HTTPS load balancing, Cloud Armor, observability, audit logging, project org policies, and optional Binary Authorization and Cloudflare origin mTLS.

Identity and access are now split more cleanly by responsibility:

- Terraform Cloud run identities are expected to be one service account per layer and one workload identity provider per workspace.
- The bootstrap helper in `scripts/bootstrap_tfc_gcp.sh` now requires an explicit `--role-profile` and rejects the shared union profiles unless `--allow-shared-role-profile` is passed for break-glass use.
- Scale bootstrap keeps project IAM grants separate from the explicit `--organization-id` organization-policy grant. Existing policy management stays enabled by default. Fresh projects outside an organization can opt out with `manage_org_policies=false`. Binary Authorization bootstrap includes both policy and attestor management permissions.
- GitHub OIDC deployer service accounts are narrower than Terraform Cloud run identities. They only get repository-scoped Artifact Registry writer, `roles/run.developer` on the target Cloud Run service, and `roles/iam.serviceAccountUser` on the API runtime service account.
- Runtime identities keep secret access scoped to the exact bootstrap or Redis-auth secrets they need.

## Present Hardening Level

What is implemented now:

- Demo and scale stacks are separated so cost and security tradeoffs are visible rather than hidden behind one environment.
- Terraform Cloud dynamic credential bootstrap is explicit and safer than the earlier shared-account path.
- Scale ingress is materially hardened with Cloud Run internal load balancer ingress, Cloud Armor, HTTPS load balancing, and optional origin mTLS.
- Scale control-plane features such as Binary Authorization, org policies, audit logs, and monitoring are wired in Terraform.
- GitHub deployer identities no longer carry the broad Terraform-scale permissions that belong to Terraform Cloud run accounts.

What remains intentionally incomplete or opt-in:

- Binary Authorization is wired but should remain opt-in until CI signs and attests images end to end.
- Cloudflare Authenticated Origin Pull provisioning exists, but it still needs real environment apply-and-verify evidence.
- This repo has not yet been checked against live IAM state for drift after every manual bootstrap step.

## Next Steps

Follow the [current delivery milestones](../docs/IMPLEMENTATION_PLAN.md). M1 establishes proof for one selected low-cost environment before expanding infrastructure scope.

1. Choose the GCP demo or an existing-host Portainer deployment as the routine backend release path. Configure separate frontend hosting and required external services, and record the environment's cost assumptions.
2. Follow the [upgrade and rollback runbook](terraform/README.md#backend-upgrade-and-rollback). Record exact schema/image versions and runtime configuration, apply pending recovery migrations with consumers drained, then verify health, scheduled processing, notification delivery, and a supported rollback. For a new GCP demo, follow the [first deployment guide](terraform/README.md#first-demo-deployment). Keep automatic rollout disabled until the database and service are ready.
3. Capture live environment evidence. For GCP this includes the selected workspaces' per-layer Terraform Cloud identities, deployed IAM bindings, DNS/domain ownership, certificate activation, and service health. Complete one browser checkout-to-vendor-fulfillment journey and retain the release record.
4. Add the minimal request/job correlation and actionable alerts required by M3, then measure checkout/order-list performance before making capacity claims.
5. Keep scale-only expansion conditional on a concrete need. In existing scale environments, satisfy registry digest-pin and serving-certificate migration prerequisites before applying those changes. Prove image signing/attestation before enabling Binary Authorization, and verify optional origin mTLS in a non-production environment before relying on it.

Keep the deployment identity restricted to the protected deployment ref. Feature-branch image publishing, if introduced, requires a separate registry-only identity. Provisioning every scale component is outside the initial release-proof milestone.

## Regression fixes

Deployment trust now uses GitHub's ordinary `workflow_ref` claim and defaults to main-only in both stacks. Bootstrap secret resource keys are independent of sensitive payloads. Demo custom-domain routing uses an explicit Cloud Run mapping with DNS-only records; scale TLS uses DNS-authorized Certificate Manager certificates behind Cloudflare. Worker configuration changes replace the VM so image updates actually roll out, and the uptime alert counts failed probes above zero. See `terraform/README.md` for domain ownership, certificate migration, validation, and rollout prerequisites.

The worker bootstrap is rendered and executed in a host-command fixture during infra CI. Image checks start the actual container command, exercise HTTP startup and Redis-backed consumption, and use synthetic external-service credentials. PostgreSQL tests cover original-to-current upgrades and the earlier notification-contract repair. Scale delegates scheduled jobs to its persistent worker, which also consumes synthetic email jobs. Validate order email delivery from the outbox in the target environment. Each environment defaults to its own Infisical slug.

The [cost guide](terraform/README.md#deployment-profiles-and-costs) describes existing-host, GCP demo, and paid scale deployments. The demo has a US$20 budget target and can fit free allowances at small usage. Tagged releases expire after 30 days subject to recent-version and stable deployment/rollback pins. Validate existing pins before enabling cleanup in an established repository.

## Operator Notes

Start with `terraform/README.md` for the Terraform workspace layout, remote-state relationships, and bootstrap steps.

Treat `scripts/bootstrap_tfc_gcp.sh` as the operator entrypoint for Terraform Cloud to GCP federation. The safe steady-state path is one workspace, one provider, one run service account, one explicit role profile.
