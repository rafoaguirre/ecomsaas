import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const source = read('docker-compose.portainer.yml');
const apps = ['api', 'storefront', 'vendor', 'worker'];
const digest = (name) =>
  createHash('sha256')
    .update('fixture-' + name)
    .digest('hex');
const settings = {
  REGISTRY: 'registry.example.test:5000',
  ECOMSAAS_IMAGE_TAG: 'fixture-release',
  REDIS_PASSWORD: digest('redis'),
  CORS_ORIGIN: 'https://shop.example.test,https://vendor.example.test',
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_ANON_KEY: 'fixture-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
  SUPABASE_JWT_SECRET: 'fixture-jwt',
  STRIPE_SECRET_KEY: 'fixture-stripe',
  STOREFRONT_URL: 'https://shop.example.test',
  VENDOR_URL: 'https://vendor.example.test',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
};
for (const app of apps) settings[app.toUpperCase() + '_DIGEST'] = 'sha256:' + digest(app);

// Exclude shell settings, Docker credentials and implicit .env files. Some Docker
// Desktop installs expose the Compose v2 plugin only as docker-compose outside HOME.
const isolated = { PATH: process.env.PATH, HOME: '/nonexistent', DOCKER_CONFIG: '/nonexistent' };
const plugin = spawnSync('docker', ['compose', 'version'], { env: isolated }).status === 0;
function render(omit, overrides = {}, input = source) {
  assert.ok(!/^\s*(env_file|include|extends|secrets|configs):/m.test(input), 'No external files');
  const env = { ...isolated, ...settings, ...overrides };
  if (omit) delete env[omit];
  const args = [
    '--env-file',
    '/dev/null',
    '-p',
    'fixture',
    '-f',
    '-',
    'config',
    '--format',
    'json',
  ];
  if (plugin) args.unshift('compose');
  const result = spawnSync(plugin ? 'docker' : 'docker-compose', args, {
    env,
    input,
    encoding: 'utf8',
    timeout: 15000,
  });
  // Never include the rendered stack or CLI output in test diagnostics.
  assert.ok(result.status !== null, 'Docker Compose v2 is required');
  if (omit) {
    assert.ok(result.status !== 0 && result.stderr.includes(omit), 'Must require ' + omit);
    return;
  }
  assert.equal(result.status, 0, 'Unable to render the fixture stack');
  return JSON.parse(result.stdout).services;
}

test('public key mode needs no legacy secret and legacy mode is explicit', () => {
  const hosted = render(undefined, { SUPABASE_JWT_SECRET: '' });
  assert.equal(hosted.api.environment.SUPABASE_JWT_MODE, 'jwks');
  assert.equal(hosted.api.environment.SUPABASE_JWT_SECRET, '');
  const legacy = render(undefined, { SUPABASE_JWT_MODE: 'hs256' });
  assert.equal(legacy.api.environment.SUPABASE_JWT_MODE, 'hs256');
  assert.equal(legacy.api.environment.SUPABASE_JWT_SECRET, settings.SUPABASE_JWT_SECRET);
});

test('Portainer pins each application to its own digest and labels the whole release', () => {
  const services = render();
  assert.deepEqual(Object.keys(services).sort(), [
    'api',
    'redis',
    'storefront',
    'stripe',
    'vendor',
    'worker',
  ]);
  for (const app of apps) {
    const pin = settings[app.toUpperCase() + '_DIGEST'];
    assert.equal(services[app].image, settings.REGISTRY + '/ecomsaas/' + app + '@' + pin);
    assert.equal(services[app].labels['com.ecomsaas.release'], settings.ECOMSAAS_IMAGE_TAG);
  }
  assert.match(services.redis.image, /^redis:7-alpine@sha256:[a-f0-9]{64}$/);
});

test('Portainer refuses missing digests, tag, registry or Redis password', () => {
  for (const app of apps) render(app.toUpperCase() + '_DIGEST');
  for (const key of ['ECOMSAAS_IMAGE_TAG', 'REGISTRY', 'REDIS_PASSWORD']) render(key);
});

test('only the API and web clients publish ports, exclusively on loopback', () => {
  const ports = { api: 3000, storefront: 3001, vendor: 3002 };
  for (const [name, service] of Object.entries(render())) {
    const expected = ports[name];
    const published = service.ports ?? [];
    assert.equal(published.length, expected ? 1 : 0, name);
    if (expected) {
      const port = published[0];
      assert.equal(port.host_ip, '127.0.0.1', name);
      assert.equal(port.protocol, 'tcp', name);
      assert.equal(port.target, expected, name);
      assert.equal(Number(port.published), expected, name);
    }
    assert.equal(service.network_mode, undefined, name);
  }
});

