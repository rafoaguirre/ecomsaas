terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Container-Optimized OS VM intended to host a single long-running container.
# The lightweight stack keeps the default free-tier shape; the scale stack can
# override sizing while reusing the same runtime/bootstrap behavior.

variable "project_id" {
  type = string
}

variable "region" {
  type        = string
  description = "Must be us-west1, us-central1, or us-east1 to qualify for the e2-micro free tier."
}

variable "zone" {
  type = string
}

variable "machine_type" {
  type    = string
  default = "e2-micro"
}

variable "boot_disk_size_gb" {
  type    = number
  default = 30
}

variable "boot_disk_type" {
  type    = string
  default = "pd-standard"
}

variable "name" {
  type    = string
  default = "worker-host"
}

variable "service_account_email" {
  type = string
}

variable "network_name" {
  type        = string
  default     = null
  description = "Optional custom VPC name. Defaults to <name>-net."
}

variable "subnetwork_name" {
  type        = string
  default     = null
  description = "Optional custom subnetwork name. Defaults to <name>-subnet."
}

variable "subnetwork_cidr" {
  type        = string
  default     = "10.42.0.0/24"
  description = "CIDR range for the dedicated worker subnet."
}

variable "assign_public_ip" {
  type        = bool
  default     = true
  description = "Whether to assign an ephemeral external IP for outbound internet access."
}

variable "enable_iap_ssh" {
  type        = bool
  default     = false
  description = "Whether to allow SSH from Google IAP. Disabled by default to keep the worker dark."
}

variable "container_image" {
  type        = string
  description = "Image URI for the worker container."
}

variable "container_env" {
  type    = map(string)
  default = {}
}

variable "secret_env" {
  description = "Map of env var name => Secret Manager secret ID, fetched at boot via COS toolbox + gcloud."
  type        = map(string)
  default     = {}
}

variable "labels" {
  type    = map(string)
  default = {}
}

locals {
  resolved_network_name    = coalesce(var.network_name, "${var.name}-net")
  resolved_subnetwork_name = coalesce(var.subnetwork_name, "${var.name}-subnet")
  env_file_lines           = join("\n", [for k, v in var.container_env : "${k}=${v}"])
  secret_fetch_lines = join("\n", [
    for k, v in var.secret_env :
    "fetch_secret '${k}' '${v}'"
  ])

  startup_script = templatefile("${path.module}/startup.sh.tftpl", {
    env_file_lines     = local.env_file_lines
    secret_fetch_lines = local.secret_fetch_lines
    region             = var.region
    container_image    = var.container_image
  })
}

resource "google_compute_network" "worker" {
  project                 = var.project_id
  name                    = local.resolved_network_name
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "worker" {
  project                  = var.project_id
  name                     = local.resolved_subnetwork_name
  region                   = var.region
  network                  = google_compute_network.worker.id
  ip_cidr_range            = var.subnetwork_cidr
  private_ip_google_access = true
}

resource "google_compute_firewall" "iap_ssh" {
  count   = var.enable_iap_ssh ? 1 : 0
  project = var.project_id
  name    = "${var.name}-allow-iap-ssh"
  network = google_compute_network.worker.name

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }

  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["ecomsaas-worker"]
}

resource "google_compute_instance" "worker" {
  project      = var.project_id
  name         = var.name
  zone         = var.zone
  machine_type = var.machine_type
  labels       = var.labels

  boot_disk {
    initialize_params {
      # Container-Optimized OS = small footprint + free Docker.
      image = "projects/cos-cloud/global/images/family/cos-stable"
      size  = var.boot_disk_size_gb
      type  = var.boot_disk_type
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.worker.id

    dynamic "access_config" {
      for_each = var.assign_public_ip ? [1] : []
      content {
        # Ephemeral IP keeps outbound internet access without adding a static-IP charge.
      }
    }
  }

  service_account {
    email  = var.service_account_email
    scopes = ["cloud-platform"]
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  # Unlike metadata["startup-script"], the provider recreates the instance when
  # this changes. Image/env updates therefore replace and boot the worker with
  # the requested configuration instead of silently leaving an old container.
  metadata_startup_script = local.startup_script

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  tags = ["ecomsaas-worker"]

  allow_stopping_for_update = true
}

output "instance_name" {
  value = google_compute_instance.worker.name
}

output "network_id" {
  value = google_compute_network.worker.id
}

output "network_name" {
  value = google_compute_network.worker.name
}

output "network_self_link" {
  value = google_compute_network.worker.self_link
}

output "subnetwork_id" {
  value = google_compute_subnetwork.worker.id
}

output "subnetwork_name" {
  value = google_compute_subnetwork.worker.name
}

output "subnetwork_self_link" {
  value = google_compute_subnetwork.worker.self_link
}
