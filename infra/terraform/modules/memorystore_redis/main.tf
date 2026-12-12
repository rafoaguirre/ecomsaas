terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Memorystore for Redis (private IP via Private Services Access).
# The instance is reachable only from peers of the supplied VPC — the worker VM
# (same VPC) and Cloud Run via Serverless VPC Connector.

variable "project_id" { type = string }
variable "region" { type = string }

variable "name" {
  type        = string
  default     = "ecomsaas-redis"
  description = "Memorystore instance name."
}

variable "network_id" {
  type        = string
  description = "Self link / ID of the VPC the instance peers with."
}

variable "tier" {
  type    = string
  default = "BASIC"
  validation {
    condition     = contains(["BASIC", "STANDARD_HA"], var.tier)
    error_message = "tier must be BASIC or STANDARD_HA."
  }
}

variable "memory_size_gb" {
  type    = number
  default = 1
}

variable "redis_version" {
  type    = string
  default = "REDIS_7_2"
}

variable "auth_enabled" {
  type    = bool
  default = true
}

variable "transit_encryption_mode" {
  type    = string
  default = "SERVER_AUTHENTICATION"
}

variable "psa_address_name" {
  type        = string
  default     = "ecomsaas-redis-psa"
  description = "Reserved global address used by the Service Networking peering."
}

variable "psa_prefix_length" {
  type    = number
  default = 16
}

variable "labels" {
  type    = map(string)
  default = {}
}

# Reserved IP range for Service Networking peering with Memorystore. Memorystore
# Basic uses Private Services Access by default — this is the conventional path.
resource "google_compute_global_address" "psa" {
  project       = var.project_id
  name          = var.psa_address_name
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = var.psa_prefix_length
  network       = var.network_id
}

resource "google_service_networking_connection" "psa" {
  network                 = var.network_id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.psa.name]
}

resource "google_redis_instance" "this" {
  project        = var.project_id
  region         = var.region
  name           = var.name
  tier           = var.tier
  memory_size_gb = var.memory_size_gb
  redis_version  = var.redis_version

  authorized_network      = var.network_id
  connect_mode            = "PRIVATE_SERVICE_ACCESS"
  auth_enabled            = var.auth_enabled
  transit_encryption_mode = var.transit_encryption_mode

  labels = var.labels

  depends_on = [google_service_networking_connection.psa]
}

output "host" {
  value = google_redis_instance.this.host
}

output "port" {
  value = google_redis_instance.this.port
}

output "auth_string" {
  value     = google_redis_instance.this.auth_string
  sensitive = true
}

output "server_ca_cert" {
  value     = try(google_redis_instance.this.server_ca_certs[0].cert, "")
  sensitive = true
}

output "instance_id" {
  value = google_redis_instance.this.id
}