test('web servers reach the API on its container port and stay isolated from Redis', () => {
  const { api, worker, redis, storefront, vendor } = render(undefined, { API_HOST_PORT: '4100' });
  assert.deepEqual(Object.keys(api.networks).sort(), ['default', 'ecomsaas_net', 'payments']);
  for (const client of [storefront, vendor]) {
    assert.deepEqual(Object.keys(client.networks).sort(), ['default', 'edge']);
    const shop = client === storefront;
    assert.deepEqual(client.environment, {
      INTERNAL_API_URL: 'http://api:3000',
      PORT: shop ? '3001' : '3002',
      WEB_RUNTIME: 'test',
      STOREFRONT_IMAGE_ORIGINS: '',
      WEB_SITE_URL: shop ? settings.STOREFRONT_URL : settings.VENDOR_URL,
      WEB_SUPABASE_ANON_KEY: settings.SUPABASE_ANON_KEY,
      WEB_SUPABASE_URL: settings.SUPABASE_URL,
      ...(shop
        ? {
            WEB_VENDOR_URL: settings.VENDOR_URL,
            WEB_STRIPE_PUBLISHABLE_KEY: settings.STRIPE_PUBLISHABLE_KEY,
          }
        : { WEB_STOREFRONT_URL: settings.STOREFRONT_URL }),
    });
  }
  for (const backend of [worker, redis]) {
    assert.deepEqual(Object.keys(backend.networks), ['ecomsaas_net']);
  }
});

test('only the catalog clients and upload API receive public image origins', () => {
  const expected = render();
  const origins = 'https://images.example.test,https://cdn.example.test:8443';
  for (const service of [expected.storefront, expected.vendor, expected.api]) {
    service.environment.STOREFRONT_IMAGE_ORIGINS = origins;
  }
  assert.deepEqual(render(undefined, { STOREFRONT_IMAGE_ORIGINS: origins }), expected);
});

test('development Redis requires the same password as the worker and publishes only on loopback', () => {
  const input = read('docker-compose.yml');
  render('REDIS_PASSWORD', {}, input);
  const { redis, worker } = render(undefined, {}, input);
  assert.deepEqual(Object.keys(redis.environment), ['REDIS_PASSWORD']);
  assert.equal(redis.environment.REDIS_PASSWORD, settings.REDIS_PASSWORD);
  assert.equal(worker.environment.REDIS_PASSWORD, settings.REDIS_PASSWORD);
  assert.equal(worker.environment.REDIS_HOST, 'redis');
  assert.equal(worker.environment.REDIS_PORT, '6379');
  assert.equal(worker.environment.REDIS_URL, undefined);
  assert.equal(worker.depends_on.redis.condition, 'service_healthy');
  assert.equal(redis.ports.length, 1);
  assert.equal(redis.ports[0].host_ip, '127.0.0.1');
  assert.equal(Number(redis.ports[0].published), 6379);
  assert.equal(redis.ports[0].target, 6379);
  assert.equal(redis.volumes[0].source, 'redis-data');
  assert.match(
    redis.command.join(' '),
    /--appendonly yes --maxmemory 256mb --maxmemory-policy noeviction/
  );
  assert.ok(!JSON.stringify([redis.command, redis.healthcheck]).includes(settings.REDIS_PASSWORD));
});

test('backend-only stack confines its configurable API port to loopback', () => {
  const input = read('docker-compose.ecomsaas.local.yml');
  const env = { STRIPE_WEBHOOK_SECRET: 'fixture' };
  const expected = render(undefined, env, input);
  const origin = 'https://images.example.test';
  const scoped = render(undefined, { ...env, STOREFRONT_IMAGE_ORIGINS: origin }, input);
  assert.equal(scoped.api.environment.STOREFRONT_IMAGE_ORIGINS, origin);
  assert.equal(scoped.worker.environment.STOREFRONT_IMAGE_ORIGINS, undefined);
  assert.equal(expected.api.ports.length, 1);
  assert.equal(expected.api.ports[0].host_ip, '127.0.0.1');
  assert.equal(Number(expected.api.ports[0].published), 3000);
  assert.equal(expected.api.ports[0].target, 3000);
  assert.equal(expected.redis.ports, undefined);
  assert.equal(expected.worker.ports, undefined);
  const custom = render(undefined, { ...env, API_HOST_PORT: '4100' }, input);
  assert.equal(Number(custom.api.ports[0].published), 4100);
  expected.api.ports[0].published = custom.api.ports[0].published;
  assert.deepEqual(custom, expected);
});

test('host port overrides change only the three published ports', () => {
  const defaults = render();
  const overrides = {
    API_HOST_PORT: '4100',
    STOREFRONT_HOST_PORT: '4101',
    VENDOR_HOST_PORT: '4102',
  };
  const customized = render(undefined, overrides);
  for (const name of ['api', 'storefront', 'vendor']) {
    const expected = overrides[name.toUpperCase() + '_HOST_PORT'];
    assert.equal(String(customized[name].ports[0].published), expected);
    defaults[name].ports[0].published = customized[name].ports[0].published;
  }
  assert.deepEqual(customized, defaults);
});

