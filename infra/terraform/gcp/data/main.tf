provider "google" {
  project = var.project_id
  region  = var.region
}

data "terraform_remote_state" "access" {
  backend = "remote"
  config = {
    organization = "rafoaguirre"
    workspaces = {
      name = "ecomsaas-gcp-access-demo"
    }
  }
}

locals {
  deployments_sa_email = coalesce(
    var.terraform_deployments_sa_email,
    "tfc-gcp-deployments-demo@${var.project_id}.iam.gserviceaccount.com"
  )

  # Demo stack runs API only — no worker, so only the API SA needs Infisical
  # bootstrap credentials. Keep this list minimal (least-privilege).
  bootstrap_secret_accessors = [
    "serviceAccount:ecomsaas-api@${var.project_id}.iam.gserviceaccount.com",
  ]
}

module "registry" {
  source = "../../modules/artifact_registry"

  project_id    = var.project_id
  location      = var.region
  repository_id = "ecomsaas-images"
  description   = "EcomSaaS demo images"
  labels = {
    stack = "gcp"
    env   = "demo"
  }
  keep_recent_versions = 3
}

module "bootstrap_secrets" {
  source = "../../modules/secret_manager"

  project_id = var.project_id
  labels = {
    stack = "gcp"
    env   = "demo"
  }
  secret_names         = ["INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"]
  initial_secret_names = ["INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"]
  initial_secret_values = {
    "INFISICAL_CLIENT_ID"     = var.infisical_client_id
    "INFISICAL_CLIENT_SECRET" = var.infisical_client_secret
  }
}

resource "google_secret_manager_secret_iam_member" "bootstrap_access" {
  for_each = {
    for binding in flatten([
      for secret_name, secret_id in module.bootstrap_secrets.secret_resource_ids : [
        for member in local.bootstrap_secret_accessors : {
          key       = "${secret_name}:${member}"
          secret_id = secret_id
          member    = member
        }
      ]
    ]) : binding.key => binding
  }

  project   = var.project_id
  secret_id = each.value.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = each.value.member
}

# The Terraform identity must read the image to create the initial Cloud Run
# service, independently of the runtime and the GitHub image publisher.
resource "google_artifact_registry_repository_iam_member" "terraform_deployments_reader" {
  project    = var.project_id
  location   = var.region
  repository = module.registry.repository_id
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${local.deployments_sa_email}"
}

resource "google_artifact_registry_repository_iam_member" "deployer_writer" {
  project    = var.project_id
  location   = var.region
  repository = module.registry.repository_id
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${data.terraform_remote_state.access.outputs.deployer_service_account_email}"
}

resource "google_artifact_registry_repository_iam_member" "api_runtime_reader" {
  project    = var.project_id
  location   = var.region
  repository = module.registry.repository_id
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${data.terraform_remote_state.access.outputs.api_runtime_service_account_email}"
}
