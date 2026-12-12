provider "google" {
  project = var.project_id
  region  = var.region
}

provider "google-beta" {
  project = var.project_id
  region  = var.region
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

data "terraform_remote_state" "access" {
  backend = "remote"
  config = {
    organization = "rafoaguirre"
    workspaces = {
      name = "ecomsaas-gcp-scale-access-${var.environment}"
    }
  }
}

data "terraform_remote_state" "data" {
  backend = "remote"
  config = {
    organization = "rafoaguirre"
    workspaces = {
      name = "ecomsaas-gcp-scale-data-${var.environment}"
    }
  }
}

locals {
  is_prod           = var.environment == "prod"
  registry_url      = data.terraform_remote_state.data.outputs.registry_url
  bootstrap         = data.terraform_remote_state.data.outputs.bootstrap_secret_names
  api_public_domain = "api.${var.public_base_domain}"

  api_image    = "${local.registry_url}/api:${var.api_image_tag}"
  worker_image = "${local.registry_url}/worker:${var.worker_image_tag}"

  api_sa       = data.terraform_remote_state.access.outputs.api_runtime_service_account_email
  worker_sa    = data.terraform_remote_state.access.outputs.worker_runtime_service_account_email
  scheduler_sa = data.terraform_remote_state.access.outputs.scheduler_invoker_service_account_email

  runtime_env = merge(
    var.shared_env,
    {
      # Keep production safeguards enabled on every public endpoint, including stage.
      NODE_ENV                 = "production"
      ENVIRONMENT              = var.environment
      SECRETS_PROVIDER         = "infisical"
      INFISICAL_PROJECT_ID     = var.infisical_project_id
      INFISICAL_ENVIRONMENT    = coalesce(var.infisical_environment, var.environment)
      INFISICAL_SECRET_PATH    = var.infisical_secret_path
      AUTOMATION_INVOKER_EMAIL = local.scheduler_sa
    },
    var.infisical_site_url != "" ? { INFISICAL_SITE_URL = var.infisical_site_url } : {}
  )

  bootstrap_secret_env = {
    INFISICAL_CLIENT_ID     = local.bootstrap["INFISICAL_CLIENT_ID"]
    INFISICAL_CLIENT_SECRET = local.bootstrap["INFISICAL_CLIENT_SECRET"]
  }

  redis_env = {
    REDIS_HOST = module.redis.host
    REDIS_PORT = tostring(module.redis.port)
    REDIS_TLS  = "true"
  }

  effective_server_tls_policy_id = var.server_tls_policy_id != null ? var.server_tls_policy_id : try(module.origin_mtls[0].server_tls_policy_id, null)
}

# Enforce that mTLS and Binary Authorization are fully specified when enabled.
locals {
  _mtls_input_check        = var.enable_mtls && var.server_tls_policy_id == null && var.cloudflare_aop_root_ca_pem == null ? tobool("enable_mtls=true requires server_tls_policy_id or cloudflare_aop_root_ca_pem") : true
  _binary_auth_input_check = (var.prepare_binary_authorization || var.enable_binary_authorization) && (var.binary_authorization_signer_public_key_pem == null || var.binary_authorization_signer_key_id == null) ? tobool("enable_binary_authorization=true requires binary_authorization_signer_public_key_pem and binary_authorization_signer_key_id") : true
}

# Worker (long-lived BullMQ consumer) -----------------------------------------
# Provisioned first so the VPC it owns can be reused by Memorystore + the
# Serverless VPC Connector below. Cloud Scheduler is the single source of truth
# for cron triggers; SCHEDULER_ENABLED is intentionally absent so the worker's
# in-process scheduler stays disabled in cloud environments.
module "worker" {
  source = "../../modules/vm_docker_host"

  project_id            = var.project_id
  region                = var.region
  zone                  = var.zone
  name                  = "ecomsaas-worker"
  service_account_email = local.worker_sa
  container_image       = local.worker_image
  machine_type          = var.worker_machine_type
  boot_disk_size_gb     = var.worker_boot_disk_size_gb
  assign_public_ip      = var.worker_assign_public_ip
  enable_iap_ssh        = var.worker_enable_iap_ssh

  # API email consumers and automation consumers must not compete for jobs
  # whose handlers exist only in the other runtime.
  container_env = merge(local.runtime_env, local.redis_env, {
    QUEUE_NAME       = "ecomsaas-automation"
    EMAIL_QUEUE_NAME = "ecomsaas"
    WORKER_MODE      = "consumer"
  })

  secret_env = merge(local.bootstrap_secret_env, {
    REDIS_PASSWORD       = google_secret_manager_secret.redis_auth.secret_id
    REDIS_CA_CERT_BASE64 = google_secret_manager_secret.redis_ca.secret_id
  })

  labels = {
    stack = "gcp-scale"
    env   = var.environment
  }
}

# Cloud NAT — egress for the private worker VM (image pulls, OIDC, third-party APIs).
module "nat" {
  source = "../../modules/cloud_nat"

  project_id   = var.project_id
  region       = var.region
  network_name = module.worker.network_name
  name         = "ecomsaas-nat-${var.environment}"
  router_name  = "ecomsaas-router-${var.environment}"
}

# Memorystore for Redis (private IP, AUTH + TLS) ------------------------------
module "redis" {
  source = "../../modules/memorystore_redis"

  project_id              = var.project_id
  region                  = var.region
  name                    = "ecomsaas-redis-${var.environment}"
  network_id              = module.worker.network_id
  tier                    = local.is_prod ? "STANDARD_HA" : "BASIC"
  memory_size_gb          = var.redis_memory_size_gb
  auth_enabled            = true
  transit_encryption_mode = "SERVER_AUTHENTICATION"

  labels = {
    stack = "gcp-scale"
    env   = var.environment
  }
}

# Persist the auto-generated Redis AUTH string so workloads can resolve it
# from Secret Manager at boot. Cycling Memorystore rotates the value; Terraform
# will sync the secret version on the next apply.
resource "google_secret_manager_secret" "redis_auth" {
  project   = var.project_id
  secret_id = "ecomsaas-redis-auth-${var.environment}"

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "redis_auth" {
  secret      = google_secret_manager_secret.redis_auth.id
  secret_data = module.redis.auth_string
}

resource "google_secret_manager_secret" "redis_ca" {
  project   = var.project_id
  secret_id = "ecomsaas-redis-ca-${var.environment}"

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "redis_ca" {
  secret      = google_secret_manager_secret.redis_ca.id
  secret_data = base64encode(module.redis.server_ca_cert)
}

resource "google_secret_manager_secret_iam_member" "redis_auth_api" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.redis_auth.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.api_sa}"
}

resource "google_secret_manager_secret_iam_member" "redis_ca_api" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.redis_ca.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.api_sa}"
}

