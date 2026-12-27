"""Check the real standalone project with generated data and no application access."""
import argparse
import base64
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler, Request

sys.path.insert(0, str(Path(__file__).resolve().parent / 'fixtures'))
from alert_receiver import publish
from test_collect_operations import ops
from test_collect_checkout import checkout, synthetic_window

ROOT = Path(__file__).resolve().parents[3]
DASHBOARD = ROOT / 'infra/monitoring/grafana/dashboards/operations.json'
SOURCE = 'ecomsaas-prometheus'
COOKIE = 'ecomsaas_grafana_session'
TARGET = {'job': 'ecomsaas-operations', 'instance': 'ecomsaas-reader'}
REVIEW = {**TARGET, 'source': 'database', 'alertname': 'OperationsPaymentReview',
          'severity': 'critical'}
STATUS = 'ecomsaas:operations_worker_status{job="ecomsaas-operations"}'
FRESH = ' and on (job, instance) ecomsaas:operations_fresh_timestamp_seconds{job="ecomsaas-operations"}'
CHECKOUT_FRESH = ' and on (job, instance) ecomsaas:checkout_fresh_window_seconds{job="ecomsaas-operations"}'


def check_bootstrap(grafana, env, local):
    # Exercise the real entrypoint guard with synthetic input, without starting Grafana.
    shell, flags, script = grafana['entrypoint']
    assert (shell, flags) == ('/bin/sh', '-ec')
    guard, start, rest = script.partition('exec /run.sh')
    assert start and not rest.strip() and '/run/secrets/grafana_admin' in guard
    command = [shell, flags, guard.replace('/run/secrets/grafana_admin', '-')]
    if not local:
        command = ['docker', 'run', '--rm', '-i', '--network', 'none', '--read-only',
                   '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                   '--entrypoint', shell, grafana['image'], *command[1:]]
    valid = secrets.token_hex(16)
    for value, accepted in [(valid, True), (valid + '\n', True), ('', False), (' ' * 32, False),
                            (valid[:-1], False), ('é' * 16, False), (valid + '\nextra', False)]:
        result = subprocess.run(command, input=value, env=env, text=True,
                                stderr=None if accepted else subprocess.PIPE,
                                stdout=subprocess.PIPE, timeout=120, check=False)
        assert not result.stdout and result.returncode == (0 if accepted else 1)
        if not accepted:
            assert 'bootstrap secret' in result.stderr and valid[:-1] not in result.stderr


def check_config(compose, directory, published):
    config = json.loads(compose('config', '--format', 'json'))
    services = config['services']
    assert set(services) == {'grafana', 'prometheus', 'alertmanager', 'reader'}
    assert config['networks']['metrics']['internal']
    assert not any(network.get('external') for network in config['networks'].values())
    assert not any(volume.get('external') for volume in config['volumes'].values())
    for name, service in services.items():
        assert 0 < float(service['cpus']) <= 0.5
        assert 0 < int(service['mem_limit']) <= 512 * 1024 * 1024
        assert service['read_only'] and not service.get('privileged')
        assert 'ALL' in service['cap_drop']
        assert 'no-new-privileges:true' in service['security_opt']
        assert not service.get('network_mode')
        for mount in service.get('volumes', []):
            if mount['type'] == 'bind':
                assert mount['read_only']
                path = Path(mount['source'])
                assert path == directory or path.is_relative_to(ROOT / 'infra/monitoring')
                assert path.exists()
        if name != 'grafana':
            assert not service.get('ports') and not service.get('secrets')
            assert set(service['networks']) == {'metrics'}
    grafana = services['grafana']
    port, = grafana['ports']
    assert port['host_ip'] == '127.0.0.1' and port['target'] == 3000
    assert str(port['published']) == published
    assert grafana['environment']['GF_AUTH_LOGIN_COOKIE_NAME'] == COOKIE
    for setting in ('GF_AUTH_ANONYMOUS_ENABLED', 'GF_USERS_ALLOW_SIGN_UP',
                    'GF_SNAPSHOTS_ENABLED', 'GF_SNAPSHOTS_EXTERNAL_ENABLED',
                    'GF_PUBLIC_DASHBOARDS_ENABLED'):
        assert grafana['environment'][setting] == 'false', setting
    assert 'GF_SECURITY_ADMIN_PASSWORD' not in grafana['environment']
    assert grafana['environment']['GF_SECURITY_ADMIN_PASSWORD__FILE'] == '/run/secrets/grafana_admin'
    mount, = services['reader']['volumes']
    assert mount['source'] == str(directory) and not mount['bind'].get('create_host_path')
    return config


def check_lock(base, locked):
    """Only digest overrides of the four reviewed images may change the rendered project."""
    base = deepcopy(base)
    for name, service in base['services'].items():
        image = locked['services'][name]['image']
        reference, _, digest = image.partition('@')
        original = service['image']
        if (reference not in (original, original.rsplit(':', 1)[0])
                or not re.fullmatch(r'sha256:[0-9a-f]{64}', digest)):
            raise ValueError(f'Missing or unexpected image pin for {name}')
        service['image'] = image
    if base != locked:
        raise ValueError('The image lock changed other Compose settings')


def dashboard_queries():
    dashboard = json.loads(DASHBOARD.read_text())
    assert dashboard['uid'] == 'ecomsaas-operations'
    panels = dashboard['panels']
    assert len({panel['id'] for panel in panels}) == len(panels)
    queries = []
    for panel in panels:
        if panel['type'] == 'row':
            continue
        assert panel['datasource']['uid'] == SOURCE
        for target in panel['targets']:
            expr = target['expr']
            assert 'job="ecomsaas-operations"' in expr
            if panel['type'] == 'timeseries':
                assert target['range'] and not target['instant']
                assert panel['fieldConfig']['defaults']['custom']['spanNulls'] is False
            if target['range'] or expr.startswith('ecomsaas_operations_available{'):
                assert expr.endswith(CHECKOUT_FRESH if checkout.PREFIX in expr else FRESH), expr
            queries.append((expr, target['range']))
    status, = [p for p in panels if p['title'] == 'Worker findings']
    assert [target['expr'] for target in status['targets']] == [STATUS]
    defaults = status['fieldConfig']['defaults']
    names = ['Clear', 'Review', 'Partial', 'Stale', 'Unknown', 'Last review']
    assert defaults['mappings'][0]['options'] == {
        str(index): {'text': name} for index, name in enumerate(names)}
    assert [s['value'] for s in defaults['thresholds']['steps'] if s['color'] == 'green'] == [0]
    metrics = {'collection_success', 'timestamp_seconds', 'available',
               *ops.DATABASE, *ops.QUEUE}
    for metric in metrics:
        assert any('ecomsaas_operations_' + metric + '{' in expr for expr, _ in queries), metric
    for field in ('collection_success', 'window_end_seconds', 'completed', 'errors', 'webhooks'):
        assert any(checkout.PREFIX + field + '{' in expr for expr, _ in queries), field
    for q in ('p50', 'p95', 'p99'):
        assert any(checkout.PREFIX + 'duration_milliseconds{' in expr and f'percentile="{q}"' in expr
                   for expr, _ in queries), q
    return queries


def review_firing(alerts):
    return any(alert['state'] == 'firing' and alert['labels'] == REVIEW for alert in alerts)


def check_target_labels(query):
    # Inspect the actual series behind Grafana. A legend can hide extra labels.
    for metric in ('up', 'ecomsaas_operations_fixture_marker',
                   'ecomsaas_operations_checkout_window_end_seconds',
                   'ecomsaas:checkout_fresh_window_seconds'):
        result = query(metric + '{job="ecomsaas-operations"}')
        if len(result) != 1 or result[0]['metric'] != {'__name__': metric, **TARGET}:
            raise AssertionError('Unexpected monitoring target labels')


def verify(compose, password, queries):
    address = compose('port', 'grafana', '3000').strip()
    assert address.startswith('127.0.0.1:')
    auth = base64.b64encode(('admin:' + password).encode()).decode()
    opener = build_opener(ProxyHandler({}))

    def get(path, authenticated=True):
        headers = {'Authorization': 'Basic ' + auth} if authenticated else {}
        with opener.open(Request('http://' + address + path, headers=headers), timeout=5) as response:
            return json.load(response)

    api = '/api/datasources/proxy/uid/' + SOURCE + '/api/v1/'

    def query(expr, history=False):
        path = api + 'query'
        params = {'query': expr}
        if history:
            end = int(time.time())
            path += '_range'
            params.update(start=end - 180, end=end, step='60s')
        return get(path + '?' + urlencode(params))['data']['result']

    dashboard = '/api/dashboards/uid/ecomsaas-operations'
    # Give provisioning, scraping and evaluation independent budgets. A failed
    # first scrape can cost a whole minute. Never log response bodies or headers.
    def wait_for(stage, check, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                if check():
                    print(f'Monitoring ready: {stage}', flush=True)
                    return
                reason = 'expected sample absent'
            except HTTPError as error:
                reason = f'HTTP {error.code}'
            except (URLError, TimeoutError, ConnectionError) as error:
                reason = type(error).__name__
            time.sleep(3)
        raise RuntimeError(f'Timed out waiting for {stage} ({reason})')

    wait_for('authenticated dashboard',
             lambda: get(dashboard)['dashboard']['uid'] == 'ecomsaas-operations', 120)
    wait_for('private scrape via Grafana',
             lambda: query('up{job="ecomsaas-operations"} == 1'), 135)
    wait_for('synthetic review metric',
             lambda: query('ecomsaas_operations_payment_review{job="ecomsaas-operations",'
                           'source="database"} == 1'), 75)
    # Prometheus can have a firing alert before it appends ALERTS samples
    # during startup restoration. Check the live state and delivery separately.
    wait_for('firing review rule',
             lambda: review_firing(get(api + 'alerts')['data']['alerts']), 135)
    wait_for('worker and checkout recording rules',
             lambda: query(STATUS + ' == 1') and query(
                 'ecomsaas:checkout_fresh_window_seconds{job="ecomsaas-operations"}'), 75)
    check_target_labels(query)
    try:
        get(dashboard, authenticated=False)
    except HTTPError as error:
        assert error.code in (401, 403)
    else:
        raise AssertionError('Unexpected anonymous dashboard access')
    # Check effective settings, not just variables passed to the image.
    settings = get('/api/admin/settings')
    assert settings['auth']['login_cookie_name'] == COOKIE
    assert settings['snapshots']['enabled'] == settings['snapshots']['external_enabled'] == 'false'
    assert settings['public_dashboards']['enabled'] == 'false'
    for expr, history in queries:
        result = query(expr, history)
        assert result, expr
        if expr == STATUS:
            assert len(result) == 1 and result[0]['value'][1] == '1'
        if history:
            assert all(series['values'] for series in result)
            if checkout.PREFIX in expr:
                label = 'outcome' if checkout.PREFIX + 'webhooks' in expr else 'stage'
                latest = {series['metric'][label]: float(series['values'][-1][1])
                          for series in result}
                if label == 'outcome':
                    assert latest['duplicate'] == latest['rejected'] == 1
                elif checkout.PREFIX + 'errors' in expr:
                    assert latest['checkout.create'] == 0.5 and 'checkout.lookup' not in latest
                elif checkout.PREFIX + 'completed' in expr:
                    assert latest['checkout.create'] == 2 and latest['payment.webhook'] == 1
                else:
                    assert latest['checkout.create'] == (42 if 'p50' in expr else 84)
                    assert latest['reconciliation.run'] == 12 and 'checkout.lookup' not in latest
    assert not query('node_uname_info{job="ecomsaas-operations"}')
    compose('exec', '-T', 'alertmanager', '/bin/amtool', 'check-config',
            '/etc/alertmanager/alertmanager.yml')
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        alerts = json.loads(compose(
            'exec', '-T', 'alertmanager', '/bin/amtool',
            '--alertmanager.url=http://127.0.0.1:9093', '--output=json',
            'alert', 'query', 'alertname=OperationsPaymentReview') or '[]')
        if len(alerts) == 1 and alerts[0]['labels'] == REVIEW:
            break
        time.sleep(3)
    else:
        raise RuntimeError('Synthetic review did not reach Alertmanager')
    print('Authenticated dashboard, all queries and synthetic payment alert passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Render and check without Docker Engine')
    parser.add_argument('--lock', type=Path, help='Reviewed Compose image digest override')
    options = parser.parse_args()
    queries = dashboard_queries()
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp).resolve() / 'metrics'
        directory.mkdir(mode=0o750)
        directory.chmod(0o750)
        secret = directory.parent / 'bootstrap'
        password = secrets.token_hex(32)
        secret.write_text(password)
        # Isolated under a 0700 parent. Only the Grafana test container mounts this file.
        secret.chmod(0o444)
        env = dict(PATH=os.environ['PATH'], HOME=os.environ['HOME'],
                   DOCKER_HOST='unix:///var/run/docker.sock', METRICS_DIR=str(directory),
                   METRICS_GID=str(directory.stat().st_gid), MONITORING_ADMIN_FILE=str(secret))
        project = 'operations-test-' + secrets.token_hex(10)
        command = ['docker', 'compose', '--env-file', os.devnull, '-p', project,
                   '-f', 'docker-compose.monitoring.yml']

        def compose(*args):
            return subprocess.check_output([*command, *args], env=env, cwd=ROOT, text=True)

        # Render the documented default separately. Never bind it in a test.
        config = check_config(compose, directory, '3301')
        if options.lock:
            command.extend(['-f', str(options.lock.resolve(strict=True))])
            locked = check_config(compose, directory, '3301')
            check_lock(config, locked)
            config = locked
        env['MONITORING_GRAFANA_PORT'] = '0'
        check_config(compose, directory, '0')
        check_bootstrap(config['services']['grafana'], env, local=options.check)
        print('Monitoring project isolation, bootstrap and port checks passed')
        if options.check:
            return
        try:
            compose('pull', '--policy', 'missing')
            publish(directory, 1)
            ops.publish(directory, directory.stat().st_gid, checkout.FILE,
                        synthetic_window(int(time.time())))
            # The exporter-supplied instance and unrelated labels must both disappear.
            ops.publish(directory, directory.stat().st_gid, 'marker.prom',
                        b'ecomsaas_operations_fixture_marker{instance="fixture.invalid:9100",'
                        b'network_hint="private.invalid"} 1\n')
            compose('up', '-d', '--pull', 'never')
            verify(compose, password, queries)
        finally:
            # Only this randomly named disposable project owns these test volumes.
            compose('down', '--volumes', '--timeout', '5')


if __name__ == '__main__':
    main()
