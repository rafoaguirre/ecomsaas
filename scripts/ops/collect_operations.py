"""Export one operations.v1 sample from a verified Compose worker on a trusted Linux host."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time


# Wire contract only. The worker owns the thresholds and business decisions.
DATABASE = frozenset("""
    setup_unresolved payment_review payment_failed payment_stale cancellation_claims
    paid_without_receipt delivery_active delivery_expired delivery_failed delivery_suspended
    delivery_exhausted outbox_pending outbox_parked outbox_sequenced dispatch_exhausted
    dispatch_overdue
""".split())
QUEUE = frozenset("""
    waiting active delayed paused retries overdue failed_retained failed_hour
    reconciliation_failed_hour truncated
""".split())
SOURCES = {'database': DATABASE, 'email': QUEUE, 'automation': QUEUE}
LINE = re.compile(r'ecomsaas_operations_([a-z_]+)(?:\{source="([a-z]+)"\})? (0|[1-9][0-9]{0,15})')
PREFIX = 'ecomsaas_operations'
IDENTITY = (
    '{{.Id}} {{index .Config.Labels "com.docker.compose.project"}} '
    '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}} '
    '{{.State.Running}} {{.State.StartedAt}}'
)


def require(condition):
    if not condition:
        raise ValueError('Invalid operations input')


def validate(output, code, now):
    """Reject unknown fields, incomplete groups and disagreement with the CLI exit status."""
    require(0 < len(output) <= 8192 and output.endswith(b'\n'))
    values = {}
    for line in output[:-1].decode('ascii').split('\n'):
        match = LINE.fullmatch(line)
        require(match)
        field, source, raw = match.groups()
        value = int(raw)
        require((field, source) not in values and value < 2**53)
        if field in ('attention', 'available', 'paused', 'truncated'):
            require(value in (0, 1))
        values[field, source] = value

    expected = {('timestamp_seconds', None), ('attention', None)}
    missing = False
    for source, fields in SOURCES.items():
        expected.add(('available', source))
        if values.get(('available', source)):
            expected.update((field, source) for field in fields)
        else:
            missing = True
    require(values.keys() == expected)
    require(0 <= now - values['timestamp_seconds', None] <= 30)
    require(code == (2 if missing else values['attention', None]))


def docker_env():
    return {'PATH': os.environ['PATH'], 'DOCKER_HOST': 'unix:///var/run/docker.sock'}


def docker(*args, timeout=5):
    # Never capture or relay daemon diagnostics, worker stderr or container configuration.
    return subprocess.run(['docker', *args], env=docker_env(), stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=timeout, check=False)


def identity(env, service):
    require(service in ('api', 'worker'))
    container = env[service.upper() + '_CONTAINER']
    project = env['COMPOSE_PROJECT_NAME']
    image = env[service.upper() + '_IMAGE']
    require(re.fullmatch('[a-f0-9]{64}', container))
    require(re.fullmatch('[a-z0-9][a-z0-9_-]*', project))
    require(re.fullmatch(rf'[a-z0-9./:_-]+/ecomsaas/{service}@sha256:[a-f0-9]{{64}}', image))
    info = docker('inspect', '--type', 'container', '--format', IDENTITY, container)
    require(info.returncode == 0)
    fields = info.stdout.decode('ascii').split()
    require(len(fields) == 6 and fields[:5] == [container, project, service, image, 'true'])
    return fields[-1]


def sample(env):
    worker = env['WORKER_CONTAINER']
    started = identity(env, 'worker')
    result = docker('exec', worker, 'node', 'dist/operations.js', '--prometheus', timeout=15)
    require(identity(env, 'worker') == started)
    validate(result.stdout, result.returncode, int(time.time()))
    return result.stdout


def publish(directory, group, name, data):
    # Same filesystem, no partially written .prom file visible to the reader.
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
        path = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.flush()
            os.fchown(tmp.fileno(), -1, group)
            os.fchmod(tmp.fileno(), 0o640)
            os.replace(path, directory / name)
        finally:
            path.unlink(missing_ok=True)


@contextmanager
def metrics_directory(env):
    directory = Path(env['METRICS_DIR'])
    require(directory.is_absolute())
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        info = os.fstat(fd)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) in (0o750, 0o2750))
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield directory, info.st_gid
    finally:
        os.close(fd)


def collect(env):
    with metrics_directory(env) as (directory, group):
        success = 0
        try:
            publish(directory, group, PREFIX + '.prom', sample(env))
            success = 1
        finally:
            status = f'{PREFIX}_collection_success {success}\n'
            publish(directory, group, PREFIX + '_collector.prom', status.encode('ascii'))


def main():
    try:
        collect(os.environ)
        return 0
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        print('Operations collection unavailable. Check target, permissions and worker health.',
              file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
