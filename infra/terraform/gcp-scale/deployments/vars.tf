variable "project_id" {
  type = string
}

variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "stage", "prod"], var.environment)
    error_message = "environment must be dev, stage, or prod."
  }
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "zone" {
  type        = string
  default     = "us-central1-a"
  description = "Compute Engine zone for the worker VM."
}

variable "api_image_tag" {
  type    = string
  default = "latest"
}

variable "worker_image_tag" {
  type    = string
  default = "latest"
}

variable "cloudflare_api_token" {
  type      = string
  sensitive = true
}

variable "cloudflare_zone_id" {
  type = string
}

variable "public_base_domain" {
  type        = string
  description = "Base public domain under which public apps are derived, e.g. ecomsaas.example.com. The API will use api.<base>."
}

variable "infisical_project_id" {
  type        = string
  description = "Infisical project ID used by the runtime bootstrap."
}

variable "infisical_environment" {
  type        = string
  default     = null
  description = "Optional Infisical environment slug override. Defaults to the deployment environment. Use a separately scoped machine identity for each environment."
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

variable "shared_env" {
  type    = map(string)
  default = {}
}

# Sizing knobs - prod gets bigger.
variable "api_min_instances" {
  type    = number
  default = 0
}

variable "api_max_instances" {
  type    = number
  default = 10
}

variable "worker_machine_type" {
  type        = string
  default     = "e2-small"
  description = "Machine type for the long-running BullMQ worker VM."
}

variable "worker_boot_disk_size_gb" {
  type        = number
  default     = 30
  description = "Boot disk size for the worker VM."
}

variable "worker_assign_public_ip" {
  type        = bool
  default     = false
  description = "Whether the worker VM gets an ephemeral external IP. Defaults to false; outbound traffic flows through Cloud NAT (provisioned by this stack) to keep the VM private."
}

variable "worker_enable_iap_ssh" {
  type        = bool
  default     = true
  description = "Allow SSH from Google IAP (35.235.240.0/20). Required for break-glass access when public IP is disabled."
}

variable "redis_memory_size_gb" {
  type        = number
  default     = 1
  description = "Memorystore instance size in GiB."
}

variable "vpc_connector_cidr" {
  type        = string
  default     = "10.43.0.0/28"
  description = "Unused /28 for the Serverless VPC Connector. Must not overlap the worker subnet."
}

variable "api_rate_limit_per_min" {
  type        = number
  default     = 600
  description = "Cloud Armor per-IP rate limit in requests/minute. Set 0 to disable."
}

variable "alert_email" {
  type        = string
  description = "Recipient email for monitoring alerts (uptime, SLO burn, saturation, Redis memory, Cloud Armor blocks)."
}

variable "enable_mtls" {
  type        = bool
  default     = false
  description = "Enable Cloudflare Authenticated Origin Pulls (mTLS) on the LB. When true, either server_tls_policy_id must reference an existing ServerTlsPolicy or cloudflare_aop_root_ca_pem must be supplied so Terraform can provision the TrustConfig + ServerTlsPolicy."
}

variable "server_tls_policy_id" {
  type        = string
  default     = null
  description = "Full resource ID of a pre-existing ServerTlsPolicy that trusts Cloudflare's origin CA. If omitted and enable_mtls=true, Terraform will create one when cloudflare_aop_root_ca_pem is set."
}

variable "cloudflare_aop_root_ca_pem" {
  type        = string
  default     = null
  sensitive   = true
  description = "PEM-encoded Cloudflare Authenticated Origin Pull CA certificate. Used to provision Certificate Manager TrustConfig + ServerTlsPolicy when enable_mtls=true and server_tls_policy_id is not supplied."
}

variable "prepare_binary_authorization" {
  type        = bool
  default     = false
  description = "Provision the attestor and admission policy before enabling enforcement on Cloud Run."
}

variable "enable_binary_authorization" {
  type        = bool
  default     = false
  description = "Enable Binary Authorization attestor + enforce policy for this project. Kept opt-in until CI image attestation is configured end-to-end."
}

variable "manage_org_policies" {
  type        = bool
  default     = true
  description = "Manage project organization-policy overrides using organization-scoped permissions. Set false for a fresh org-less project or external policy management. Keep true for existing managed policies until ownership is deliberately transferred."
}

variable "binary_authorization_signer_public_key_pem" {
  type        = string
  default     = null
  sensitive   = true
  description = "PKIX PEM public key used by the Binary Authorization attestor. Required when preparing or enforcing Binary Authorization."
}

variable "binary_authorization_signer_key_id" {
  type        = string
  default     = null
  description = "Identifier recorded for the Binary Authorization public key (typically the KMS key version resource name). Required when preparing or enforcing Binary Authorization."
}

variable "binary_authorization_signer_signature_algorithm" {
  type        = string
  default     = "RSA_PSS_2048_SHA256"
  description = "Signature algorithm used by the Binary Authorization signer."
}

variable "scheduler_jobs" {
  description = "Map of job name => cron schedule + relative URL invoked on the API."
  type = map(object({
    schedule = string
    path     = string
  }))
  default = {
    "low-stock-alert" = {
      schedule = "0 9 * * *"
      path     = "/internal/jobs/low-stock"
    }
    "stale-order-cleanup" = {
      schedule = "30 3 * * *"
      path     = "/internal/jobs/stale-orders"
    }
    "payment-reconciliation" = {
      schedule = "0 * * * *"
      path     = "/internal/jobs/payment-reconciliation"
    }
  }
}
