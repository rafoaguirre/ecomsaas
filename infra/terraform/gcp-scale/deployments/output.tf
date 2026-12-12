output "api_url" {
  value = module.api.url
}

output "api_lb_ip" {
  value       = module.api_lb.ip_address
  description = "Static anycast IP of the public HTTPS LB. Cloudflare proxies to this address."
}

output "server_tls_policy_id" {
  value       = local.effective_server_tls_policy_id
  description = "ServerTlsPolicy attached to the external HTTPS proxy when mTLS is enabled."
}

output "binary_authorization_attestor_name" {
  value       = try(module.binary_authorization[0].attestor_name, null)
  description = "Binary Authorization attestor name when the policy is enabled."
}

output "redis_host" {
  value = module.redis.host
}

output "worker_instance" {
  value = module.worker.instance_name
}

output "api_public_domain" {
  value = local.api_public_domain
}

output "public_domain" {
  value       = local.api_public_domain
  description = "Deprecated alias for api_public_domain."
}

output "scheduled_jobs" {
  value = [for j in google_cloud_scheduler_job.jobs : j.name]
}
