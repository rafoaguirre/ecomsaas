terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Serverless VPC Access connector — lets Cloud Run reach private resources
# (e.g. Memorystore for Redis) on the supplied VPC.

variable "project_id" { type = string }
variable "region" { type = string }
variable "network_name" {
  type        = string
  description = "VPC network name (not self_link) the connector attaches to."
}
variable "name" {
  type    = string
  default = "ecomsaas-vpcconn"
  validation {
    condition     = length(var.name) <= 25
    error_message = "Connector name must be <= 25 characters."
  }
}
variable "ip_cidr_range" {
  type        = string
  default     = "10.43.0.0/28"
  description = "Unused /28 range for the connector. Must not overlap the VPC subnets."
}
variable "min_instances" {
  type    = number
  default = 2
}
variable "max_instances" {
  type    = number
  default = 3
}
variable "machine_type" {
  type    = string
  default = "e2-micro"
}

resource "google_vpc_access_connector" "this" {
  project       = var.project_id
  region        = var.region
  name          = var.name
  network       = var.network_name
  ip_cidr_range = var.ip_cidr_range
  min_instances = var.min_instances
  max_instances = var.max_instances
  machine_type  = var.machine_type
}

output "id" {
  value = google_vpc_access_connector.this.id
}

output "name" {
  value = google_vpc_access_connector.this.name
}
