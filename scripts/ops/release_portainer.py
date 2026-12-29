#!/usr/bin/env python3
"""One test-stack release from a committed EcomSaaS checkout. Default is an offline plan."""
import argparse
import base64
from datetime import datetime
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time
from typing import NamedTuple
from html.parser import HTMLParser
from urllib.parse import urlencode, urlsplit

REPO = Path(__file__).resolve().parents[2]
BUILDER = 'scripts/ops/build-ecomsaas-images.sh'
CLIENT_BUILDER = 'scripts/ops/build-clients.sh'
COMPOSE = 'docker-compose.portainer.yml'
TAG = 'ECOMSAAS_IMAGE_TAG'
TUNNEL = 'docker-compose.tunnel.yml'
WEB_ORIGINS = ('STOREFRONT_URL', 'VENDOR_URL')
PRIVATE_ORIGINS = ('STOREFRONT_PRIVATE_ORIGIN', 'VENDOR_PRIVATE_ORIGIN')
SERVICES = ('api', 'worker', 'storefront', 'vendor')
DIGEST = r'sha256:[0-9a-f]{64}'
RELEASE = r'[0-9a-f]{12}-[0-9a-f]{32}'


class Stop(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Stop(message)


def setting(name):
    value = os.environ.get(name, '').strip()
    require(value, f'Set {name} first.')
    return value


def run(command, cwd, binary=False):
    # Never export stack credentials, Portainer access or CI tokens to builders.
    allowed = {'HOME', 'USER', 'PATH', 'LANG', 'TMPDIR', 'XDG_RUNTIME_DIR'}
    env = {k: v for k, v in os.environ.items() if k in allowed}
    env['GIT_NO_REPLACE_OBJECTS'] = '1'
    if command[0] == 'gh':
        env['GH_HOST'] = 'github.com'
        env.update({k: os.environ[k] for k in ('GH_TOKEN', 'GITHUB_TOKEN') if k in os.environ})
    if command[0] in ('bash', 'docker'):
        # The image smokes mount local fixtures. Ignore saved remote contexts.
        env.update(DOCKER_HOST='unix:///var/run/docker.sock', BUILDX_BUILDER='default',
                   DOCKER_BUILDKIT='1')
    result = subprocess.run(command, cwd=cwd, env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, check=False)
    require(result.returncode == 0,
            f'{command[0]} {command[1]} failed. Check prerequisites and local build diagnostics.')
    return result.stdout if binary else result.stdout.decode().strip()


def compose(sha):
    return run(['git', 'show', f'{sha}:{COMPOSE}'], REPO) + '\n'


def with_tunnel(body, overlay):
    # Portainer's single-file editor cannot consume Compose overlays directly.
    prefix, marker, services = overlay.partition('\nservices:\n')
    require(marker and services.startswith('  cloudflared:\n') and
            all(line.startswith('#') for line in prefix.splitlines()) and
            body.count('\nservices:\n') == 1, 'Unexpected tunnel overlay.')
    return body.replace(marker, marker + services.rstrip() + '\n\n', 1)


def with_private_aliases(body):
    """Opt in without changing the default template or existing release fingerprints."""
    for site, alias in zip(WEB_ORIGINS, PRIVATE_ORIGINS, strict=True):
        marker = "      WEB_SITE_URL: '${%s:?Set %s}'\n" % (site, site)
        require(body.count(marker) == 1, 'Unexpected private template.')
        body = body.replace(marker, marker + "      WEB_PRIVATE_ORIGIN: '${%s:-}'\n" % alias)
    return body


def with_portfolio(body):
    """Keep the private template byte-for-byte stable. Only the opt-in profile gets new settings."""
    origins = ['PUBLIC_STOREFRONT_ORIGIN', 'CF_ACCESS_TEAM_URL']
    bindings = {
        'storefront': origins + ['STOREFRONT_ACCESS_AUD', 'PORTFOLIO_INTERNAL_KEY',
                                  'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'],
        'vendor': origins + ['VENDOR_ACCESS_AUD'],
        'api': ['PORTFOLIO_INTERNAL_KEY'],
    }
    for service, names in bindings.items():
        start = body.index('\n  ' + service + ':\n')
        offset = body.index('    environment:\n', start) + len('    environment:\n')
        require(not re.search(r'^  [a-z]+:', body[start + 4:offset], re.M),
                'Unexpected portfolio template.')
        fields = ["      STOREFRONT_MODE: portfolio"]
        for name in names:
            target = 'WEB_ACCESS_AUD' if name.endswith('_ACCESS_AUD') else name
            fields.append("      %s: '${%s:?Set %s}'" % (target, name, name))
        if service == 'api':
            for name, default in [('BROWSE', 120), ('SEARCH', 30), ('CHECKOUT', 5)]:
                target = 'PORTFOLIO_' + name + '_LIMIT'
                fields.append("      %s: '${%s:-%d}'" % (target, target, default))
        body = body[:offset] + '\n'.join(fields) + '\n' + body[offset:]
    return body


def exact_main(sha):
    root = 'repos/rafoaguirre/ecomsaas'
    main = run(['gh', 'api', root + '/branches/main', '--jq', '.commit.sha'], REPO)
    require(main == sha, 'HEAD differs from GitHub main.')
    path = f'{root}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha={sha}'
    runs = json.loads(run(['gh', 'api', path], REPO))['workflow_runs']
    require(any(r['head_sha'] == sha and r['conclusion'] == 'success' for r in runs),
            'No successful push CI for this main commit.')


def release_vars(receipt):
    values = {TAG: receipt['tag']}
    for service in SERVICES:
        values[service.upper() + '_DIGEST'] = receipt['digests'][service]
    return values


def extract_build_context(sha, root):
    # Keep the enclosing directory private. Docker preserves nested directory
    # permissions, so the non-root runtime must be able to traverse packages.
    def build_filter(member, destination):
        safe = tarfile.data_filter(member, destination)
        return safe.replace(mode=0o755) if safe and safe.isdir() else safe

    archive = run(['git', 'archive', '--format=tar', sha], REPO, binary=True)
    with tarfile.open(fileobj=io.BytesIO(archive)) as src:
        src.extractall(root, filter=build_filter)


def publish(sha, registry, platform, fingerprint):
    print('Building and testing the four images from the verified commit...', flush=True)
    run(['docker', 'info', '--format', '{{.ServerVersion}}'], REPO)
    with tempfile.TemporaryDirectory(prefix='ecomsaas-release-') as root:
        extract_build_context(sha, root)
        # Validate the build target before publishing any backend images.
        run(['bash', CLIENT_BUILDER, '--validate-only', registry, sha[:12], platform],
            root)
        out = run(['bash', BUILDER, '--registry', registry, '--platform', platform,
                   '--tag', sha[:12]], root)
        last = out.splitlines()[-2:]
        require(len(last) == 2 and last[0] == 'REGISTRY=' + registry and
                re.fullmatch(f'{TAG}={sha[:12]}-[0-9a-f]{{32}}', last[1]),
                'Missing completed API and worker publication record.')
        tag = last[1].split('=', 1)[1]
        run(['bash', CLIENT_BUILDER, registry, tag, platform], root)

    digests = {}
    for service in SERVICES:
        prefix = f'{registry}/ecomsaas/{service}'
        values = json.loads(run(['docker', 'image', 'inspect', '--format',
                                 '{{json .RepoDigests}}', f'{prefix}:{tag}'], REPO))
        matches = [v.split('@')[1] for v in (values or []) if v.startswith(prefix + '@')]
        require(len(matches) == 1 and re.fullmatch(DIGEST, matches[0]),
                f'Cannot establish a unique published digest for {service}.')
        digests[service] = matches[0]
    receipt = dict(registry=registry, tag=tag, commit=sha, digests=digests, profile=fingerprint)
    dest = receipt_path(tag)
    dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with dest.open('x') as fp:
        json.dump(receipt, fp, indent=2)
    for key, value in release_vars(receipt).items():
        print(f'{key}={value}')
    print('Keep the private release receipt for rollback.', flush=True)
    return receipt


def receipt_path(tag):
    require(re.fullmatch(RELEASE, tag), 'Invalid release tag.')
    return Path.home() / '.local' / 'share' / 'ecomsaas-releases' / (tag + '.json')


def read_receipt(tag, registry, fingerprint):
    path = receipt_path(tag)
    require(path.is_file() and not path.is_symlink() and path.stat().st_uid == os.getuid()
            and not path.stat().st_mode & 0o077, 'Missing or unsafe release receipt.')
    data = json.loads(path.read_text())
    require(data['registry'] == registry and data['profile'] == fingerprint and
            re.fullmatch(r'[0-9a-f]{40}', data['commit']) and data['tag'] == tag and
            tag.startswith(data['commit'][:12] + '-') and
            set(data['digests']) == set(SERVICES) and
            all(re.fullmatch(DIGEST, d) for d in data['digests'].values()),
            'Receipt does not match this registry, profile or Compose file.')
    return data


def https_origin(value):
    url = urlsplit(value)
    require(url.scheme == 'https' and url.hostname and url.port != 0 and not url.path
            and not re.search(r'[\s\\?#@]', value) and not value.endswith(':'),
            'Use HTTPS origins without credentials, paths, trailing slashes or queries.')
    return url


def request(origin, path, key=None, payload=None, raw=False, access=False, challenge=False, denied=False):
    # No HTTP redirects. Only the Portainer client supplies an API key.
    ctx = ssl.create_default_context(cafile=os.environ.get('PORTAINER_CA_FILE') if key else None)
    conn = http.client.HTTPSConnection(origin.hostname, origin.port, context=ctx, timeout=12)
    headers = {'Cache-Control': 'no-cache'}
    if challenge or denied:
        require(not access and key is None and payload is None, 'Expected an anonymous GET.')
        headers['Accept'] = 'text/html'
    if access:
        require(not key and payload is None and origin.geturl() in {setting(k) for k in WEB_ORIGINS},
                'Access probes require operator-approved web origins.')
        headers['CF-Access-Client-Id'] = setting('CF_ACCESS_CLIENT_ID')
        headers['CF-Access-Client-Secret'] = setting('CF_ACCESS_CLIENT_SECRET')
    if key:
        headers['X-API-Key'] = key
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    try:
        conn.request('PUT' if payload is not None else 'GET', path,
                     None if payload is None else json.dumps(payload).encode(), headers)
        resp = conn.getresponse()
        if denied:
            return resp.status == 404
        if challenge:
            # Recognize only the standard Access login for this host. Never follow
            # the redirect or record its signed query string.
            location = resp.getheader('Location', '')
            expected = re.escape(origin.hostname)
            return resp.status == 302 and re.fullmatch(
                rf'https://[a-z0-9-]+\.cloudflareaccess\.com/cdn-cgi/access/login/{expected}(\?[^\s#]*)?',
                location) is not None
        require(resp.status == 200, f'HTTP {resp.status}. '
                'Check status before retrying. No further update attempted.')
        data = resp.read(4_194_305)
        require(len(data) <= 4_194_304, 'Unexpectedly large response.')
        return data if raw else json.loads(data)
    finally:
        conn.close()


def require_release_schema(env):
    # Use the operator-approved Supabase endpoint and credentials only. Never
    # follow redirects or include a response body in deployment output.
    origin = https_origin(setting('SUPABASE_URL'))
    key = setting('SUPABASE_SERVICE_ROLE_KEY')
    require(origin.geturl() == env['SUPABASE_URL'] and key == env['SUPABASE_SERVICE_ROLE_KEY'],
            'Confirm the Supabase origin and service credential for this stack.')
    headers = {'apikey': key, 'Content-Type': 'application/json'}
    if not key.startswith('sb_secret_'):
        headers['Authorization'] = 'Bearer ' + key
    conn = http.client.HTTPSConnection(origin.hostname, origin.port, timeout=10)
    try:
        conn.request('POST', '/rest/v1/rpc/backend_ready_20261229', b'{}', headers)
        response = conn.getresponse()
        require(response.status == 200 and response.read(64).strip() == b'true',
                'Check Supabase access and apply schema migrations through 20261229000002.')
    finally:
        conn.close()


def valid_anon(value):
    if re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', value):
        return True
    try:
        if not re.fullmatch(r'[\w-]+\.[\w-]+\.[\w-]+', value, re.ASCII):
            return False
        head, body, sig = (base64.urlsafe_b64decode(p + '=' * (-len(p) % 4)) for p in value.split('.'))
        return (json.loads(head).get('alg') == 'HS256' and len(sig) == 32 and
                json.loads(body).get('role') == 'anon')
    except (ValueError, AttributeError):
        return False


def check_runtime(env):
    origins = [env[k] for k in (*WEB_ORIGINS, 'SUPABASE_URL')]
    aliases = [env[k] for k in PRIVATE_ORIGINS if env.get(k)]
    require(not (aliases and env.get('PUBLIC_STOREFRONT_ORIGIN')),
            'Private aliases and the public profile are mutually exclusive.')
    origins.extend(aliases)
    require(len(set(origins)) == len(origins), 'Client, Supabase and private origins must differ.')
    for value in origins:
        url = https_origin(value)
        canonical = 'https://' + url.hostname + (f':{url.port}' if url.port else '')
        require(value == canonical and len(url.hostname) <= 253 and url.port != 443 and
                re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', url.hostname)
                and url.hostname.split('.')[-1] not in ('localhost','local','internal','home','lan','arpa','localdomain'),
                'Use lowercase HTTPS domain names without paths or default ports.')
    require(valid_anon(env['SUPABASE_ANON_KEY']) and env['SUPABASE_ANON_KEY'] != env['SUPABASE_SERVICE_ROLE_KEY'],
            'Expected a Supabase publishable or anon key.')
    require(re.fullmatch(r'pk_test_[A-Za-z0-9_]+', env['STRIPE_PUBLISHABLE_KEY']),
            'Expected a Stripe test publishable key.')
    require(not env.get('STRIPE_WEBHOOK_SECRET'), 'Remove the legacy signing secret before automatic forwarding.')
    if env.get('CORS_ORIGIN'):
        require(set(env['CORS_ORIGIN'].split(',')) == set(origins[:2]), 'Remove stale CORS settings.')
    # Credentials for protected probes must never come from the target stack.
    access = os.getenv('CF_ACCESS_CLIENT_ID') or os.getenv('CF_ACCESS_CLIENT_SECRET')
    if access or env.get('CLOUDFLARE_TUNNEL_TOKEN'):
        require(setting('CF_ACCESS_CLIENT_ID') and setting('CF_ACCESS_CLIENT_SECRET') and
                all(setting(name) == env[name] for name in WEB_ORIGINS),
                'Verify the two web origins before sending Access credentials.')


class ContainerSample(NamedTuple):
    container_id: str
    restart_count: int
    started_at: str


class Portainer:
    def __init__(self):
        self.origin = https_origin(setting('PORTAINER_URL'))
        self.key = setting('PORTAINER_API_KEY')
        self.stack = int(setting('PORTAINER_STACK_ID'))
        self.endpoint = int(setting('PORTAINER_ENDPOINT_ID'))
        self.name = setting('PORTAINER_STACK_NAME')
        require(min(self.stack, self.endpoint) > 0 and
                re.fullmatch(r'[a-z0-9][a-z0-9_-]*', self.name), 'Invalid stack identity.')
        self.path = f'/api/stacks/{self.stack}'

    def call(self, path, **kw):
        return request(self.origin, path, key=self.key, **kw)

    def docker(self, path, **kw):
        return self.call(f'/api/endpoints/{self.endpoint}/docker' + path, **kw)

    def inspect(self):
        st = self.call(self.path)
        require((st['Id'], st['EndpointId'], st['Name'], st['Type']) ==
                (self.stack, self.endpoint, self.name, 2), 'Wrong Docker Compose target.')
        require(not any(st.get(k) for k in ('GitConfig', 'WorkflowID', 'AutoUpdate',
                                             'AdditionalFiles', 'FromAppTemplate')),
                'Only single-file editor/upload stacks are supported. Git stacks stay attached.')
        return st

    def snapshot(self, expected, registry):
        st = self.inspect()
        require(st['Status'] == 1, 'Expected an active, idle test stack.')
        body = self.call(self.path + '/file')['StackFileContent']
        require(body.replace('\r\n', '\n').strip() == expected.strip(),
                'Installed Compose differs from this release profile. Review separately.')
        env = {pair['name']: pair['value'] for pair in st['Env']}
        require(len(env) == len(st['Env']) and all(isinstance(v, str) and
                not re.fullmatch(r'\*{3,}|<redacted>|\[redacted\]', v.strip(), re.I) for v in env.values()),
                'Cannot preserve duplicate, missing or masked variables.')
        required = re.findall(r'\$\{([A-Z_0-9]+):\?', body)
        require(all(env.get(k, '').strip() for k in required), 'Required stack variables unavailable.')
        mode = env.get('SUPABASE_JWT_MODE') or 'jwks'
        require(mode in ('jwks', 'hs256'), 'Unknown Supabase JWT mode.')
        if mode == 'hs256':
            require(env.get('SUPABASE_JWT_SECRET', '').strip(), 'Legacy Supabase JWT secret required.')
        require(env['REGISTRY'] == registry and re.fullmatch(RELEASE, env[TAG]) and
                all(re.fullmatch(DIGEST, env[s.upper() + '_DIGEST']) for s in SERVICES),
                'Check registry, tag and image digests in Portainer.')
        require(re.fullmatch(r'[sr]k_test_[A-Za-z0-9_]+', env['STRIPE_SECRET_KEY']),
                'Only Stripe test stacks are supported.')
        require(re.fullmatch(r'[a-f0-9]{64}', env['REDIS_PASSWORD']),
                'Use 32 random bytes encoded as lowercase hex for Redis.')
        require(env.get('LOG_LEVEL', 'info') == 'info', 'Set worker LOG_LEVEL to info.')
        check_runtime(env)
        require(('WEB_PRIVATE_ORIGIN:' in body) == any(env.get(key) for key in PRIVATE_ORIGINS),
                'Use --private-aliases and at least one private origin together.')
        if env.get('STORAGE_ENDPOINT'):
            https_origin(env['STORAGE_ENDPOINT'])
        return body, env, st.get('UpdateDate')

    def change(self, snapshot, release):
        body, env, _ = snapshot
        pairs = [{'name': k, 'value': v} for k, v in {**env, **release_vars(release)}.items()]
        self.call(self.path + f'?endpointId={self.endpoint}', payload={
            'StackFileContent': body, 'Env': pairs, 'Prune': False, 'RepullImageAndRedeploy': False})

    def container_sample(self, cid):
        # Inspect responses contain credentials. Keep only the lifecycle fields.
        detail = self.docker(f'/containers/{cid}/json')
        state = detail.get('State')
        count = detail.get('RestartCount')
        require(detail.get('Id') == cid and isinstance(state, dict)
                and type(count) is int and count >= 0, 'Invalid container inspection.')
        health = state.get('Health', {})
        require(isinstance(health, dict), 'Invalid container health inspection.')
        if state.get('Status') != 'running' or (
                'Health' in state and health.get('Status') != 'healthy'):
            return None
        started = state.get('StartedAt')
        try:
            timestamp = datetime.fromisoformat(started)
        except (TypeError, ValueError):
            raise Stop('Invalid container start time.') from None
        require(timestamp.tzinfo is not None and timestamp.year > 1, 'Invalid container start time.')
        # Docker timestamps can carry nanoseconds. Compare the original string.
        return ContainerSample(cid, count, started)

    def sample(self, release, tunnel=False, *, startup=True):
        query = urlencode({'filters': json.dumps({'label': ['com.docker.compose.project=' + self.name]})})
        rows = self.docker('/containers/json?' + query)
        wanted = set(SERVICES) | {'redis', 'stripe'}
        if tunnel:
            wanted.add('cloudflared')
        live = {}
        for row in rows:
            labels = row['Labels']
            svc = labels.get('com.docker.compose.service')
            if labels.get('com.docker.compose.project') != self.name or svc not in wanted:
                continue
            if svc in live or row['State'] != 'running':
                return None
            cid = row['Id']
            require(re.fullmatch(r'[a-f0-9]{64}', cid), 'Unexpected Docker ID.')
            if svc in ('redis', 'api', 'stripe', 'cloudflared') and '(healthy)' not in row['Status']:
                return None
            if svc in SERVICES:
                if labels.get('com.ecomsaas.release') != release['tag']:
                    return None
                img = row['ImageID']
                require(re.fullmatch(DIGEST, img), 'Unexpected Docker image ID.')
                meta = self.docker(f'/images/{img}/json')
                expect = f"{release['registry']}/ecomsaas/{svc}@{release['digests'][svc]}"
                require(expect in (meta.get('RepoDigests') or []),
                        f'Running {svc} digest differs from the release.')
            sample = self.container_sample(cid)
            if sample is None:
                return None
            live[svc] = sample
        if set(live) != wanted:
            return None
        # A long-running release can have rotated startup logs. Compare live
        # identities across publication without requiring historical evidence.
        if not startup:
            return live
        worker = '/containers/' + live['worker'].container_id
        require(live['worker'].restart_count == 0, 'Worker has restarted. Inspect it in Portainer.')
        logs = self.docker(worker + '/logs?stdout=1&stderr=1&tail=500', raw=True)
        if not all(token in logs for token in (b'Worker ready', b'Job processors registered',
                                                 b'In-process cron scheduler started')):
            return None
        return live

    def verify(self, release, timeout, *, tunnel=False, public_storefront=False):
        deadline = time.monotonic() + timeout
        prior = None
        while time.monotonic() < deadline:
            st = self.inspect()
            require(st['Status'] in (1, 3), 'Stack stopped or deployment failed. Inspect Portainer.')
            if st['Status'] == 1:
                values = {v['name']: v['value'] for v in st['Env']}
                require(all(values.get(k) == v for k, v in release_vars(release).items()),
                        'The stack reports a different release.')
                check_runtime(values)
                require(tunnel == bool(values.get('CLOUDFLARE_TUNNEL_TOKEN')),
                        'Tunnel settings changed during verification.')
                current = self.sample(release, tunnel)
                if current is not None and current == prior and public_checks(values, public_storefront):
                    print('Verified the application images, worker, Redis, Stripe listener and HTTPS routes.')
                    return
                prior = current
            time.sleep(3)
        raise Stop('Verification timed out. Inspect stack, health and worker logs before retrying.')


def check_challenges(env, public_storefront):
    # Probe all private routes before sending any service credentials.
    routes = {'VENDOR_URL': ('/', '/login', '/dashboard'),
              'STOREFRONT_URL': ('/', '/login', '/checkout')}
    if public_storefront:
        check_portfolio(env)
    for name, paths in routes.items():
        for path in paths:
            require(request(https_origin(env[name]), path, challenge=True) is True,
                    f'Expected an anonymous Cloudflare Access challenge on {name} {path}.')


def check_portfolio(env):
    origin = setting('PUBLIC_STOREFRONT_ORIGIN')
    require(env.get('CLOUDFLARE_TUNNEL_TOKEN') and origin == env.get('PUBLIC_STOREFRONT_ORIGIN')
            and origin not in {env[k] for k in (*WEB_ORIGINS, 'SUPABASE_URL')}
            and re.fullmatch(r'https://(?:[a-z0-9-]+\.)+[a-z]{2,63}', origin)
            and re.fullmatch(r'https://[a-z0-9-]+\.cloudflareaccess\.com', env.get('CF_ACCESS_TEAM_URL', '')),
            'Check the dedicated public origin and Access team URL.')
    for name in ('PORTFOLIO_INTERNAL_KEY', 'STOREFRONT_ACCESS_AUD', 'VENDOR_ACCESS_AUD'):
        require(re.fullmatch('[0-9a-f]{64}', env.get(name, '')), 'Invalid portfolio configuration.')
    require(env['STOREFRONT_ACCESS_AUD'] != env['VENDOR_ACCESS_AUD'],
            'Use separate private Access applications.')
    require(env['PORTFOLIO_INTERNAL_KEY'] not in (env['REDIS_PASSWORD'], env['VENDOR_ACCESS_AUD'],
            env['STOREFRONT_ACCESS_AUD']), 'Use a dedicated internal key.')
    require(re.fullmatch('0x[A-Za-z0-9_-]{22,23}', env.get('TURNSTILE_SITE_KEY', '')) and
            re.fullmatch('0x[A-Za-z0-9_-]{30,126}', env.get('TURNSTILE_SECRET_KEY', '')),
            'Check the Turnstile credentials.')
    for name in ('BROWSE', 'SEARCH', 'CHECKOUT'):
        require(re.fullmatch('[1-9][0-9]{0,3}', env.get('PORTFOLIO_' + name + '_LIMIT') or '1'),
                'Expected positive portfolio limits.')


# Independent release expectations. Only request these fixed paths, never a URL from HTML.
DEMO_PRODUCTS = {
    'atlantic-roasters': ('first-light', 'breakwater', 'fog-bank', 'tidal', 'south-shore', 'night-watch'),
    'northline-living': ('oat-mug', 'fern-vase', 'clay-bowl', 'tide-mug', 'sand-vase', 'sage-bowl'),
    'harbour-and-field': ('rust-cap', 'moss-tote', 'navy-cap', 'sand-tote', 'spruce-cap', 'red-tote'),
}


class DemoPage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.demo = False
        self.stores = None
        self.links = []

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if fields.get('data-portfolio') == 'demo':
            self.demo = True
        if 'data-store-count' in fields:
            self.stores = fields['data-store-count']
        href = fields.get('href') or ''
        if tag == 'a' and href.startswith('/stores/'):
            self.links.append(href)


def verify_demo(env):
    origin = https_origin(env['PUBLIC_STOREFRONT_ORIGIN'])
    private = (*WEB_ORIGINS, 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
               'STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY', 'TURNSTILE_SECRET_KEY',
               'CF_ACCESS_TEAM_URL', 'STOREFRONT_ACCESS_AUD', 'VENDOR_ACCESS_AUD',
               'PORTFOLIO_INTERNAL_KEY', 'REDIS_PASSWORD', 'CLOUDFLARE_TUNNEL_TOKEN')

    def matches(path, expected):
        page = request(origin, path, raw=True)
        if any(env[name].encode() in page for name in private):
            return False
        parsed = DemoPage()
        parsed.feed(page.decode('utf-8'))
        parsed.close()
        return (parsed.demo and sorted(parsed.links) == sorted(expected) and
                (path != '/' or parsed.stores == str(len(DEMO_PRODUCTS))))

    if not matches('/', ['/stores/' + shop for shop in DEMO_PRODUCTS]):
        return False
    for shop, items in DEMO_PRODUCTS.items():
        path = '/stores/' + shop
        if not matches(path, [path + '/products/' + item for item in items]):
            return False
    return all(request(origin, path, denied=True) for path in
               ('/login', '/register', '/auth/callback', '/orders', '/api/v1/orders/fixture'))


def public_checks(env, public_storefront=False):
    try:
        check_runtime(env)
        if env.get('CLOUDFLARE_TUNNEL_TOKEN'):
            check_challenges(env, public_storefront)
        access = bool(os.getenv('CF_ACCESS_CLIENT_ID'))
        if public_storefront and (not env.get('CLOUDFLARE_TUNNEL_TOKEN') or not verify_demo(env)):
            return False
        for var, marker in [('STOREFRONT_URL', b'Welcome back to EcomSaaS'),
                            ('VENDOR_URL', b'Vendor Login')]:
            page = request(https_origin(env[var]), '/login', raw=True, access=access)
            if marker not in page or b'name="email"' not in page:
                return False
        # A failed catalog fetch still renders an HTTP 200 error page.
        page = request(https_origin(env['STOREFRONT_URL']), '/', raw=True, access=access)
        return re.search(rb'data-store-count="[0-9]+"', page) is not None
    except (Stop, OSError, http.client.HTTPException, ValueError):
        return False


def main():
    os.umask(0o077)
    require(sys.version_info >= (3, 12), 'Use Python 3.12 or later.')
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('action', nargs='?', choices=['plan', 'compose', 'publish', 'check',
                                                 'deploy', 'rollback'], default='plan')
    p.add_argument('tag', nargs='?', help='Previously published tag for rollback only')
    p.add_argument('--timeout', default=240, type=int, help='Verification window in seconds')
    p.add_argument('--tunnel', action='store_true', help='Include the Cloudflare Tunnel connector')
    p.add_argument('--private-aliases', action='store_true',
                   help='Enable exact alternate HTTPS origins on the private profile only.')
    p.add_argument('--public-storefront', action='store_true',
                   help='Add a public demo hostname with --tunnel. Both original sites stay private.')
    args = p.parse_args()
    require(not (args.private_aliases and args.public_storefront),
            'Private aliases cannot be used with the public storefront.')
    require(not args.public_storefront or (args.tunnel and args.action in ('compose', 'publish', 'check', 'deploy', 'rollback')),
            'Use --public-storefront with --tunnel and a release action.')
    require((args.action == 'rollback') == bool(args.tag), 'Supply a tag only for rollback.')
    require(args.timeout >= 10, 'Timeout too short.')
    sha = run(['git', 'rev-parse', '--verify', 'HEAD'], REPO)
    body = compose(sha)
    if args.tunnel:
        body = with_tunnel(body, run(['git', 'show', f'{sha}:{TUNNEL}'], REPO))
    if args.private_aliases:
        body = with_private_aliases(body)
    if args.public_storefront:
        body = with_portfolio(body)
    if args.action == 'compose':
        sys.stdout.write(body)
        return
    print(f'Commit {sha} | {", ".join(SERVICES)} | persistent Redis')
    if args.action == 'plan':
        print('Offline preview. Use publish for first setup or deploy for an existing stack.')
        return
    registry = setting('REGISTRY')
    require(re.fullmatch(r'[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:/[a-z0-9_.-]+)*', registry)
            and any(c in registry.split('/')[0] for c in '.:'),
            'Use a registry hostname with a domain or port and no scheme.')
    platform = os.environ.get('DOCKER_PLATFORM', 'linux/amd64')
    require(platform in ('linux/amd64', 'linux/arm64'), 'Use linux/amd64 or linux/arm64.')
    # Image compatibility is independent of runtime URLs and credentials.
    profile = [body, platform]
    fingerprint = hashlib.sha256(json.dumps(profile).encode()).hexdigest()

    if args.action in ('publish', 'deploy'):
        require(not run(['git', 'status', '--porcelain', '--untracked-files=no'], REPO),
                'Use an unmodified main checkout for publication.')
        exact_main(sha)
    if args.action == 'publish':
        publish(sha, registry, platform, fingerprint)
        return

    target = Portainer()
    before = target.snapshot(body, registry)
    require(args.tunnel == bool(before[1].get('CLOUDFLARE_TUNNEL_TOKEN')),
            'Use the matching tunnel template and token settings.')
    previous = before[1][TAG]
    policy = dict(tunnel=args.tunnel, public_storefront=args.public_storefront)
    if args.tunnel and args.action == 'deploy':
        require(public_checks(before[1], args.public_storefront),
                'Check the Access challenge, service token and application routes before deploying.')
    elif args.tunnel:
        # A rollback must still be possible if the current app cannot serve pages.
        check_challenges(before[1], args.public_storefront)
    if args.action == 'check':
        target.verify(read_receipt(previous, registry, fingerprint), args.timeout, **policy)
        return
    if args.action == 'rollback':
        release = read_receipt(args.tag, registry, fingerprint)
    else:
        # Keep a usable rollback identity before touching a working release.
        current = read_receipt(previous, registry, fingerprint)
        require(all(before[1][k] == v for k, v in release_vars(current).items()),
                'Current stack differs from its receipt. Review before deploying.')
        baseline = target.sample(current, args.tunnel, startup=False)
        require(baseline, 'Current containers are incomplete or unhealthy. Inspect before publishing.')
        require_release_schema(before[1])
        release = publish(sha, registry, platform, fingerprint)
        exact_main(sha)
        require_release_schema(before[1])
        if args.tunnel:
            check_challenges(before[1], args.public_storefront)
            if args.public_storefront:
                require(verify_demo(before[1]), 'Public demo checks changed during publication.')
        require(baseline == target.sample(current, args.tunnel, startup=False),
                'Container identity, restart history or health changed during publication. Update cancelled.')
    require(before == target.snapshot(body, registry),
            'Stack changed during preparation. Update cancelled.')
    if any(before[1][k] != v for k, v in release_vars(release).items()):
        print(f'Submitting one stack update. Previous tag: {previous}', flush=True)
        target.change(before, release)
    target.verify(release, args.timeout, **policy)


if __name__ == '__main__':
    try:
        main()
    except Stop as exc:
        sys.exit(str(exc))
    except (ValueError, TypeError, OSError, KeyError, AttributeError, http.client.HTTPException,
            tarfile.TarError, IndexError) as exc:
        sys.exit(f'{type(exc).__name__}. Check inputs, connectivity and stack status. '
                 'Response details suppressed to protect credentials.')
