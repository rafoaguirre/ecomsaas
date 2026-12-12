#!/usr/bin/env bash

set -euo pipefail

readonly DEFAULT_TFC_ORG="rafoaguirre"
readonly DEFAULT_POOL_ID="tfc-pool"
readonly DEFAULT_PROVIDER_DISPLAY_NAME="Terraform Cloud"
readonly DEFAULT_PROVIDER_DESCRIPTION="OIDC provider for Terraform Cloud dynamic credentials"

readonly -a BOOTSTRAP_APIS=(
  "iam.googleapis.com"
  "iamcredentials.googleapis.com"
  "sts.googleapis.com"
  "cloudresourcemanager.googleapis.com"
  "serviceusage.googleapis.com"
)

usage() {
  cat <<'EOF'
Bootstrap Terraform Cloud -> GCP dynamic credentials.

This script creates or updates:
  - a Terraform Cloud Workload Identity Pool
  - a Terraform Cloud OIDC provider (issuer https://app.terraform.io)
  - the run service account (optional if missing)
  - workloadIdentityUser bindings from Terraform Cloud workspaces to that service account
  - least-privilege project roles for the selected profile

Usage:
  infra/scripts/bootstrap_tfc_gcp.sh --service-account-email EMAIL [options]

Required:
  --service-account-email EMAIL
  --workspace NAME or --workspace-file PATH

Optional:
  --project-id ID                 GCP project ID. Defaults to the project part of the service account email.
  --organization-id ID            Optional parent organization for organization-policy administration.
                                  Allowed with scale-deployments or scale-shared. The role is
                                  granted at organization scope after project ancestry is checked.
  --tfc-org NAME                  Terraform Cloud organization. Default: rafoaguirre
  --workspace NAME                Allowed Terraform Cloud workspace. Repeatable.
  --workspace-file PATH           File containing one allowed workspace name per line.
  --pool-id ID                    Workload Identity Pool ID. Default: tfc-pool
  --provider-id ID                Workload Identity Provider ID. Default: derived from a single workspace.
  --allow-provider-update         Allow updating an existing provider when its condition differs.
  --role-profile PROFILE          Required. One of: demo-access, demo-data, demo-deployments,
                                  demo-shared, scale-access, scale-data, scale-deployments,
                                  scale-shared, none.
  --allow-shared-role-profile     Allow demo-shared or scale-shared. These union profiles are
                                  break-glass only and are rejected by default.
  --role ROLE                     Extra project role to grant to the service account. Repeatable.
  --reconcile-workspace-bindings  Remove stale workspace impersonation bindings for this pool.
  --reconcile-project-roles       Remove stale managed project roles from this service account.
  --no-enable-apis                Skip enabling bootstrap APIs.
  --no-create-service-account     Fail if the service account does not already exist.
  --dry-run                       Print the gcloud commands without executing them.
  --help                          Show this help.

Examples:
  infra/scripts/bootstrap_tfc_gcp.sh \
    --service-account-email tfc-gcp-access-demo@ecomsaas-495503.iam.gserviceaccount.com \
    --role-profile demo-access \
    --workspace ecomsaas-gcp-access-demo

  infra/scripts/bootstrap_tfc_gcp.sh \
    --service-account-email tfc-gcp-scale-deployments-prod@ecomsaas-495503.iam.gserviceaccount.com \
    --role-profile scale-deployments \
    --workspace ecomsaas-gcp-scale-deployments-prod
EOF
}

log() {
  printf '[bootstrap-tfc-gcp] %s\n' "$*"
}

fail() {
  printf '[bootstrap-tfc-gcp] ERROR: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"
}

read_workspace_file() {
  local path="$1"
  [[ -f "$path" ]] || fail "Workspace file not found: $path"

  local line trimmed
  while IFS= read -r line || [[ -n "$line" ]]; do
    trimmed="$(printf '%s' "$line" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
    [[ -n "$trimmed" ]] || continue
    [[ "$trimmed" == \#* ]] && continue
    WORKSPACES+=("$trimmed")
  done < "$path"
}

run() {
  if [[ "$DRY_RUN" == "true" ]]; then
    printf '+ '
    printf '%q ' "$@"
    printf '\n'
    return 0
  fi

  "$@"
}

sanitize_identifier() {
  local raw="$1"
  local sanitized

  sanitized="$(printf '%s' "$raw" | tr '[:upper:]_' '[:lower:]-' | tr -cd 'a-z0-9-' | sed -E 's/-+/-/g; s/^-+//; s/-+$//')"
  [[ -n "$sanitized" ]] || sanitized="workspace"

  printf '%s' "$sanitized"
}

derive_provider_id() {
  local workspace="$1"
  local sanitized hash prefix suffix provider_id

  sanitized="$(sanitize_identifier "$workspace")"
  hash="$(printf '%s' "$workspace" | cksum | awk '{print $1}')"
  prefix="${sanitized:0:19}"
  prefix="${prefix%-}"
  suffix="${hash:0:8}"
  provider_id="tfc-${prefix}-${suffix}"
  provider_id="${provider_id%-}"

  printf '%s' "$provider_id"
}

contains() {
  local needle="$1"
  shift

  local item
  for item in "$@"; do
    if [[ "$item" == "$needle" ]]; then
      return 0
    fi
  done

  return 1
}

unique_append() {
  local value="$1"
  local array_name="$2"
  local current=()

  eval "current=(\"\${${array_name}[@]-}\")"

  if ! contains "$value" "${current[@]-}"; then
    eval "${array_name}+=(\"\$value\")"
  fi
}

cel_list() {
  local first="true"
  local value

  printf '['
  for value in "$@"; do
    if [[ "$first" == "true" ]]; then
      first="false"
    else
      printf ', '
    fi
    printf "'%s'" "$value"
  done
  printf ']'
}

provider_condition() {
  local org="$1"
  shift
  local -a workspaces=("$@")

  printf "attribute.tfc_org == '%s' && attribute.tfc_workspace in %s && attribute.tfc_run_phase in ['plan', 'apply']" \
    "$org" \
    "$(cel_list "${workspaces[@]-}")"
}

workspace_member() {
  local project_number="$1"
  local pool_id="$2"
  local workspace="$3"

  printf 'principalSet://iam.googleapis.com/projects/%s/locations/global/workloadIdentityPools/%s/attribute.tfc_workspace/%s' \
    "$project_number" \
    "$pool_id" \
    "$workspace"
}

role_profile_roles() {
  local profile="$1"

  case "$profile" in
    demo-access)
      printf '%s\n' \
        "roles/serviceusage.serviceUsageAdmin" \
        "roles/iam.serviceAccountAdmin" \
        "roles/resourcemanager.projectIamAdmin" \
        "roles/iam.workloadIdentityPoolAdmin"
      ;;
    demo-data)
      printf '%s\n' \
        "roles/artifactregistry.admin" \
        "roles/secretmanager.admin"
      ;;
    demo-deployments)
      printf '%s\n' \
        "roles/run.admin" \
        "roles/cloudscheduler.admin" \
        "roles/iam.serviceAccountUser"
      ;;
    demo-shared)
      printf '%s\n' \
        "roles/serviceusage.serviceUsageAdmin" \
        "roles/iam.serviceAccountAdmin" \
        "roles/resourcemanager.projectIamAdmin" \
        "roles/iam.workloadIdentityPoolAdmin" \
        "roles/artifactregistry.admin" \
        "roles/secretmanager.admin" \
        "roles/run.admin" \
        "roles/cloudscheduler.admin" \
        "roles/iam.serviceAccountUser"
      ;;
    scale-access)
      printf '%s\n' \
        "roles/serviceusage.serviceUsageAdmin" \
        "roles/iam.serviceAccountAdmin" \
        "roles/resourcemanager.projectIamAdmin" \
        "roles/iam.workloadIdentityPoolAdmin"
      ;;
    scale-data)
      printf '%s\n' \
        "roles/artifactregistry.admin" \
        "roles/secretmanager.admin"
      ;;
    scale-deployments)
      printf '%s\n' \
        "roles/run.admin" \
        "roles/cloudscheduler.admin" \
        "roles/iam.serviceAccountUser" \
        "roles/secretmanager.admin" \
        "roles/compute.instanceAdmin.v1" \
        "roles/compute.networkAdmin" \
        "roles/compute.loadBalancerAdmin" \
        "roles/compute.securityAdmin" \
        "roles/redis.admin" \
        "roles/vpcaccess.admin" \
        "roles/servicenetworking.networksAdmin" \
        "roles/monitoring.editor" \
        "roles/logging.configWriter" \
        "roles/storage.admin" \
        "roles/binaryauthorization.policyEditor" \
        "roles/binaryauthorization.attestorsEditor" \
        "roles/containeranalysis.notes.editor" \
        "roles/certificatemanager.editor" \
        "roles/networksecurity.admin"
      ;;
    scale-shared)
      printf '%s\n' \
        "roles/serviceusage.serviceUsageAdmin" \
        "roles/iam.serviceAccountAdmin" \
        "roles/resourcemanager.projectIamAdmin" \
        "roles/iam.workloadIdentityPoolAdmin" \
        "roles/artifactregistry.admin" \
        "roles/secretmanager.admin" \
        "roles/compute.instanceAdmin.v1" \
        "roles/run.admin" \
        "roles/cloudscheduler.admin" \
        "roles/iam.serviceAccountUser" \
        "roles/compute.networkAdmin" \
        "roles/compute.loadBalancerAdmin" \
        "roles/compute.securityAdmin" \
        "roles/redis.admin" \
        "roles/vpcaccess.admin" \
        "roles/servicenetworking.networksAdmin" \
        "roles/monitoring.editor" \
        "roles/logging.configWriter" \
        "roles/storage.admin" \
        "roles/binaryauthorization.policyEditor" \
        "roles/binaryauthorization.attestorsEditor" \
        "roles/containeranalysis.notes.editor" \
        "roles/certificatemanager.editor" \
        "roles/networksecurity.admin"
      ;;
    none)
      ;;
    *)
      fail "Unknown role profile: $profile"
      ;;
  esac
}

