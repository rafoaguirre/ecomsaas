#!/usr/bin/env python3
"""One test-stack release from a committed EcomSaaS checkout. Default is an offline plan."""
import argparse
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
from urllib.parse import urlencode, urlsplit

REPO = Path(__file__).resolve().parents[2]
BUILDER = 'scripts/ops/build-ecomsaas-images.sh'
CLIENT_BUILDER = 'scripts/ops/build-clients.sh'
COMPOSE = 'docker-compose.portainer.yml'
TAG = 'ECOMSAAS_IMAGE_TAG'
PUBLIC = ('STOREFRONT_URL', 'VENDOR_URL', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_URL',
          'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY')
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


def run(command, cwd, binary=False, client=False):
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
        if client:
            env.update({k: setting(k) for k in PUBLIC})
    result = subprocess.run(command, cwd=cwd, env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, check=False)
    require(result.returncode == 0,
            f'{command[0]} {command[1]} failed. Check prerequisites and local build diagnostics.')
    return result.stdout if binary else result.stdout.decode().strip()


def compose(sha):
    return run(['git', 'show', f'{sha}:{COMPOSE}'], REPO) + '\n'


def exact_main(sha):
    root = 'repos/rafoaguirre/ecomsass'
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
        # Validate every public value before pushing any backend images.
        run(['bash', CLIENT_BUILDER, '--validate-only', registry, sha[:12], platform],
            root, client=True)
        out = run(['bash', BUILDER, '--registry', registry, '--platform', platform,
                   '--tag', sha[:12]], root)
        last = out.splitlines()[-2:]
        require(len(last) == 2 and last[0] == 'REGISTRY=' + registry and
                re.fullmatch(f'{TAG}={sha[:12]}-[0-9a-f]{{32}}', last[1]),
                'Missing completed API and worker publication record.')
        tag = last[1].split('=', 1)[1]
        run(['bash', CLIENT_BUILDER, registry, tag, platform], root, client=True)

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


