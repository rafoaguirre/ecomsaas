terraform {
  required_version = "~> 1.5.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# Baseline observability for a Cloud Run + Memorystore + worker stack:
# - Notification channel(s)
# - Uptime check against the public domain
# - SLOs for API availability + latency
# - Alert policies for 5xx burn, latency, Cloud Run instance saturation,
#   Memorystore memory pressure, Cloud Armor block-rate spike
# - Log-based metric for /internal/jobs/* non-2xx responses

variable "project_id" { type = string }
variable "name_prefix" {
  type    = string
  default = "ecomsaas"
}

variable "alert_email" {
  type        = string
  description = "Recipient email for alert notifications. Required."
}

variable "public_domain" {
  type        = string
  description = "FQDN to probe (e.g. api.example.com)."
}

variable "cloud_run_service_name" {
  type = string
}

variable "redis_instance_id" {
  type        = string
  description = "Full resource ID of the Memorystore instance, used in metric filters."
}

variable "cloud_armor_policy_name" {
  type        = string
  description = "Cloud Armor security policy name to alert on."
}

variable "api_max_instances" {
  type        = number
  description = "Cloud Run max-instance count, used as the saturation alert threshold."
}

variable "availability_slo_goal" {
  type    = number
  default = 0.995
}

variable "latency_slo_threshold_ms" {
  type    = number
  default = 1000
}

variable "latency_slo_goal" {
  type    = number
  default = 0.95
}

locals {
  redis_instance_name = element(reverse(split("/", var.redis_instance_id)), 0)
}

# --- Notification channel ---------------------------------------------------
resource "google_monitoring_notification_channel" "email" {
  project      = var.project_id
  display_name = "${var.name_prefix} alerts"
  type         = "email"
  labels = {
    email_address = var.alert_email
  }
}

# --- Uptime check (HTTPS) ---------------------------------------------------
resource "google_monitoring_uptime_check_config" "public" {
  project      = var.project_id
  display_name = "${var.name_prefix}-uptime"
  timeout      = "10s"
  period       = "60s"

  http_check {
    path         = "/health"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = var.public_domain
    }
  }
}

resource "google_monitoring_alert_policy" "uptime" {
  project      = var.project_id
  display_name = "${var.name_prefix} - public endpoint down"
  combiner     = "OR"

  conditions {
    display_name = "Uptime check failing"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.labels.check_id=\"${google_monitoring_uptime_check_config.public.uptime_check_id}\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.labels.host"]
      }
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

# --- API availability SLO ---------------------------------------------------
resource "google_monitoring_custom_service" "api" {
  project      = var.project_id
  service_id   = "${var.name_prefix}-api"
  display_name = "${var.name_prefix} API"
}

resource "google_monitoring_slo" "availability" {
  project      = var.project_id
  service      = google_monitoring_custom_service.api.service_id
  slo_id       = "${var.name_prefix}-availability"
  display_name = "API availability ${format("%.2f", var.availability_slo_goal * 100)}%"

  goal                = var.availability_slo_goal
  rolling_period_days = 28

  request_based_sli {
    good_total_ratio {
      total_service_filter = "metric.type=\"run.googleapis.com/request_count\" resource.type=\"cloud_run_revision\" resource.labels.service_name=\"${var.cloud_run_service_name}\""
      bad_service_filter   = "metric.type=\"run.googleapis.com/request_count\" resource.type=\"cloud_run_revision\" resource.labels.service_name=\"${var.cloud_run_service_name}\" metric.labels.response_code_class=\"5xx\""
    }
  }
}

