terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# External HTTPS Load Balancer fronting a Cloud Run service via a Serverless
# Network Endpoint Group, protected by Cloud Armor.
#
# This module is the enforcement boundary that turns Cloudflare from a passive
# proxy into a true origin shield: combine with
# `cloud_run_service.ingress = INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER` and the
# *.run.app URL becomes unreachable from the public internet.
#
# Cloud Armor allowlist defaults to the published Cloudflare IPv4 / IPv6 CIDRs
# (see https://www.cloudflare.com/ips/). Override `cloudflare_ip_ranges_v4` /
# `_v6` from the calling stack and refresh periodically.

variable "project_id" { type = string }
variable "region" { type = string }

variable "name" {
  type    = string
  default = "ecomsaas-api"
}

variable "cloud_run_service_name" {
  type        = string
  description = "Existing Cloud Run service name to attach via Serverless NEG."
}

variable "domains" {
  type        = list(string)
  description = "FQDNs the managed SSL certificate will cover."
  validation {
    condition     = length(var.domains) > 0
    error_message = "At least one domain is required."
  }
}

variable "cloudflare_ip_ranges_v4" {
  type        = list(string)
  description = "Cloudflare IPv4 CIDRs allowed at the LB edge."
  default = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
  ]
}

variable "cloudflare_ip_ranges_v6" {
  type        = list(string)
  description = "Cloudflare IPv6 CIDRs allowed at the LB edge."
  default = [
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
  ]
}

variable "enable_managed_waf" {
  type        = bool
  default     = true
  description = "Attach Google's preconfigured SQLi + XSS WAF rules."
}

variable "rate_limit_threshold" {
  type        = number
  default     = 600
  description = "Per-IP requests per minute before throttle. Set 0 to disable."
}

variable "enable_mtls" {
  type        = bool
  default     = false
  description = "Require Cloudflare Authenticated Origin Pulls (mTLS) at the LB. When true, server_tls_policy_id must reference a ServerTlsPolicy that trusts Cloudflare's origin CA. Provision the policy via the google-beta provider in the calling stack (resource is not in stable hashicorp/google)."
}

variable "server_tls_policy_id" {
  type        = string
  default     = null
  description = "Full resource ID of a networksecurity.googleapis.com/ServerTlsPolicy. Required when enable_mtls = true."
}

# --- Static external IP for the LB ------------------------------------------
resource "google_compute_global_address" "lb" {
  project = var.project_id
  name    = "${var.name}-lb-ip"
}

# --- Serverless NEG ---------------------------------------------------------
resource "google_compute_region_network_endpoint_group" "serverless" {
  project               = var.project_id
  region                = var.region
  name                  = "${var.name}-neg"
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = var.cloud_run_service_name
  }
}

# --- Cloud Armor ------------------------------------------------------------
locals {
  v4_chunks = chunklist(var.cloudflare_ip_ranges_v4, 10)
  v6_chunks = chunklist(var.cloudflare_ip_ranges_v6, 10)
  # Priority bands: 2000s WAF, 3000s rate-limit, 4000s allow,
  # 2147483647 default-deny.
  v4_rules = [
    for idx, chunk in local.v4_chunks : {
      index  = idx
      ranges = chunk
      desc   = "Cloudflare IPv4 chunk ${idx}"
    }
  ]
  v6_rules = [
    for idx, chunk in local.v6_chunks : {
      index  = length(local.v4_chunks) + idx
      ranges = chunk
      desc   = "Cloudflare IPv6 chunk ${idx}"
    }
  ]
  cloudflare_rules = concat(local.v4_rules, local.v6_rules)
}

