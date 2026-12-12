output "api_url" {
  value = module.api.url
}

output "api_public_domain" {
  value       = local.api_public_domain
  description = "Optional managed hostname. Use api_url for the built-in Cloud Run endpoint."

  precondition {
    condition = (
      var.public_base_domain != null || var.remove_custom_domain ||
      (var.cloudflare_zone_id == null && var.cloudflare_api_token == null)
    )
    error_message = "Set public_base_domain for managed DNS. Omit all DNS inputs for a new native URL or set remove_custom_domain=true to retire a managed hostname."
  }

  precondition {
    condition = !var.remove_custom_domain || (
      var.public_base_domain == null && var.cloudflare_zone_id != null && var.cloudflare_api_token != null
    )
    error_message = "To retire a hostname, omit public_base_domain and retain both Cloudflare inputs for that apply."
  }
}

output "worker_instance" {
  value       = null
  description = "Demo stack no longer deploys a worker VM after the low-idle redesign."
}

output "scheduled_jobs" {
  value = [for j in google_cloud_scheduler_job.jobs : j.name]
}
