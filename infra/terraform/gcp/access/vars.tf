variable "project_id" {
  type        = string
  description = "GCP project ID for the demo stack."
}

variable "region" {
  type        = string
  default     = "us-central1"
  description = "Free-tier eligible region."
}

variable "github_repository" {
  type        = string
  description = "Owner/repo for GitHub Actions OIDC, e.g. user/ecomsaas."
}

variable "github_allowed_refs" {
  type        = list(string)
  default     = ["refs/heads/main"]
  description = "Allowed Git refs for the deployment identity. Keep restricted to protected deployment refs."
}

variable "github_allowed_workflow_refs" {
  type        = list(string)
  default     = []
  description = "Optional allowlist of fully-qualified workflow refs. Empty defaults to deploy.yml on main."
}