resource "google_monitoring_slo" "latency" {
  project      = var.project_id
  service      = google_monitoring_custom_service.api.service_id
  slo_id       = "${var.name_prefix}-latency"
  display_name = "API p${format("%.0f", var.latency_slo_goal * 100)} latency < ${var.latency_slo_threshold_ms}ms"

  goal                = var.latency_slo_goal
  rolling_period_days = 28

  request_based_sli {
    distribution_cut {
      distribution_filter = "metric.type=\"run.googleapis.com/request_latencies\" resource.type=\"cloud_run_revision\" resource.labels.service_name=\"${var.cloud_run_service_name}\""
      range {
        max = var.latency_slo_threshold_ms
      }
    }
  }
}

# --- Burn-rate alert on availability SLO ------------------------------------
resource "google_monitoring_alert_policy" "availability_burn" {
  project      = var.project_id
  display_name = "${var.name_prefix} - availability fast burn"
  combiner     = "OR"

  conditions {
    display_name = "Fast burn (2% budget in 1h)"
    condition_threshold {
      filter          = "select_slo_burn_rate(\"projects/${var.project_id}/services/${google_monitoring_custom_service.api.service_id}/serviceLevelObjectives/${google_monitoring_slo.availability.slo_id}\", \"3600s\")"
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 14.4
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

# --- Cloud Run instance saturation -----------------------------------------
resource "google_monitoring_alert_policy" "cloud_run_saturation" {
  project      = var.project_id
  display_name = "${var.name_prefix} - Cloud Run at max instances"
  combiner     = "OR"

  conditions {
    display_name = "Active instance count near max"
    condition_threshold {
      filter          = "metric.type=\"run.googleapis.com/container/instance_count\" resource.type=\"cloud_run_revision\" resource.labels.service_name=\"${var.cloud_run_service_name}\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = floor(var.api_max_instances * 0.9)
      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MAX"
      }
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

# --- Memorystore memory pressure -------------------------------------------
resource "google_monitoring_alert_policy" "redis_memory" {
  project      = var.project_id
  display_name = "${var.name_prefix} - Redis memory > 80%"
  combiner     = "OR"

  conditions {
    display_name = "Memory usage ratio"
    condition_threshold {
      filter          = "metric.type=\"redis.googleapis.com/stats/memory/usage_ratio\" resource.type=\"redis_instance\" resource.labels.instance_id=\"${local.redis_instance_name}\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 0.8
      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MEAN"
      }
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

# --- Cloud Armor block-rate spike ------------------------------------------
resource "google_monitoring_alert_policy" "armor_blocks" {
  project      = var.project_id
  display_name = "${var.name_prefix} - Cloud Armor blocking spike"
  combiner     = "OR"

  conditions {
    display_name = "Denied request rate"
    condition_threshold {
      filter          = "metric.type=\"networksecurity.googleapis.com/https/request_count\" resource.type=\"network_security_policy\" resource.labels.policy_name=\"${var.cloud_armor_policy_name}\" metric.labels.response_code_class=\"4xx\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 100
      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_RATE"
      }
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

# --- Log-based metric: /internal/jobs/* non-2xx -----------------------------
resource "google_logging_metric" "internal_jobs_errors" {
  project = var.project_id
  name    = "${var.name_prefix}-internal-jobs-errors"
  filter  = <<-EOT
    resource.type="cloud_run_revision"
    resource.labels.service_name="${var.cloud_run_service_name}"
    httpRequest.requestUrl=~"/internal/jobs/"
    httpRequest.status>=400
  EOT

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_monitoring_alert_policy" "internal_jobs_errors" {
  project      = var.project_id
  display_name = "${var.name_prefix} - internal jobs failing"
  combiner     = "OR"

  conditions {
    display_name = "Non-2xx on /internal/jobs/*"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.internal_jobs_errors.name}\" resource.type=\"cloud_run_revision\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_SUM"
      }
      trigger { count = 1 }
    }
  }

  notification_channels = [google_monitoring_notification_channel.email.id]
}

output "notification_channel_id" {
  value = google_monitoring_notification_channel.email.id
}

output "uptime_check_id" {
  value = google_monitoring_uptime_check_config.public.uptime_check_id
}
