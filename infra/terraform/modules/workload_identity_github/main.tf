terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Provision a Workload Identity Pool + provider that lets a specific GitHub repo
# impersonate a GCP service account from GitHub Actions without long-lived keys.

variable "project_id" {
  type = string
}

variable "pool_id" {
  type        = string
  description = "Workload identity pool ID, e.g. github-pool."
}

variable "provider_id" {
  type        = string
  description = "Workload identity provider ID, e.g. github-provider."
}

variable "github_repository" {
  type        = string
  description = "Owner/repo pair authorised to impersonate, e.g. user/ecomsaas."
}

variable "allowed_refs" {
  type        = list(string)
  default     = ["refs/heads/main"]
  description = "Allowed Git refs for the OIDC trust. Defaults to the protected main branch only."
  validation {
    condition     = length(var.allowed_refs) > 0
    error_message = "An explicit Git ref allowlist is required for a deployment identity."
  }
}

variable "allowed_workflow_refs" {
  type        = list(string)
  default     = []
  description = "Optional allowlist of workflow file refs, e.g. owner/repo/.github/workflows/deploy.yml@refs/heads/main."
}

variable "allowed_workflow_path" {
  type        = string
  default     = ""
  description = "Optional ordinary-workflow path (e.g. owner/repo/.github/workflows/deploy.yml). The ref must also satisfy allowed_refs."
}

variable "service_account_email" {
  type        = string
  description = "Service account that GitHub Actions will impersonate."
}

locals {
  quoted_refs          = [for ref in var.allowed_refs : jsonencode(ref)]
  quoted_workflow_refs = [for workflow_ref in var.allowed_workflow_refs : jsonencode(workflow_ref)]

  attribute_conditions = compact([
    "attribute.repository == ${jsonencode(var.github_repository)}",
    length(local.quoted_refs) > 0 ? "attribute.ref in [${join(", ", local.quoted_refs)}]" : "",
    length(local.quoted_workflow_refs) > 0 ? "attribute.workflow_ref in [${join(", ", local.quoted_workflow_refs)}]" : "",
    var.allowed_workflow_path != "" ? "attribute.workflow_ref.startsWith(${jsonencode("${var.allowed_workflow_path}@")})" : "",
  ])
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = var.pool_id
  display_name              = "GitHub Actions"
  description               = "OIDC pool for GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = var.provider_id
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"         = "assertion.sub"
    "attribute.repository"   = "assertion.repository"
    "attribute.ref"          = "assertion.ref"
    "attribute.workflow_ref" = "assertion.workflow_ref"
  }

  attribute_condition = join(" && ", local.attribute_conditions)

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "github_impersonation" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${var.service_account_email}"
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

output "provider_name" {
  value = google_iam_workload_identity_pool_provider.github.name
}
