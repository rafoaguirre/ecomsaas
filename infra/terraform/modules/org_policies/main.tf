terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Project policy overrides still require organization-policy administration.
# Existing policies stay managed by default. Disabling plans removal of those
# overrides, so established environments need a deliberate ownership handoff.

variable "project_id" { type = string }

variable "enabled" {
  type        = bool
  default     = true
  description = "Manage project policy overrides. Existing managed policies require an explicit ownership handoff before disabling."
}

variable "boolean_constraints" {
  type        = map(bool)
  description = "Boolean org policies. true = enforce, false = explicitly disable."
  default = {
    "iam.disableServiceAccountKeyCreation" = true
    "iam.disableServiceAccountKeyUpload"   = true
    "compute.requireOsLogin"               = true
    "compute.skipDefaultNetworkCreation"   = true
    "compute.disableSerialPortAccess"      = true
    "storage.uniformBucketLevelAccess"     = true
    "storage.publicAccessPrevention"       = true
    "sql.restrictPublicIp"                 = true
  }
}

resource "google_project_organization_policy" "boolean" {
  for_each = var.enabled ? var.boolean_constraints : {}

  project    = var.project_id
  constraint = startswith(each.key, "constraints/") ? each.key : "constraints/${each.key}"

  boolean_policy {
    enforced = each.value
  }
}