managed_roles_catalog() {
  local -a profiles=(
    demo-access
    demo-data
    demo-deployments
    demo-shared
    scale-access
    scale-data
    scale-deployments
    scale-shared
  )

  local profile role
  declare -a roles=()

  for profile in "${profiles[@]-}"; do
    while IFS= read -r role; do
      [[ -n "$role" ]] || continue
      unique_append "$role" roles
    done < <(role_profile_roles "$profile")
  done

  printf '%s\n' "${roles[@]-}"
}

PROJECT_ID=""
ORGANIZATION_ID=""
SERVICE_ACCOUNT_EMAIL=""
TFC_ORG="$DEFAULT_TFC_ORG"
POOL_ID="$DEFAULT_POOL_ID"
PROVIDER_ID=""
ROLE_PROFILE=""
ENABLE_APIS="true"
CREATE_SERVICE_ACCOUNT="true"
DRY_RUN="false"
ALLOW_PROVIDER_UPDATE="false"
ALLOW_SHARED_ROLE_PROFILE="false"
RECONCILE_WORKSPACE_BINDINGS="false"
RECONCILE_PROJECT_ROLES="false"

declare -a WORKSPACES=()
declare -a EXTRA_ROLES=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-id)
      PROJECT_ID="$2"
      shift 2
      ;;
    --organization-id)
      [[ $# -ge 2 && -n "$2" ]] || fail "--organization-id requires a numeric ID"
      ORGANIZATION_ID="$2"
      shift 2
      ;;
    --service-account-email)
      SERVICE_ACCOUNT_EMAIL="$2"
      shift 2
      ;;
    --tfc-org)
      TFC_ORG="$2"
      shift 2
      ;;
    --workspace)
      WORKSPACES+=("$2")
      shift 2
      ;;
    --workspace-file)
      read_workspace_file "$2"
      shift 2
      ;;
    --pool-id)
      POOL_ID="$2"
      shift 2
      ;;
    --provider-id)
      PROVIDER_ID="$2"
      shift 2
      ;;
    --allow-provider-update)
      ALLOW_PROVIDER_UPDATE="true"
      shift
      ;;
    --role-profile)
      ROLE_PROFILE="$2"
      shift 2
      ;;
    --allow-shared-role-profile)
      ALLOW_SHARED_ROLE_PROFILE="true"
      shift
      ;;
    --role)
      EXTRA_ROLES+=("$2")
      shift 2
      ;;
    --reconcile-workspace-bindings)
      RECONCILE_WORKSPACE_BINDINGS="true"
      shift
      ;;
    --reconcile-project-roles)
      RECONCILE_PROJECT_ROLES="true"
      shift
      ;;
    --no-enable-apis)
      ENABLE_APIS="false"
      shift
      ;;
    --no-create-service-account)
      CREATE_SERVICE_ACCOUNT="false"
      shift
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      fail "Unknown argument: $1"
      ;;
  esac
