terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

variable "project_id" {
  type = string
}

variable "location" {
  type        = string
  description = "Region for the Artifact Registry repository (e.g. us-central1)."
}

variable "repository_id" {
  type        = string
  description = "Repository ID, e.g. ecomsaas-images."
}

variable "description" {
  type    = string
  default = "Container images for EcomSaaS"
}

variable "labels" {
  type    = map(string)
  default = {}
}

# Retention bounds release history; storage still depends on image size.
variable "keep_recent_versions" {
  type        = number
  default     = 5
  description = "Number of most-recent image versions to retain per package."
}

resource "google_artifact_registry_repository" "this" {
  project       = var.project_id
  location      = var.location
  repository_id = var.repository_id
  description   = var.description
  format        = "DOCKER"
  labels        = var.labels

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = var.keep_recent_versions
    }
  }

  cleanup_policies {
    id     = "delete-old-releases"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "2592000s" # 30-day rollback window, including commit-tagged releases.
    }
  }

  cleanup_policies {
    id     = "keep-deployed"
    action = "KEEP"
    condition {
      tag_state    = "TAGGED"
      tag_prefixes = ["deployed-", "rollback-"]
    }
  }
}

output "repository_id" {
  value = google_artifact_registry_repository.this.repository_id
}

output "repository_url" {
  value = "${var.location}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.this.repository_id}"
}