test('containers run without extra privileges, builds or mounts except Redis data and the signing volume', () => {
  for (const [name, service] of Object.entries(render())) {
    assert.equal(service.build, undefined, name);
    assert.ok(!service.privileged, name);
    assert.deepEqual(service.security_opt, ['no-new-privileges:true'], name);
    assert.deepEqual(service.cap_drop, ['ALL'], name);
    for (const field of ['cap_add', 'devices', 'volumes_from']) {
      assert.deepEqual(service[field] ?? [], [], name + ' ' + field);
    }
    const mounts = (service.volumes ?? []).map(({ type, source, target }) => [
      type,
      source,
      target,
    ]);
    assert.deepEqual(
      mounts,
      name === 'redis'
        ? [['volume', 'redis_data', '/data']]
        : ['stripe', 'api'].includes(name)
          ? [['volume', 'signing', '/run/stripe']]
          : [],
      name
    );
  }
});

test('only the worker consumes queues and Redis authentication stays out of command arguments', () => {
  const { api, worker, redis } = render();
  for (const service of [api, worker]) {
    const env = service.environment;
    assert.equal(service.depends_on.redis.condition, 'service_healthy');
    assert.equal(env.NODE_ENV, 'production');
    assert.equal(env.REQUIRE_STRIPE_TEST_KEY, 'true');
    assert.equal(env.SECRETS_PROVIDER, 'env');
    assert.equal(env.REDIS_HOST, 'redis');
    assert.equal(env.REDIS_PORT, '6379');
    assert.equal(env.REDIS_URL, undefined);
    for (const key of [
      'REDIS_PASSWORD',
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'STRIPE_SECRET_KEY',
    ]) {
      assert.equal(env[key], settings[key], key);
    }
  }
  for (const key of ['SUPABASE_ANON_KEY', 'SUPABASE_JWT_SECRET', 'CORS_ORIGIN']) {
    assert.equal(api.environment[key], settings[key], key);
    assert.equal(worker.environment[key], undefined, key);
  }
  assert.equal(api.environment.PORT, '3000');
  assert.equal(api.environment.STRIPE_WEBHOOK_SECRET, undefined);
  assert.equal(api.environment.STRIPE_WEBHOOK_SECRET_FILE, '/run/stripe/signing');
  assert.equal(api.volumes[0].read_only, true);
  // The API must be able to restart while the last delivery is marked failed.
  assert.equal(api.depends_on.stripe.condition, 'service_started');
  const { stripe } = render();
  assert.deepEqual(Object.keys(stripe.networks), ['payments']);
  assert.deepEqual(stripe.environment, {
    HOME: '/tmp',
    STRIPE_API_KEY: settings.STRIPE_SECRET_KEY,
  });
  assert.equal(stripe.read_only, true);
  assert.match(stripe.image, /@sha256:[a-f0-9]{64}$/);
  assert.match(api.healthcheck.test[3], /database/);
  assert.match(api.healthcheck.test[3], /redis/);
  assert.equal(api.environment.EMAIL_CONSUMER_ENABLED, 'false');
  assert.equal(api.environment.AUTOMATION_QUEUE_ENABLED, 'true');
  assert.equal(worker.environment.QUEUE_NAME, 'ecomsaas-automation');
  assert.equal(worker.environment.EMAIL_QUEUE_NAME, 'ecomsaas');
  assert.equal(worker.environment.WORKER_MODE, 'all');

  assert.equal(redis.user, 'redis');
  assert.deepEqual(redis.environment, { REDIS_PASSWORD: settings.REDIS_PASSWORD });
  const command = redis.command.join(' ');
  const check = redis.healthcheck.test.join(' ');
  assert.ok(!command.includes(settings.REDIS_PASSWORD) && !check.includes(settings.REDIS_PASSWORD));
  assert.match(command, /redis-server - --appendonly yes --maxmemory-policy noeviction <<EOF/);
  assert.match(command, /requirepass \${1,2}REDIS_PASSWORD/);
  assert.match(check, /REDISCLI_AUTH="\${1,2}REDIS_PASSWORD" redis-cli ping/);
});

test('local release inputs and receipts are excluded from Git and Docker contexts', () => {
  for (const file of ['.gitignore', '.dockerignore']) {
    const rules = read(file).split(/\r?\n/);
    for (const rule of [
      '**/*.env',
      '**/*.env.local',
      '**/*.pem',
      '**/*.key',
      '**/portainer-release*.json',
    ]) {
      assert.ok(rules.includes(rule), file + ' must ignore ' + rule);
    }
  }
});