done

require_command gcloud
require_command cksum

[[ -n "$SERVICE_ACCOUNT_EMAIL" ]] || fail "--service-account-email is required"
[[ -n "$ROLE_PROFILE" ]] || fail "--role-profile is required. Use a layer-specific profile; shared profiles are break-glass only."
[[ "$SERVICE_ACCOUNT_EMAIL" == *@*.iam.gserviceaccount.com ]] || fail "Service account email must look like name@project-id.iam.gserviceaccount.com"

if [[ -n "$ORGANIZATION_ID" ]]; then
  [[ "$ORGANIZATION_ID" =~ ^[0-9]+$ ]] || fail "--organization-id must be numeric"
  case "$ROLE_PROFILE" in
    scale-deployments|scale-shared) ;;
    *) fail "--organization-id requires scale-deployments or scale-shared" ;;
  esac
fi

case "$ROLE_PROFILE" in
  demo-shared|scale-shared)
    [[ "$ALLOW_SHARED_ROLE_PROFILE" == "true" ]] || fail "${ROLE_PROFILE} is a shared union profile and is rejected by default. Use a layer-specific --role-profile or pass --allow-shared-role-profile for break-glass use only."
    ;;
esac

EMAIL_PROJECT_ID="${SERVICE_ACCOUNT_EMAIL#*@}"
EMAIL_PROJECT_ID="${EMAIL_PROJECT_ID%.iam.gserviceaccount.com}"
SERVICE_ACCOUNT_ID="${SERVICE_ACCOUNT_EMAIL%@*}"

