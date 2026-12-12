variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

# Bootstrap-only secrets. Real app secrets live in Infisical; these enable the
# runtime to authenticate to Infisical at boot.
variable "infisical_client_id" {
  type      = string
  sensitive = true
}

variable "infisical_client_secret" {
  type      = string
  sensitive = true
}

variable "terraform_deployments_sa_email" {
  type        = string
  default     = null
  description = "Override the default Terraform deployments service account email to match the deployments workspace's TFC_GCP_RUN_SERVICE_ACCOUNT_EMAIL."
  validation {
    condition     = var.terraform_deployments_sa_email == null || can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z0-9-]+[.]iam[.]gserviceaccount[.]com$", var.terraform_deployments_sa_email))
    error_message = "Provide the Terraform deployments service account email without the serviceAccount: prefix."
  }
}