resource "google_secret_manager_secret_iam_member" "redis_auth_worker" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.redis_auth.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.worker_sa}"
}

resource "google_secret_manager_secret_iam_member" "redis_ca_worker" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.redis_ca.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.worker_sa}"
}

# Serverless VPC Connector — gives Cloud Run private egress to Memorystore.
module "vpc_connector" {
  source = "../../modules/serverless_vpc_connector"

  project_id    = var.project_id
  region        = var.region
  name          = "ecomsaas-vpcconn"
  network_name  = module.worker.network_name
  ip_cidr_range = var.vpc_connector_cidr
}

# API -------------------------------------------------------------------------
# Ingress is locked to internal + load-balancer traffic. The only public path
# is the external HTTPS LB below, fronted by Cloudflare and Cloud Armor.
module "api" {
  source = "../../modules/cloud_run_service"

  project_id                   = var.project_id
  location                     = var.region
  name                         = "ecomsaas-api"
  image                        = local.api_image
  service_account_email        = local.api_sa
  min_instances                = var.api_min_instances
  max_instances                = var.api_max_instances
  cpu                          = local.is_prod ? "2" : "1"
  memory                       = local.is_prod ? "1Gi" : "512Mi"
  container_port               = 3000
  allow_unauthenticated        = true
  ingress                      = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  binary_authorization_enabled = var.enable_binary_authorization

  vpc_connector = module.vpc_connector.id
  vpc_egress    = "PRIVATE_RANGES_ONLY"

  env = merge(local.runtime_env, local.redis_env, {
    EMAIL_CONSUMER_ENABLED   = "false"
    AUTOMATION_QUEUE_ENABLED = "true"
  })

  secret_env = merge(local.bootstrap_secret_env, {
    REDIS_PASSWORD       = google_secret_manager_secret.redis_auth.secret_id
    REDIS_CA_CERT_BASE64 = google_secret_manager_secret.redis_ca.secret_id
  })

