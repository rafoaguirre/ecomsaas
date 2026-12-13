import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = (path) => readFileSync(new URL(`../terraform/${path}`, import.meta.url), 'utf8');

// These offline policy checks protect cross-module wiring. They complement
// terraform validate/plan; they cannot replace a provider-backed deployment.
test('deployment identity requires an ordinary workflow claim and an explicit ref', () => {
  const identity = source('modules/workload_identity_github/main.tf');
  assert.match(identity, /"attribute\.workflow_ref"\s*=\s*"assertion\.workflow_ref"/);
  assert.doesNotMatch(identity, /job_workflow_ref/);
  assert.match(identity, /condition\s*=\s*length\(var\.allowed_refs\) > 0/);
  for (const stack of ['gcp', 'gcp-scale']) {
    const variables = source(`${stack}/access/vars.tf`);
    assert.match(
      variables,
      /variable "github_allowed_refs"\s*\{[^}]*default\s*=\s*\["refs\/heads\/main"\]/
    );
    assert.match(source(`${stack}/access/main.tf`), /deploy\.yml@refs\/heads\/main/);
  }
});

test('sensitive secret payloads cannot determine resource identity or membership', () => {
  const secrets = source('modules/secret_manager/main.tf');
  assert.match(secrets, /for_each\s*=\s*var\.secret_names/);
  assert.match(secrets, /for_each\s*=\s*var\.initial_secret_names/);
  assert.doesNotMatch(secrets, /for_each\s*=.*(?:length\(|initial_secret_values)/);
  assert.match(secrets, /secret_data\s*=\s*var\.initial_secret_values\[each\.key\]/);
  for (const stack of ['gcp', 'gcp-scale']) {
    const values = source(`${stack}/data/main.tf`);
    assert.match(
      values,
      /initial_secret_names\s*=\s*\["INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"\]/
    );
    assert.match(values, /initial_secret_values\s*=\s*\{/);
  }
});

test('Terraform can read the bootstrap image with repository-scoped access on both stacks', () => {
  for (const stack of ['gcp', 'gcp-scale']) {
    const data = source(stack + '/data/main.tf');
    const binding = data.match(
      /resource "google_artifact_registry_repository_iam_member" "terraform_deployments_reader" \{[^]*?\n\}/
    )?.[0];
    assert.ok(binding, stack);
    assert.match(binding, /role\s*=\s*"roles\/artifactregistry\.reader"/);
    assert.match(binding, /repository\s*=\s*module\.registry\.repository_id/);
    assert.match(binding, /member\s*=\s*"serviceAccount:\$\{local\.deployments_sa_email\}"/);
    assert.match(
      data,
      /deployments_sa_email\s*=\s*coalesce\(\s*var\.terraform_deployments_sa_email,/
    );
    assert.match(
      source(stack + '/data/vars.tf'),
      /variable "terraform_deployments_sa_email"\s*\{[^}]*default\s*=\s*null/
    );
  }
  assert.match(source('gcp/data/main.tf'), /tfc-gcp-deployments-demo@/);
  const scale = source('gcp-scale/data/main.tf');
  assert.match(scale, /tfc-gcp-scale-deployments-\$\{local\.deployments_suffix\}@/);
  assert.match(scale, /var\.environment == "stage" \? "stg" : var\.environment/);
});

test('hosted scale deployments retain production safeguards independently of environment', () => {
  const scale = source('gcp-scale/deployments/main.tf');
  assert.match(scale, /NODE_ENV\s*=\s*"production"/);
  assert.match(scale, /ENVIRONMENT\s*=\s*var\.environment/);
});

test('demo bootstrap prefers the verified registry digest over the legacy tag', () => {
  const demo = source('gcp/deployments/main.tf');
  assert.match(
    demo,
    /api_image\s*=\s*var\.api_image_digest != null \? "[^"]+\/api@\$\{var\.api_image_digest\}" : "[^"]+\/api:\$\{var\.api_image_tag\}"/
  );
  assert.match(
    source('gcp/deployments/vars.tf'),
    /variable "api_image_digest"[^]*?default\s*=\s*null/
  );
});

test('native demo URL needs no domain, and retiring managed DNS requires an explicit opt-in', () => {
  const variables = source('gcp/deployments/vars.tf');
  const demo = source('gcp/deployments/main.tf');
  const outputs = source('gcp/deployments/output.tf');
  for (const input of ['public_base_domain', 'cloudflare_api_token', 'cloudflare_zone_id']) {
    assert.match(variables, new RegExp('variable "' + input + '"\\s*\\{[^}]*default\\s*=\\s*null'));
  }
  assert.match(demo, /count\s*=\s*local\.api_public_domain == null \? 0 : 1/);
  assert.match(demo, /records\s*=\s*local\.api_public_domain == null \? \[\] : \[/);
  assert.match(
    demo,
    /api_user_service_key\s*=\s*var\.public_base_domain == null && var\.cloudflare_api_token == null \? "disabled" : null/
  );
  assert.match(
    demo,
    /from\s*=\s*google_cloud_run_domain_mapping\.api\s+to\s*=\s*google_cloud_run_domain_mapping\.api\[0\]/
  );
  assert.match(variables, /variable "remove_custom_domain"[^}]*default\s*=\s*false/);
  assert.match(outputs, /var\.public_base_domain != null \|\| var\.remove_custom_domain \|\|/);
  assert.match(
    outputs,
    /!var\.remove_custom_domain \|\|\s*\(\s*var\.public_base_domain == null && var\.cloudflare_zone_id != null && var\.cloudflare_api_token != null/
  );
});

test('demo custom Host is registered and uses DNS-only Google domain routing', () => {
  const demo = source('gcp/deployments/main.tf');
  assert.match(demo, /resource "google_cloud_run_domain_mapping" "api"/);
  assert.match(demo, /route_name\s*=\s*module\.api\.name/);
  assert.match(demo, /value\s*=\s*"ghs\.googlehosted\.com"/);
  assert.match(demo, /proxied\s*=\s*false/);
});

test('scale TLS renews through DNS authorization behind the proxy', () => {
  const lb = source('modules/https_lb_cloud_run/main.tf');
  const scale = source('gcp-scale/deployments/main.tf');
  assert.doesNotMatch(lb, /resource "google_compute_managed_ssl_certificate"/);
  assert.match(
    lb,
    /dns_authorizations\s*=\s*\[for authorization in google_certificate_manager_dns_authorization\.this/
  );
  assert.match(lb, /certificate_map\s*=\s*"\/\/certificatemanager\.googleapis\.com\//);
  assert.match(scale, /for_each\s*=\s*module\.api_lb\.dns_authorization_records/);
  assert.match(scale, /content\s*=\s*trimsuffix\(each\.value\.data, "\."\)/);
  assert.match(scale, /proxied\s*=\s*false/);
  assert.doesNotMatch(scale, /effective_server_tls_policy_id\s*=\s*coalesce\(/);
});

test('worker configuration changes trigger an instance replacement', () => {
  const worker = source('modules/vm_docker_host/main.tf');
  assert.match(worker, /metadata_startup_script\s*=\s*local\.startup_script/);
  assert.doesNotMatch(worker, /^\s*startup-script\s*=/m);
  assert.match(worker, /startup_script = templatefile/);
  assert.match(
    source('modules/vm_docker_host/startup.sh.tftpl'),
    /if secret_value=.*gcloud secrets versions access/
  );
  assert.match(source('gcp-scale/deployments/main.tf'), /QUEUE_NAME\s*=\s*"ecomsaas-automation"/);
});

test('Cloudflare clients receive separate rate-limit budgets', () => {
  const lb = source('modules/https_lb_cloud_run/main.tf');
  assert.match(lb, /user_ip_request_headers\s*=\s*\["CF-Connecting-IP"\]/);
  assert.match(lb, /enforce_on_key\s*=\s*"USER_IP"/);
  assert.match(lb, /src_ip_ranges = rule\.value\.ranges/);
});

test('uptime alert fires on failed probes, and stays quiet for healthy probes', () => {
  const alerts = source('modules/observability/main.tf');
  const uptime = alerts.slice(alerts.indexOf('resource "google_monitoring_alert_policy" "uptime"'));
  const comparison = uptime.match(/comparison\s*=\s*"([^"]+)"/)[1];
  const threshold = Number(uptime.match(/threshold_value\s*=\s*([\d.]+)/)[1]);
  assert.match(uptime, /cross_series_reducer\s*=\s*"REDUCE_COUNT_FALSE"/);
  const fires = (probes) => {
    const failed = probes.filter((passed) => !passed).length;
    return comparison === 'COMPARISON_GT' ? failed > threshold : failed < threshold;
  };
  assert.equal(fires([true, true, true]), false);
  assert.equal(fires([true, false, true]), true);
  assert.equal(fires([false, false, false]), true);
});

test('scheduler retries remain available after the longest notification lease expires', () => {
  for (const stack of ['gcp', 'gcp-scale']) {
    const deployment = source(`${stack}/deployments/main.tf`);
    const retryCount = Number(deployment.match(/retry_count\s*=\s*(\d+)/)[1]);
    const minimumBackoff = Number(deployment.match(/min_backoff_duration\s*=\s*"(\d+)s"/)[1]);
    const maximumBackoff = Number(deployment.match(/max_backoff_duration\s*=\s*"(\d+)s"/)[1]);
    const retryDuration = Number(deployment.match(/max_retry_duration\s*=\s*"(\d+)s"/)[1]);
    assert.ok(retryCount > 0 && retryCount <= 5, 'Google accepts at most five retries');
    assert.equal(minimumBackoff, maximumBackoff, 'fixed spacing makes lease coverage explicit');
    const attemptsAt = Array.from({ length: retryCount }, (_, i) => (i + 1) * minimumBackoff);
    assert.ok(attemptsAt.some((seconds) => seconds > 900 && seconds <= retryDuration));
  }
});

test('access bootstrap uses valid service-account roles', () => {
  const bootstrap = readFileSync(
    new URL('../scripts/bootstrap_tfc_gcp.sh', import.meta.url),
    'utf8'
  );
  assert.doesNotMatch(bootstrap, /roles\/iam\.serviceAccountIamAdmin/);
  assert.match(bootstrap, /roles\/iam\.serviceAccountAdmin/);
});

test('scale defaults secret selection to its own deployment environment', () => {
  assert.match(
    source('gcp-scale/deployments/main.tf'),
    /INFISICAL_ENVIRONMENT\s*=\s*coalesce\(var\.infisical_environment, var\.environment\)/
  );
  assert.match(
    source('gcp-scale/deployments/vars.tf'),
    /variable "infisical_environment"\s*\{[^}]*default\s*=\s*null/
  );
});

test('registry retention deletes old tagged releases and protects current deployment pins', () => {
  const registry = source('modules/artifact_registry/main.tf');
  assert.match(registry, /action\s*=\s*"DELETE"[\s\S]*?tag_state\s*=\s*"ANY"/);
  assert.match(registry, /older_than\s*=\s*"2592000s"/);
  assert.match(registry, /tag_prefixes\s*=\s*\["deployed-", "rollback-"\]/);
});

test('demo CI owns image drift while scale Terraform retains image rollout control', () => {
  assert.match(
    source('gcp/deployments/main.tf'),
    /source = "..\/..\/modules\/cloud_run_service_ci"/
  );
  assert.match(
    source('modules/cloud_run_service_ci/main.tf'),
    /ignore_changes = \[template\[0\]\.containers\[0\]\.image\]/
  );
  assert.doesNotMatch(source('modules/cloud_run_service/main.tf'), /ignore_changes/);
  assert.match(
    source('gcp-scale/deployments/main.tf'),
    /source = "..\/..\/modules\/cloud_run_service"/
  );
});

test('scale Binary Authorization opt-in enables the Cloud Run admission policy', () => {
  const main = source('gcp-scale/deployments/main.tf');
  assert.match(main, /module "api"[^]*?depends_on = \[\s*module.binary_authorization,/);
  assert.match(
    main,
    /count\s*= var.prepare_binary_authorization \|\| var.enable_binary_authorization/
  );
  assert.match(
    source('gcp-scale/deployments/main.tf'),
    /binary_authorization_enabled\s*=\s*var\.enable_binary_authorization/
  );
  assert.match(
    source('modules/cloud_run_service/main.tf'),
    /dynamic "binary_authorization"[\s\S]*?use_default = true/
  );
});

test('Cloud Run profiles share runtime settings but keep image ownership distinct', () => {
  const ci = source('modules/cloud_run_service_ci/main.tf');
  const managed = source('modules/cloud_run_service/main.tf');
  assert.match(ci, /ignore_changes.*image/);
  assert.match(managed, /dynamic "binary_authorization"/);
  assert.doesNotMatch(managed, /ignore_changes.*image/);
  for (const marker of ['  template {', 'variable "project_id"']) {
    assert.ok(ci.includes(marker) && managed.includes(marker));
  }
  assert.equal(
    ci.slice(ci.indexOf('  template {')),
    managed.slice(managed.indexOf('  template {'))
  );
});
