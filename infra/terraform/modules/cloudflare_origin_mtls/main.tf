terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 5.0"
    }
  }
}

variable "project_id" {
  type = string
}

variable "name_prefix" {
  type        = string
  description = "Prefix used to derive the TrustConfig and ServerTlsPolicy names."
}

variable "trust_anchor_pem" {
  type        = string
  sensitive   = true
  description = "PEM-encoded Cloudflare Authenticated Origin Pull CA certificate. This is a public CA certificate, but it is still marked sensitive to avoid noisy plans."
}

variable "labels" {
  type    = map(string)
  default = {}
}

resource "google_certificate_manager_trust_config" "cloudflare" {
  provider    = google-beta
  project     = var.project_id
  name        = "${var.name_prefix}-trust"
  description = "Trust anchor for Cloudflare Authenticated Origin Pulls"
  location    = "global"
  labels      = var.labels

  trust_stores {
    trust_anchors {
      pem_certificate = var.trust_anchor_pem
    }
  }
}

resource "google_network_security_server_tls_policy" "cloudflare" {
  provider    = google-beta
  project     = var.project_id
  name        = "${var.name_prefix}-server-tls"
  description = "Require valid Cloudflare Authenticated Origin Pull client certificates"
  location    = "global"
  allow_open  = false
  labels      = var.labels

  mtls_policy {
    client_validation_mode         = "REJECT_INVALID"
    client_validation_trust_config = google_certificate_manager_trust_config.cloudflare.id
  }
}

output "server_tls_policy_id" {
  value = google_network_security_server_tls_policy.cloudflare.id
}

output "trust_config_id" {
  value = google_certificate_manager_trust_config.cloudflare.id
}