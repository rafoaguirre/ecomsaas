variable "project_id" {
  type        = string
  description = "GCP project for this environment."
}

variable "environment" {
  type        = string
  description = "dev | stage | prod"
  validation {
    condition     = contains(["dev", "stage", "prod"], var.environment)
    error_message = "environment must be dev, stage, or prod."
  }
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "github_repository" {
  type        = string
  description = "Owner/repo for GitHub Actions OIDC."
}

variable "github_allowed_refs" {
  type        = list(string)
  default     = ["refs/heads/main"]
  description = "Allowed Git refs for GitHub OIDC impersonation."
}

variable "github_allowed_workflow_refs" {
  type        = list(string)
  default     = []
  description = "Optional allowlist of workflow file refs for GitHub OIDC impersonation. Empty means only .github/workflows/deploy.yml on refs/heads/main is trusted."
}