  depends_on = [
    module.binary_authorization,
    google_secret_manager_secret_version.redis_auth,
    google_secret_manager_secret_version.redis_ca,
    google_secret_manager_secret_iam_member.redis_auth_api,
    google_secret_manager_secret_iam_member.redis_ca_api,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "deployer_developer" {
  project  = var.project_id
  location = var.region
  name     = module.api.name
  role     = "roles/run.developer"
  member   = "serviceAccount:${data.terraform_remote_state.access.outputs.deployer_service_account_email}"
}

# External HTTPS Load Balancer + Cloud Armor (Cloudflare-only allowlist) -----
module "origin_mtls" {
  count  = var.enable_mtls && var.server_tls_policy_id == null ? 1 : 0
  source = "../../modules/cloudflare_origin_mtls"

  project_id       = var.project_id
  name_prefix      = "ecomsaas-api-${var.environment}"
  trust_anchor_pem = var.cloudflare_aop_root_ca_pem
  labels = {
    stack = "gcp-scale"
    env   = var.environment
  }
}

module "api_lb" {
  source = "../../modules/https_lb_cloud_run"

  project_id             = var.project_id
  region                 = var.region
  name                   = "ecomsaas-api"
  cloud_run_service_name = module.api.name
  domains                = [local.api_public_domain]
  rate_limit_threshold   = var.api_rate_limit_per_min
  enable_mtls            = var.enable_mtls
  server_tls_policy_id   = local.effective_server_tls_policy_id
}

# Observability: SLOs, uptime, alerts, log-based metrics --------------------
module "observability" {
  source = "../../modules/observability"

  project_id              = var.project_id
  name_prefix             = "ecomsaas-${var.environment}"
  alert_email             = var.alert_email
  public_domain           = local.api_public_domain
  cloud_run_service_name  = module.api.name
  redis_instance_id       = module.redis.instance_id
  cloud_armor_policy_name = module.api_lb.security_policy_name
  api_max_instances       = var.api_max_instances
}

# Audit log sink + project org policies (CIS-aligned baseline) --------------
module "audit_logs" {
  source = "../../modules/audit_log_sink"

  project_id      = var.project_id
  name            = "ecomsaas-audit-${var.environment}"
  bucket_location = upper(substr(var.region, 0, 2)) == "US" ? "US" : var.region
}

module "org_policies" {
  source     = "../../modules/org_policies"
  project_id = var.project_id
  enabled    = var.manage_org_policies
}

module "binary_authorization" {
  count  = var.prepare_binary_authorization || var.enable_binary_authorization ? 1 : 0
  source = "../../modules/binary_authorization"

  project_id                 = var.project_id
  attestor_name              = "built-by-ci-${var.environment}"
  note_id                    = "built-by-ci-note-${var.environment}"
  signer_public_key_pem      = var.binary_authorization_signer_public_key_pem
  signer_signature_algorithm = var.binary_authorization_signer_signature_algorithm
  signer_key_id              = var.binary_authorization_signer_key_id
}

# Scheduler -> API HTTP triggers ---------------------------------------------
# Cloud Scheduler hits the public HTTPS endpoint (Cloudflare -> LB -> Cloud Run)
# so requests traverse the same enforcement boundary as real user traffic.
resource "google_cloud_scheduler_job" "jobs" {
  for_each = var.scheduler_jobs

  project   = var.project_id
  region    = var.region
  name      = "ecomsaas-${each.key}"
  schedule  = each.value.schedule
  time_zone = "UTC"

  http_target {
    http_method = "POST"
    uri         = "https://${local.api_public_domain}${each.value.path}"

    oidc_token {
      service_account_email = local.scheduler_sa
      audience              = "https://${local.api_public_domain}"
    }
  }

  retry_config {
    retry_count          = 5
    max_retry_duration   = "1800s"
    min_backoff_duration = "300s"
    max_backoff_duration = "300s"
  }
}

# Allow scheduler SA to invoke the API (ingress is internal-LB only, so the
# allUsers binding from cloud_run_service is harmless — but the scheduler still
# needs run.invoker to authenticate via OIDC).
resource "google_cloud_run_v2_service_iam_member" "scheduler_invoker" {
  project  = var.project_id
  location = var.region
  name     = module.api.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${local.scheduler_sa}"
}

# DNS -------------------------------------------------------------------------
# Validation stays DNS-only even though application traffic is proxied.
resource "cloudflare_record" "certificate_validation" {
  for_each = module.api_lb.dns_authorization_records

  zone_id = var.cloudflare_zone_id
  name    = trimsuffix(each.value.name, ".")
  type    = each.value.type
  content = trimsuffix(each.value.data, ".")
  ttl     = 300
  proxied = false
}

# Cloudflare proxies the public hostname onto the GCP HTTPS LB anycast IP.
# Because Cloud Run ingress is INTERNAL_LOAD_BALANCER, the *.run.app URL is
# unreachable publicly — Cloudflare is now a true enforcement boundary.
module "dns" {
  source  = "../../modules/cloudflare_dns"
  zone_id = var.cloudflare_zone_id
  records = [
    {
      name    = local.api_public_domain
      type    = "A"
      value   = module.api_lb.ip_address
      proxied = true
    },
  ]
}
