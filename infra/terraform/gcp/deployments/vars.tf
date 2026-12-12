variable "project_id" {
  type = string
}

variable "region" {
  type        = string
  default     = "us-central1"
  description = "Cloud Run region (and worker VM region for free-tier eligibility)."
}

variable "zone" {
  type        = string
  default     = "us-central1-a"
  description = "Legacy demo zone input retained for compatibility with existing workspaces."
}

variable "api_image_digest" {
  type        = string
  default     = null
  description = "Verified API image digest for initial Cloud Run creation. Overrides api_image_tag. CI owns subsequent image changes."
  validation {
    condition     = var.api_image_digest == null || can(regex("^sha256:[0-9a-f]{64}$", var.api_image_digest))
    error_message = "Use the sha256:<64 lowercase hex digits> digest from the published API image."
  }
}

variable "api_image_tag" {
  type        = string
  default     = "latest"
  description = "Legacy bootstrap tag used when api_image_digest is omitted."
}

variable "worker_image_tag" {
  type    = string
  default = "latest"
}

variable "scheduler_jobs" {
  description = "Map of job name => cron schedule + relative URL invoked on the API."
  type = map(object({
    schedule = string
    path     = string
  }))
  default = {
    "payment-reconciliation" = {
      schedule = "0 * * * *"
      path     = "/internal/jobs/payment-reconciliation"
    }
    "low-stock-alert" = {
      schedule = "0 6 * * *"
      path     = "/internal/jobs/low-stock"
    }
    "stale-order-cleanup" = {
      schedule = "0 3 * * *"
      path     = "/internal/jobs/stale-orders"
    }
  }
}

# Cloudflare ------------------------------------------------------------------
variable "cloudflare_api_token" {
  type      = string
  default   = null
  sensitive = true
}

variable "cloudflare_zone_id" {
  type    = string
  default = null
}

variable "public_base_domain" {
  type        = string
  default     = null
  description = "Omit for the native Cloud Run URL. Set with Cloudflare credentials to manage api.<base>."
  validation {
    condition     = var.public_base_domain == null || can(regex("^[^[:space:]/.]+([.][^[:space:]/.]+)+$", var.public_base_domain))
    error_message = "Provide a domain without a protocol, path, or trailing dot, or omit public_base_domain."
  }
}

variable "remove_custom_domain" {
  type        = bool
  default     = false
  description = "Set only while retiring an existing custom hostname. Omit public_base_domain and retain both Cloudflare inputs for that apply."
}

variable "infisical_project_id" {
  type        = string
  description = "Infisical project ID used by the runtime bootstrap."
}

variable "infisical_environment" {
  type        = string
  default     = "demo"
  description = "Infisical environment slug used by the runtime bootstrap."
}

variable "infisical_secret_path" {
  type        = string
  default     = "/"
  description = "Infisical secret path loaded at runtime."
}

variable "infisical_site_url" {
  type        = string
  default     = ""
  description = "Optional Infisical site URL for self-hosted or non-default API endpoints."
}

# Non-secret env passthrough for both api and worker.
variable "shared_env" {
  type    = map(string)
  default = {}
}