test('optional tunnel has no host port, backend network or other credentials', () => {
  const overlay = read('docker-compose.tunnel.yml');
  const merged = source.replace(
    '\nservices:\n',
    '\nservices:\n' + overlay.split('\nservices:\n')[1]
  );
  const services = render(undefined, { CLOUDFLARE_TUNNEL_TOKEN: 'fixture-token' }, merged);
  const { cloudflared, ...core } = services;
  assert.deepEqual(core, render());
  assert.deepEqual(Object.keys(cloudflared.networks), ['edge']);
  assert.deepEqual(cloudflared.environment, {
    TUNNEL_TOKEN: 'fixture-token',
    TUNNEL_METRICS: '127.0.0.1:20241',
  });
  assert.equal(cloudflared.ports, undefined);
  assert.equal(cloudflared.read_only, true);
  assert.match(cloudflared.image, /@sha256:[a-f0-9]{64}$/);
  assert.ok(!cloudflared.command.join(' ').includes('fixture-token'));
  render('CLOUDFLARE_TUNNEL_TOKEN', {}, merged);
});

function tunnelProfile(profile) {
  const result = spawnSync(
    'python3',
    [
      '-B',
      '-c',
      `
import sys
sys.path.insert(0,'scripts/ops')
import release_portainer as r
print(r.${profile}(r.with_tunnel((r.REPO/r.COMPOSE).read_text(),(r.REPO/r.TUNNEL).read_text())))
`,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 0);
  return result.stdout;
}

test('the optional private template passes only the matching alias to each web server', () => {
  const template = tunnelProfile('with_private_aliases');
  const token = { CLOUDFLARE_TUNNEL_TOKEN: 'connector-fixture' };
  const aliases = {
    STOREFRONT_PRIVATE_ORIGIN: 'https://private.example.test:4101',
    VENDOR_PRIVATE_ORIGIN: 'https://private.example.test:4102',
  };
  assert.deepEqual(render(undefined, aliases), render());
  const expected = render(undefined, token, template);
  assert.equal(expected.storefront.environment.WEB_PRIVATE_ORIGIN, '');
  assert.equal(expected.vendor.environment.WEB_PRIVATE_ORIGIN, '');
  expected.storefront.environment.WEB_PRIVATE_ORIGIN = aliases.STOREFRONT_PRIVATE_ORIGIN;
  expected.vendor.environment.WEB_PRIVATE_ORIGIN = aliases.VENDOR_PRIVATE_ORIGIN;
  assert.deepEqual(render(undefined, { ...token, ...aliases }, template), expected);
});

test('the portfolio profile keeps the same services and scopes the new runtime secrets', () => {
  const template = tunnelProfile('with_portfolio');
  const portfolio = {
    PUBLIC_STOREFRONT_ORIGIN: 'https://demo.example.test',
    CLOUDFLARE_TUNNEL_TOKEN: 'connector-fixture',
    PORTFOLIO_INTERNAL_KEY: digest('scoped'),
    CF_ACCESS_TEAM_URL: 'https://fixture.cloudflareaccess.com',
    STOREFRONT_ACCESS_AUD: digest('buyer'),
    VENDOR_ACCESS_AUD: digest('seller'),
    TURNSTILE_SITE_KEY: 'public-fixture',
    TURNSTILE_SECRET_KEY: 'verification-fixture',
  };
  const apps = render(undefined, portfolio, template);
  assert.deepEqual(Object.keys(apps).sort(), [
    'api',
    'cloudflared',
    'redis',
    'storefront',
    'stripe',
    'vendor',
    'worker',
  ]);
  for (const [service, app] of Object.entries(apps)) {
    const vars = app.environment ?? {};
    assert.equal(vars.WEB_PRIVATE_ORIGIN, undefined);
    assert.equal(
      vars.PORTFOLIO_INTERNAL_KEY,
      ['storefront', 'api'].includes(service) ? portfolio.PORTFOLIO_INTERNAL_KEY : undefined
    );
    assert.equal(
      vars.TURNSTILE_SECRET_KEY,
      service === 'storefront' ? portfolio.TURNSTILE_SECRET_KEY : undefined
    );
    assert.equal(
      vars.STOREFRONT_MODE,
      ['api', 'storefront', 'vendor'].includes(service) ? 'portfolio' : undefined
    );
  }
  assert.equal(apps.storefront.environment.WEB_ACCESS_AUD, portfolio.STOREFRONT_ACCESS_AUD);
  assert.equal(apps.vendor.environment.WEB_ACCESS_AUD, portfolio.VENDOR_ACCESS_AUD);
  assert.equal(apps.api.environment.PORTFOLIO_CHECKOUT_LIMIT, '5');
  render('TURNSTILE_SECRET_KEY', portfolio, template);
});
