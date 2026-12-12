provider "google" {
  project = var.project_id
  region  = var.region
}

locals {
  required_services = [
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
    "compute.googleapis.com",
    "run.googleapis.com",
    "cloudscheduler.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "sts.googleapis.com",
  ]
}

module "services" {
  source     = "../../modules/project_services"
  project_id = var.project_id
  services   = local.required_services
}

# Service accounts ------------------------------------------------------------
resource "google_service_account" "deployer" {
  project      = var.project_id
  account_id   = "ecomsaas-deployer"
  display_name = "EcomSaaS deployer (used by GitHub Actions via OIDC)"

  depends_on = [module.services]
}

resource "google_service_account" "api_runtime" {
  project      = var.project_id
  account_id   = "ecomsaas-api"
  display_name = "Cloud Run runtime SA for API"

  depends_on = [module.services]
}

resource "google_service_account" "worker_runtime" {
  project      = var.project_id
  account_id   = "ecomsaas-worker"
  display_name = "Compute Engine runtime SA for worker VM"

  depends_on = [module.services]
}

resource "google_service_account" "scheduler_invoker" {
  project      = var.project_id
  account_id   = "ecomsaas-scheduler"
  display_name = "Cloud Scheduler invoker for internal jobs"

  depends_on = [module.services]
}

# The GitHub deployer only rolls out the Cloud Run API image. Repository-scoped
# Artifact Registry writer is granted in the data layer, Cloud Run developer is
# granted on the API service in the deployments layer, and act-as is limited to
# the API runtime service account here.
resource "google_service_account_iam_member" "deployer_api_runtime_user" {
  service_account_id = google_service_account.api_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# GitHub OIDC -----------------------------------------------------------------
# Enforce the deployment ref and workflow in GCP, independently of editable
# workflow step conditions. Feature branches do not receive this identity.
module "github_oidc" {
  source = "../../modules/workload_identity_github"

  project_id            = var.project_id
  pool_id               = "github-pool"
  provider_id           = "github-provider"
  github_repository     = var.github_repository
  allowed_refs          = var.github_allowed_refs
  allowed_workflow_refs = length(var.github_allowed_workflow_refs) > 0 ? var.github_allowed_workflow_refs : ["${var.github_repository}/.github/workflows/deploy.yml@refs/heads/main"]
  allowed_workflow_path = "${var.github_repository}/.github/workflows/deploy.yml"
  service_account_email = google_service_account.deployer.email

  depends_on = [module.services]
}
