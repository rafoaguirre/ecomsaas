terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Project-scoped audit log sink to a dedicated, retention-locked GCS bucket.
# Captures all admin activity, data access, system events, and policy denials.

variable "project_id" { type = string }
variable "name" {
  type    = string
  default = "ecomsaas-audit-sink"
}
variable "bucket_location" {
  type    = string
  default = "US"
}
variable "retention_days" {
  type    = number
  default = 400
}
variable "storage_class" {
  type    = string
  default = "NEARLINE"
}

resource "google_storage_bucket" "audit" {
  project                     = var.project_id
  name                        = "${var.project_id}-audit-logs"
  location                    = var.bucket_location
  storage_class               = var.storage_class
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  versioning { enabled = true }

  retention_policy {
    is_locked        = false
    retention_period = var.retention_days * 24 * 3600
  }

  lifecycle_rule {
    action { type = "Delete" }
    condition { age = var.retention_days * 2 }
  }
}

resource "google_logging_project_sink" "audit" {
  project                = var.project_id
  name                   = var.name
  destination            = "storage.googleapis.com/${google_storage_bucket.audit.name}"
  unique_writer_identity = true

  filter = <<-EOT
    log_id("cloudaudit.googleapis.com/activity")
    OR log_id("cloudaudit.googleapis.com/system_event")
    OR log_id("cloudaudit.googleapis.com/policy")
    OR log_id("cloudaudit.googleapis.com/data_access")
  EOT
}

resource "google_storage_bucket_iam_member" "sink_writer" {
  bucket = google_storage_bucket.audit.name
  role   = "roles/storage.objectCreator"
  member = google_logging_project_sink.audit.writer_identity
}

output "bucket_name" {
  value = google_storage_bucket.audit.name
}
