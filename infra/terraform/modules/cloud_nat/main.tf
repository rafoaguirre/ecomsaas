terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Cloud NAT for a single VPC. Lets private VMs reach the public internet
# (image pulls, OIDC token endpoints, Resend API, etc.) without an external IP.

variable "project_id" { type = string }
variable "region" { type = string }
variable "network_name" { type = string }
variable "name" {
  type    = string
  default = "ecomsaas-nat"
}
variable "router_name" {
  type    = string
  default = "ecomsaas-router"
}

resource "google_compute_router" "this" {
  project = var.project_id
  region  = var.region
  name    = var.router_name
  network = var.network_name
}

resource "google_compute_router_nat" "this" {
  project                            = var.project_id
  region                             = var.region
  name                               = var.name
  router                             = google_compute_router.this.name
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}

output "router_name" {
  value = google_compute_router.this.name
}

output "nat_name" {
  value = google_compute_router_nat.this.name
}
