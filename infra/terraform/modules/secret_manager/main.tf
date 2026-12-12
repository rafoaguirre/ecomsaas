terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Lightweight wrapper to declare bootstrap secrets only (e.g. the Infisical
# machine-identity client ID/secret pair). App secrets live in Infisical itself.

variable "project_id" {
  type = string
}

variable "secret_names" {
  description = "Non-sensitive names of the secret containers to create."
  type        = set(string)
}

variable "initial_secret_names" {
  description = "Non-sensitive names to initialize. Omit a name to create its container without a version."
  type        = set(string)
  default     = []
}

variable "initial_secret_values" {
  description = "Initial values, indexed by initial_secret_names. Values never determine resource membership."
  type        = map(string)
  sensitive   = true
  default     = {}
}

variable "labels" {
  type    = map(string)
  default = {}
}

resource "google_secret_manager_secret" "this" {
  for_each = var.secret_names

  project   = var.project_id
  secret_id = each.value
  labels    = var.labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "initial" {
  for_each = var.initial_secret_names

  secret      = google_secret_manager_secret.this[each.key].id
  secret_data = var.initial_secret_values[each.key]
}

output "secret_ids" {
  value = { for k, s in google_secret_manager_secret.this : k => s.secret_id }
}

output "secret_resource_ids" {
  value = { for k, s in google_secret_manager_secret.this : k => s.id }
}
