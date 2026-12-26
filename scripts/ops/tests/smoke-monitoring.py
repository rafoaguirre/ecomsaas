"""Check the real standalone project with generated data and no application access."""
import base64
import json
import os
from pathlib import Path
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

ROOT = Path(__file__).resolve().parents[3]
DASHBOARD = ROOT / 'infra/monitoring/grafana/dashboards/operations.json'
SOURCE = 'ecomsaas-prometheus'


def check_config(compose, directory):
    config = json.loads(compose('config', '--format', 'json'))
    services = config['services']
    assert set(services) == {'grafana', 'prometheus', 'alertmanager', 'reader'}
    assert config['networks']['metrics']['internal']
    assert not any(network.get('external') for network in config['networks'].values())
    assert not any(volume.get('external') for volume in config['volumes'].values())
    for name, service in services.items():
        assert service['read_only'] and not service.get('privileged')
        assert 'ALL' in service['cap_drop']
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
    assert grafana['environment']['GF_AUTH_ANONYMOUS_ENABLED'] == 'false'
    assert 'GF_SECURITY_ADMIN_PASSWORD' not in grafana['environment']
    assert grafana['environment']['GF_SECURITY_ADMIN_PASSWORD__FILE'] == '/run/secrets/grafana_admin'
    mount, = services['reader']['volumes']
    assert mount['source'] == str(directory) and not mount['bind'].get('create_host_path')
    print('Monitoring project isolation and mount checks passed')


def dashboard_queries():
    dashboard = json.loads(DASHBOARD.read_text())
    assert dashboard['uid'] == 'ecomsaas-operations'
    panels = dashboard['panels']
    assert len({panel['id'] for panel in panels}) == len(panels)
    expressions = []
    for panel in panels:
        if panel['type'] == 'row':
            continue
        assert panel['datasource']['uid'] == SOURCE
        for target in panel['targets']:
            expr = target['expr']
            assert 'job="ecomsaas-operations"' in expr
            expressions.append(expr)
    metrics = {'collection_success', 'timestamp_seconds', 'attention', 'available',
               *ops.DATABASE, *ops.QUEUE}
    for metric in metrics:
        assert any('ecomsaas_operations_' + metric + '{' in expr for expr in expressions), metric
    return expressions


def verify(compose, password, queries):
    address = compose('port', 'grafana', '3000').strip()
    assert address.startswith('127.0.0.1:')
    auth = base64.b64encode(('admin:' + password).encode()).decode()
    opener = build_opener(ProxyHandler({}))

    def get(path, authenticated=True):
        headers = {'Authorization': 'Basic ' + auth} if authenticated else {}
        with opener.open(Request('http://' + address + path, headers=headers), timeout=5) as response:
            return json.load(response)

    def query(expr):
        path = '/api/datasources/proxy/uid/' + SOURCE + '/api/v1/query?'
        return get(path + urlencode({'query': expr}))['data']['result']

    dashboard = '/api/dashboards/uid/ecomsaas-operations'
    # Allow two full one-minute intervals for scraping and rule evaluation.
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        try:
            if (get(dashboard)['dashboard']['uid'] == 'ecomsaas-operations'
                    and query('ALERTS{job="ecomsaas-operations",alertname="OperationsPaymentReview",'
                              'alertstate="firing"}')):
                break
        except (URLError, TimeoutError, ConnectionError):
            pass
        time.sleep(3)
    else:
        raise RuntimeError('Dashboard, datasource or synthetic review alert unavailable')
    try:
        get(dashboard, authenticated=False)
    except HTTPError as error:
        assert error.code in (401, 403)
    else:
        raise AssertionError('Unexpected anonymous dashboard access')
    for expr in queries:
        assert query(expr), expr
    assert not query('node_uname_info{job="ecomsaas-operations"}')
    compose('exec', '-T', 'alertmanager', '/bin/amtool', 'check-config',
            '/etc/alertmanager/alertmanager.yml')
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        alerts = json.loads(compose(
            'exec', '-T', 'alertmanager', '/bin/amtool',
            '--alertmanager.url=http://127.0.0.1:9093', '--output=json',
            'alert', 'query', 'alertname=OperationsPaymentReview') or '[]')
        if alerts and alerts[0]['labels']['source'] == 'database':
            break
        time.sleep(3)
    else:
        raise RuntimeError('Synthetic review did not reach Alertmanager')
    print('Authenticated dashboard, all queries and synthetic payment alert passed')


def main():
    if sys.argv[1:] not in ([], ['--check']):
        raise SystemExit('Expected no arguments or --check')
    queries = dashboard_queries()
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp).resolve() / 'metrics'
        directory.mkdir(mode=0o750)
        directory.chmod(0o750)
        publish(directory, 1)
        secret = directory.parent / 'bootstrap'
        password = secrets.token_hex(32)
        secret.write_text(password)
        # Isolated under a 0700 parent. Only the Grafana test container mounts this file.
        secret.chmod(0o444)
        env = dict(PATH=os.environ['PATH'], HOME=os.environ['HOME'],
                   DOCKER_HOST='unix:///var/run/docker.sock', METRICS_DIR=str(directory),
                   METRICS_GID=str(directory.stat().st_gid), MONITORING_ADMIN_FILE=str(secret),
                   MONITORING_GRAFANA_PORT='0')
        project = 'operations-test-' + secrets.token_hex(10)

        def compose(*args):
            return subprocess.check_output(
                ['docker', 'compose', '--env-file', os.devnull, '-p', project,
                 '-f', 'docker-compose.monitoring.yml', *args],
                env=env, cwd=ROOT, text=True)

        check_config(compose, directory)
        if sys.argv[1:]:
            return
        try:
            compose('up', '-d')
            verify(compose, password, queries)
        finally:
            # Only this randomly named disposable project owns these test volumes.
            compose('down', '--volumes', '--timeout', '5')


if __name__ == '__main__':
    main()
