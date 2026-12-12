output "deployer_service_account_email" {
  value = google_service_account.deployer.email
}

output "api_runtime_service_account_email" {
  value = google_service_account.api_runtime.email
}

output "worker_runtime_service_account_email" {
  value = google_service_account.worker_runtime.email
}

output "scheduler_invoker_service_account_email" {
  value = google_service_account.scheduler_invoker.email
}

output "workload_identity_provider" {
  value       = module.github_oidc.provider_name
  description = "GitHub Actions workload identity provider for google-github-actions/auth. Not for Terraform Cloud dynamic credentials, which must use a separate bootstrap pool/provider."
}
