output "registry_url" {
  value = module.registry.repository_url
}

output "bootstrap_secret_names" {
  value = module.bootstrap_secrets.secret_ids
}

output "bootstrap_secret_resource_ids" {
  value = module.bootstrap_secrets.secret_resource_ids
}