def request(origin, path, key=None, payload=None, raw=False):
    # No HTTP redirects. Only the Portainer client supplies an API key.
    ctx = ssl.create_default_context(cafile=os.environ.get('PORTAINER_CA_FILE') if key else None)
    conn = http.client.HTTPSConnection(origin.hostname, origin.port, context=ctx, timeout=12)
    headers = {'Cache-Control': 'no-cache'}
    if key:
        headers['X-API-Key'] = key
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    try:
        conn.request('PUT' if payload is not None else 'GET', path,
                     None if payload is None else json.dumps(payload).encode(), headers)
        resp = conn.getresponse()
        require(resp.status == 200, f'HTTP {resp.status}. '
                'Check status before retrying. No further update attempted.')
        data = resp.read(4_194_305)
        require(len(data) <= 4_194_304, 'Unexpectedly large response.')
        return data if raw else json.loads(data)
    finally:
        conn.close()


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
        origins = {v.strip() for v in env['CORS_ORIGIN'].split(',')}
        require(origins == {setting('STOREFRONT_URL'), setting('VENDOR_URL')}
                and env['SUPABASE_URL'] == setting('NEXT_PUBLIC_SUPABASE_URL')
                and env['SUPABASE_ANON_KEY'] == setting('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
                'Client origins or Supabase settings do not match the stack.')
        if env.get('STORAGE_ENDPOINT'):
            https_origin(env['STORAGE_ENDPOINT'])
        return body, env, st.get('UpdateDate')

    def change(self, snapshot, release):
        body, env, _ = snapshot
        pairs = [{'name': k, 'value': v} for k, v in {**env, **release_vars(release)}.items()]
        self.call(self.path + f'?endpointId={self.endpoint}', payload={
            'StackFileContent': body, 'Env': pairs, 'Prune': False, 'RepullImageAndRedeploy': False})

    def sample(self, release):
        query = urlencode({'filters': json.dumps({'label': ['com.docker.compose.project=' + self.name]})})
        rows = self.docker('/containers/json?' + query)
        wanted = set(SERVICES) | {'redis'}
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
            if svc == 'redis':
                if '(healthy)' not in row['Status']:
                    return None
            else:
                if labels.get('com.ecomsaas.release') != release['tag']:
                    return None
                img = row['ImageID']
                require(re.fullmatch(DIGEST, img), 'Unexpected Docker image ID.')
                meta = self.docker(f'/images/{img}/json')
                expect = f"{release['registry']}/ecomsaas/{svc}@{release['digests'][svc]}"
                require(expect in (meta.get('RepoDigests') or []),
                        f'Running {svc} digest differs from the release.')
            live[svc] = cid
        if set(live) != wanted:
            return None
        worker = '/containers/' + live['worker']
        state = self.docker(worker + '/json')
        require(state['RestartCount'] == 0, 'Worker has restarted. Inspect it in Portainer.')
        logs = self.docker(worker + '/logs?stdout=1&stderr=1&tail=500', raw=True)
        if not all(token in logs for token in (b'Worker ready', b'Job processors registered',
                                                 b'In-process cron scheduler started')):
            return None
        return live

    def verify(self, release, timeout):
        deadline = time.monotonic() + timeout
        prior = None
        while time.monotonic() < deadline:
            st = self.inspect()
            require(st['Status'] in (1, 3), 'Stack stopped or deployment failed. Inspect Portainer.')
            if st['Status'] == 1:
                values = {v['name']: v['value'] for v in st['Env']}
                require(all(values.get(k) == v for k, v in release_vars(release).items()),
                        'The stack reports a different release.')
                current = self.sample(release)
                if current is not None and current == prior and public_checks():
                    print('Verified the application images, worker, Redis and HTTPS routes.')
                    return
                prior = current
            time.sleep(3)
        raise Stop('Verification timed out. Inspect stack, health and worker logs before retrying.')


def public_checks():
    try:
        status = request(https_origin(setting('NEXT_PUBLIC_API_URL')), '/health')
        if status.get('status') != 'ok' or any(
            status.get('checks', {}).get(k) != 'ok' for k in ('database', 'redis')
        ):
            return False
        for var, marker in [('STOREFRONT_URL', b'Welcome back to EcomSaaS'),
                            ('VENDOR_URL', b'Vendor Login')]:
            page = request(https_origin(setting(var)), '/login', raw=True)
            if marker not in page or b'name="email"' not in page:
                return False
        # A failed catalog fetch still renders an HTTP 200 error page.
        page = request(https_origin(setting('STOREFRONT_URL')), '/', raw=True)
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
    args = p.parse_args()
    require((args.action == 'rollback') == bool(args.tag), 'Supply a tag only for rollback.')
    require(args.timeout >= 10, 'Timeout too short.')
    sha = run(['git', 'rev-parse', '--verify', 'HEAD'], REPO)
    body = compose(sha)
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
    for name in PUBLIC[:4]:
        https_origin(setting(name))
    origins = [setting(name) for name in PUBLIC[:4]]
    require(len(set(origins)) == len(origins) and all(v == v.lower() and not v.endswith(':443') for v in origins),
            'Use distinct lowercase API, client and Supabase origins without the default port.')
    profile = [body, platform, *(setting(k) for k in PUBLIC)]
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
    previous = before[1][TAG]
    if args.action == 'check':
        target.verify(read_receipt(previous, registry, fingerprint), args.timeout)
        return
    if args.action == 'rollback':
        release = read_receipt(args.tag, registry, fingerprint)
    else:
        # Keep a usable rollback identity before touching a working release.
        current = read_receipt(previous, registry, fingerprint)
        require(all(before[1][k] == v for k, v in release_vars(current).items()),
                'Current stack differs from its receipt. Review before deploying.')
        release = publish(sha, registry, platform, fingerprint)
        exact_main(sha)
    require(before == target.snapshot(body, registry),
            'Stack changed during preparation. Update cancelled.')
    if any(before[1][k] != v for k, v in release_vars(release).items()):
        print(f'Submitting one stack update. Previous tag: {previous}', flush=True)
        target.change(before, release)
    target.verify(release, args.timeout)


if __name__ == '__main__':
    try:
        main()
    except Stop as exc:
        sys.exit(str(exc))
    except (ValueError, TypeError, OSError, KeyError, AttributeError, http.client.HTTPException,
            tarfile.TarError, IndexError) as exc:
        sys.exit(f'{type(exc).__name__}. Check inputs, connectivity and stack status. '
                 'Response details suppressed to protect credentials.')
