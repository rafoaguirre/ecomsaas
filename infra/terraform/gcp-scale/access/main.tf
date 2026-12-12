provider "google" {
  project = var.project_id
  region  = var.region
}

locals {
  is_prod = var.environment == "prod"

  required_services = [
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
    "compute.googleapis.com",
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "cloudtrace.googleapis.com",
    "cloudscheduler.googleapis.com",
    "vpcaccess.googleapis.com",
    "sts.googleapis.com",
    "certificatemanager.googleapis.com",
    "redis.googleapis.com",
    "servicenetworking.googleapis.com",
    "binaryauthorization.googleapis.com",
    "containeranalysis.googleapis.com",
    "orgpolicy.googleapis.com",
    "networksecurity.googleapis.com",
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
  display_name = "EcomSaaS deployer (${var.environment})"
  depends_on   = [module.services]
}

resource "google_service_account" "api_runtime" {
  project      = var.project_id
  account_id   = "ecomsaas-api"
  display_name = "Cloud Run API runtime (${var.environment})"
  depends_on   = [module.services]
}

resource "google_service_account" "worker_runtime" {
  project      = var.project_id
  account_id   = "ecomsaas-worker"
  display_name = "Cloud Run Worker runtime (${var.environment})"
  depends_on   = [module.services]
}

resource "google_service_account" "scheduler_invoker" {
  project      = var.project_id
  account_id   = "ecomsaas-scheduler"
  display_name = "Cloud Scheduler invoker (${var.environment})"
  depends_on   = [module.services]
}

# The GitHub deployer rolls out the Cloud Run API image only. Terraform Cloud
# run identities keep the broader infra privileges for network, Redis, org
# policy, Binary Authorization, and similar control-plane changes.
resource "google_service_account_iam_member" "deployer_api_runtime_user" {
  service_account_id = google_service_account.api_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# GitHub OIDC -----------------------------------------------------------------
module "github_oidc" {
  source                = "../../modules/workload_identity_github"
  project_id            = var.project_id
  pool_id               = "github-pool"
  provider_id           = "github-provider-${var.environment}"
  github_repository     = var.github_repository
  allowed_refs          = var.github_allowed_refs
  allowed_workflow_refs = length(var.github_allowed_workflow_refs) > 0 ? var.github_allowed_workflow_refs : ["${var.github_repository}/.github/workflows/deploy.yml@refs/heads/main"]
  service_account_email = google_service_account.deployer.email
  depends_on            = [module.services]
}