if [[ -z "$PROJECT_ID" ]]; then
  PROJECT_ID="$EMAIL_PROJECT_ID"
elif [[ "$PROJECT_ID" != "$EMAIL_PROJECT_ID" ]]; then
  fail "--project-id ($PROJECT_ID) does not match the project encoded in the service account email ($EMAIL_PROJECT_ID)"
fi

[[ ${#WORKSPACES[@]} -gt 0 ]] || fail "At least one --workspace or --workspace-file entry is required"

declare -a DEDUPED_WORKSPACES=()
for workspace in "${WORKSPACES[@]}"; do
  unique_append "$workspace" DEDUPED_WORKSPACES
done
WORKSPACES=("${DEDUPED_WORKSPACES[@]}")

if [[ -z "$PROVIDER_ID" ]]; then
  if [[ ${#WORKSPACES[@]} -ne 1 ]]; then
    fail "When bootstrapping multiple workspaces, pass an explicit --provider-id. The safe default is one provider per workspace."
  fi
  PROVIDER_ID="$(derive_provider_id "${WORKSPACES[0]}")"
fi

# Validate synchronously. A process substitution would hide the failing
# command's exit status and let reconciliation run with an empty role list.
profile_roles="$(role_profile_roles "$ROLE_PROFILE")" || exit 1
declare -a PROJECT_ROLES=()
while IFS= read -r role; do
  [[ -n "$role" ]] || continue
  unique_append "$role" PROJECT_ROLES
done <<< "$profile_roles"

for role in "${EXTRA_ROLES[@]-}"; do
  [[ -n "$role" ]] || continue
  [[ "$role" != "roles/orgpolicy.policyAdmin" ]] || fail "roles/orgpolicy.policyAdmin requires --organization-id and cannot be a project --role"
  unique_append "$role" PROJECT_ROLES
done

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
[[ -n "$PROJECT_NUMBER" ]] || fail "Unable to resolve project number for $PROJECT_ID"

if [[ -n "$ORGANIZATION_ID" ]]; then
  project_organization="$(gcloud projects get-ancestors "$PROJECT_ID" --filter='type=organization' --format='value(id)')"
  [[ "$project_organization" == "$ORGANIZATION_ID" ]] || fail "Project $PROJECT_ID is not in organization $ORGANIZATION_ID"
fi

readonly PROJECT_ID
readonly PROJECT_NUMBER
readonly SERVICE_ACCOUNT_EMAIL
readonly SERVICE_ACCOUNT_ID
readonly WORKLOAD_PROVIDER_NAME="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/providers/${PROVIDER_ID}"
readonly ATTRIBUTE_MAPPING="google.subject=assertion.sub,attribute.tfc_org=assertion.terraform_organization_name,attribute.tfc_workspace=assertion.terraform_workspace_name,attribute.tfc_run_phase=assertion.terraform_run_phase"
readonly ATTRIBUTE_CONDITION="$(provider_condition "$TFC_ORG" "${WORKSPACES[@]-}")"

log "Project ID: $PROJECT_ID"
log "Project Number: $PROJECT_NUMBER"
log "Service Account: $SERVICE_ACCOUNT_EMAIL"
log "TFC Org: $TFC_ORG"
log "Allowed Workspaces: ${WORKSPACES[*]}"
log "Workload Provider: $WORKLOAD_PROVIDER_NAME"

if [[ "$ENABLE_APIS" == "true" ]]; then
  log "Enabling bootstrap APIs"
  run gcloud services enable "${BOOTSTRAP_APIS[@]}" --project="$PROJECT_ID"
fi

if gcloud iam service-accounts describe "$SERVICE_ACCOUNT_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
  log "Service account already exists"
else
  [[ "$CREATE_SERVICE_ACCOUNT" == "true" ]] || fail "Service account does not exist and --no-create-service-account was set"
  log "Creating service account"
  run gcloud iam service-accounts create "$SERVICE_ACCOUNT_ID" \
    --project="$PROJECT_ID" \
    --display-name="Terraform Cloud run service account"
fi

if gcloud iam workload-identity-pools describe "$POOL_ID" --location="global" --project="$PROJECT_ID" >/dev/null 2>&1; then
  log "Workload Identity Pool already exists"
else
  log "Creating Workload Identity Pool"
  run gcloud iam workload-identity-pools create "$POOL_ID" \
    --location="global" \
    --project="$PROJECT_ID" \
    --display-name="$DEFAULT_PROVIDER_DISPLAY_NAME" \
    --description="$DEFAULT_PROVIDER_DESCRIPTION"
fi

if gcloud iam workload-identity-pools providers describe "$PROVIDER_ID" --location="global" --project="$PROJECT_ID" --workload-identity-pool="$POOL_ID" >/dev/null 2>&1; then
  current_attribute_condition="$(gcloud iam workload-identity-pools providers describe "$PROVIDER_ID" --location="global" --project="$PROJECT_ID" --workload-identity-pool="$POOL_ID" --format='value(attributeCondition)')"

  if [[ "$current_attribute_condition" == "$ATTRIBUTE_CONDITION" ]]; then
    log "OIDC provider already matches the requested workspace condition"
  else
    [[ "$ALLOW_PROVIDER_UPDATE" == "true" ]] || fail "Provider ${PROVIDER_ID} already exists with a different workspace condition. Use a unique --provider-id (preferred) or rerun with --allow-provider-update to modify it deliberately."

    log "Updating OIDC provider"
    run gcloud iam workload-identity-pools providers update-oidc "$PROVIDER_ID" \
      --location="global" \
      --project="$PROJECT_ID" \
      --workload-identity-pool="$POOL_ID" \
      --issuer-uri="https://app.terraform.io" \
      --attribute-mapping="$ATTRIBUTE_MAPPING" \
      --attribute-condition="$ATTRIBUTE_CONDITION"
  fi
else
  log "Creating OIDC provider"
  run gcloud iam workload-identity-pools providers create-oidc "$PROVIDER_ID" \
    --location="global" \
    --project="$PROJECT_ID" \
    --workload-identity-pool="$POOL_ID" \
    --display-name="$DEFAULT_PROVIDER_DISPLAY_NAME" \
    --description="$DEFAULT_PROVIDER_DESCRIPTION" \
    --issuer-uri="https://app.terraform.io" \
    --attribute-mapping="$ATTRIBUTE_MAPPING" \
    --attribute-condition="$ATTRIBUTE_CONDITION"
fi

for workspace in "${WORKSPACES[@]}"; do
  member="$(workspace_member "$PROJECT_NUMBER" "$POOL_ID" "$workspace")"
  log "Granting roles/iam.workloadIdentityUser to workspace ${workspace}"
  run gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT_EMAIL" \
    --project="$PROJECT_ID" \
    --role="roles/iam.workloadIdentityUser" \
    --member="$member"
done

if [[ "$RECONCILE_WORKSPACE_BINDINGS" == "true" ]]; then
  while IFS=$'\t' read -r role member; do
    [[ "$role" == "roles/iam.workloadIdentityUser" ]] || continue
    [[ "$member" == principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.tfc_workspace/* ]] || continue

    workspace="${member##*/}"
    if ! contains "$workspace" "${WORKSPACES[@]-}"; then
      log "Removing stale workspace impersonation binding for ${workspace}"
      run gcloud iam service-accounts remove-iam-policy-binding "$SERVICE_ACCOUNT_EMAIL" \
        --project="$PROJECT_ID" \
        --role="roles/iam.workloadIdentityUser" \
        --member="$member" \
        --quiet
    fi
  done < <(gcloud iam service-accounts get-iam-policy "$SERVICE_ACCOUNT_EMAIL" --project="$PROJECT_ID" --flatten='bindings[].members' --format='value(bindings.role,bindings.members)')
fi

for role in "${PROJECT_ROLES[@]-}"; do
  [[ -n "$role" ]] || continue
  log "Granting project role ${role}"
  run gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="$role" \
    --quiet
done

if [[ -n "$ORGANIZATION_ID" ]]; then
  log "Granting organization-policy administration on organization ${ORGANIZATION_ID}"
  run gcloud organizations add-iam-policy-binding "$ORGANIZATION_ID" \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/orgpolicy.policyAdmin" \
    --quiet
elif [[ "$ROLE_PROFILE" == "scale-deployments" || "$ROLE_PROFILE" == "scale-shared" ]]; then
  log "Organization-policy administration requires a separate organization grant. Set manage_org_policies=false only for a fresh project with externally managed or unavailable organization policies."
fi

if [[ "$RECONCILE_PROJECT_ROLES" == "true" ]]; then
  declare -a MANAGED_ROLE_CATALOG=()
  while IFS= read -r role; do
    [[ -n "$role" ]] || continue
    unique_append "$role" MANAGED_ROLE_CATALOG
  done < <(managed_roles_catalog)

  while IFS=$'\t' read -r role member; do
    [[ "$member" == "serviceAccount:${SERVICE_ACCOUNT_EMAIL}" ]] || continue
    contains "$role" "${MANAGED_ROLE_CATALOG[@]-}" || continue

    if ! contains "$role" "${PROJECT_ROLES[@]-}"; then
      log "Removing stale managed project role ${role}"
      run gcloud projects remove-iam-policy-binding "$PROJECT_ID" \
        --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
        --role="$role" \
        --quiet
    fi
  done < <(gcloud projects get-iam-policy "$PROJECT_ID" --flatten='bindings[].members' --format='value(bindings.role,bindings.members)')
fi

cat <<EOF

Terraform Cloud workspace environment variables:
  TFC_GCP_PROVIDER_AUTH=true
  TFC_GCP_PRINCIPAL_TYPE=service_account
  TFC_GCP_WORKLOAD_PROVIDER_NAME=${WORKLOAD_PROVIDER_NAME}
  TFC_GCP_RUN_SERVICE_ACCOUNT_EMAIL=${SERVICE_ACCOUNT_EMAIL}

Provider condition:
  ${ATTRIBUTE_CONDITION}

Next:
  1. Paste the four environment variables above into the Terraform Cloud workspace.
  2. Confirm the Terraform Cloud workspace name exactly matches: ${WORKSPACES[*]}
  3. Re-run the workspace plan/apply.

Notes:
  - By default this script uses one provider per workspace. That prevents one bootstrap run from rewriting another workspace's trust condition.
  - Use --allow-provider-update only when you intentionally want to change an existing provider's workspace allowlist.
  - Use --reconcile-workspace-bindings and/or --reconcile-project-roles to remove stale permissions instead of only adding new ones.
EOF