resource "google_compute_security_policy" "this" {
  project     = var.project_id
  name        = "${var.name}-armor"
  description = "Cloudflare-only ingress + managed WAF for ${var.name}."

  # Only Cloudflare source ranges reach an allow/throttle rule. Trust the
  # client-IP header it sets, so unrelated users do not share an edge-IP quota.
  advanced_options_config {
    user_ip_request_headers = ["CF-Connecting-IP"]
  }

  # Default: deny everything that wasn't explicitly allowed below.
  rule {
    action      = "deny(403)"
    priority    = 2147483647
    description = "Default deny"
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }

  dynamic "rule" {
    for_each = var.enable_managed_waf ? toset(["sqli", "xss"]) : toset([])
    content {
      action      = "deny(403)"
      priority    = 2000 + index(["sqli", "xss"], rule.value)
      description = "Managed WAF: ${rule.value}"
      match {
        expr {
          expression = "evaluatePreconfiguredExpr('${rule.value}-v33-stable')"
        }
      }
    }
  }

  dynamic "rule" {
    for_each = var.rate_limit_threshold > 0 ? { for r in local.cloudflare_rules : r.index => r } : {}
    content {
      action      = "throttle"
      priority    = 3000 + rule.value.index
      description = "Per-IP rate limit for ${rule.value.desc}"
      match {
        versioned_expr = "SRC_IPS_V1"
        config {
          src_ip_ranges = rule.value.ranges
        }
      }
      rate_limit_options {
        conform_action = "allow"
        exceed_action  = "deny(429)"
        enforce_on_key = "USER_IP"
        rate_limit_threshold {
          count        = var.rate_limit_threshold
          interval_sec = 60
        }
      }
    }
  }

  dynamic "rule" {
    for_each = { for r in local.cloudflare_rules : r.index => r }
    content {
      action      = "allow"
      priority    = 4000 + rule.value.index
      description = "Allow ${rule.value.desc}"
      match {
        versioned_expr = "SRC_IPS_V1"
        config {
          src_ip_ranges = rule.value.ranges
        }
      }
    }
  }
}

# --- Backend service --------------------------------------------------------
resource "google_compute_backend_service" "this" {
  project               = var.project_id
  name                  = "${var.name}-backend"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTPS"
  security_policy       = google_compute_security_policy.this.id

  log_config {
    enable      = true
    sample_rate = 1.0
  }

  backend {
    group = google_compute_region_network_endpoint_group.serverless.id
  }
}

# --- URL map / HTTPS proxy / forwarding rule -------------------------------
resource "google_compute_url_map" "this" {
  project         = var.project_id
  name            = "${var.name}-urlmap"
  default_service = google_compute_backend_service.this.id
}

resource "google_certificate_manager_dns_authorization" "this" {
  for_each = toset(var.domains)

  project = var.project_id
  name    = "${var.name}-${substr(sha1(each.value), 0, 8)}-dns"
  domain  = each.value
}

# DNS authorization permits issue/renewal while Cloudflare remains the only
# permitted origin client; HTTP visibility validation cannot satisfy that.
resource "google_certificate_manager_certificate" "this" {
  project = var.project_id
  name    = "${var.name}-cert"
  managed {
    domains            = var.domains
    dns_authorizations = [for authorization in google_certificate_manager_dns_authorization.this : authorization.id]
  }
}

resource "google_certificate_manager_certificate_map" "this" {
  project = var.project_id
  name    = "${var.name}-cert-map"
}

resource "google_certificate_manager_certificate_map_entry" "this" {
  for_each = toset(var.domains)

  project      = var.project_id
  name         = "${var.name}-${substr(sha1(each.value), 0, 8)}"
  map          = google_certificate_manager_certificate_map.this.name
  hostname     = each.value
  certificates = [google_certificate_manager_certificate.this.id]
}

resource "google_compute_target_https_proxy" "this" {
  project           = var.project_id
  name              = "${var.name}-https-proxy"
  url_map           = google_compute_url_map.this.id
  certificate_map   = "//certificatemanager.googleapis.com/${google_certificate_manager_certificate_map.this.id}"
  server_tls_policy = var.enable_mtls ? var.server_tls_policy_id : null

  depends_on = [google_certificate_manager_certificate_map_entry.this]
}

resource "google_compute_global_forwarding_rule" "this" {
  project               = var.project_id
  name                  = "${var.name}-fwd"
  target                = google_compute_target_https_proxy.this.id
  ip_address            = google_compute_global_address.lb.id
  port_range            = "443"
  load_balancing_scheme = "EXTERNAL_MANAGED"
}

# Sanity-check mTLS wiring at plan time so misconfiguration fails loudly.
locals {
  _mtls_check = var.enable_mtls && var.server_tls_policy_id == null ? tobool("enable_mtls=true requires server_tls_policy_id") : true
}

output "ip_address" {
  value = google_compute_global_address.lb.address
}

output "security_policy_name" {
  value = google_compute_security_policy.this.name
}

output "dns_authorization_records" {
  description = "DNS-only CNAME records required for certificate issuance and renewal."
  value = {
    for domain, authorization in google_certificate_manager_dns_authorization.this :
    domain => authorization.dns_resource_record[0]
  }
}
