"""Publish one closed five-minute window of observed commerce.v1 decisions."""
from collections import Counter, defaultdict
from datetime import datetime
import json
import os
from pathlib import Path
import selectors
import subprocess
import sys
import time

# Run with -I from the reviewed, operator-owned checkout.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect_operations as ops
from collect_operations import require

WINDOW = 300
MAX_BYTES = 8 * 1024 * 1024
PREFIX = 'ecomsaas_operations_checkout_'
FILE = PREFIX + 'window.prom'
WEBHOOK = 'payment.webhook'
RUN = 'reconciliation.run'
# Only terminal decisions from traceOperation, plus pre-handler rejections.
OUTCOMES = {
    'checkout.create': ('ready', 'paid'),
    'checkout.resume': ('ready', 'paid'),
    'checkout.lookup': ('found', 'conflict'),
    'checkout.cancel': ('cancelled', 'busy', 'verify', 'review'),
    'checkout.recover': ('updated', 'ready', 'approved', 'verify', 'expired', 'review', 'busy'),
    'payment.create': ('ready',),
    'payment.read': ('ready', 'review'),
    WEBHOOK: ('duplicate', 'review', 'confirmed', 'failed', 'pending', 'ignored', 'rejected'),
    RUN: ('ok',),
}


def read_logs(container, end):
    # Bound memory even if unrelated application logs flood the window.
    command = ['docker', 'logs', '--timestamps', '--since', str(end - WINDOW),
               '--until', str(end), container]
    deadline = time.monotonic() + 10
    data = bytearray()
    with subprocess.Popen(command, env=ops.docker_env(), stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    require(remaining > 0 and selector.select(remaining))
                    chunk = os.read(process.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    data.extend(chunk)
                    require(len(data) <= MAX_BYTES)
            require(process.wait(timeout=deadline - time.monotonic()) == 0)
        finally:
            if process.poll() is None:
                process.kill()
    return data


def timestamp(value):
    require(value.endswith('Z'))
    return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def render(streams, end):
    timings = defaultdict(list)
    errors = Counter()
    webhooks = Counter()
    for service, data in streams.items():
        require(not data or data.endswith(b'\n'))
        for line in data.split(b'\n'):
            if not line:
                continue
            stamp, separator, body = line.partition(b' ')
            require(separator)
            # Docker may include the boundary instant in both adjacent reads.
            when = timestamp(stamp.decode('ascii'))
            if not end - WINDOW <= when < end or not body.startswith(b'{"type":"commerce.v1"'):
                continue
            require(len(body) <= 4096)
            event = json.loads(body)
            require(event['type'] == 'commerce.v1')
            stage, outcome = event['stage'], event['outcome']
            require(isinstance(stage, str) and isinstance(outcome, str))
            if stage not in OUTCOMES or outcome == 'started':
                continue
            require(service == 'api' or stage == RUN)
            require(outcome == 'error' or outcome in OUTCOMES[stage])
            if stage == WEBHOOK:
                webhooks[outcome] += 1
                if outcome == 'rejected':
                    continue
            duration = event['durationMs']
            require(type(duration) is int and 0 <= duration < 2**53)
            timings[stage].append(duration)
            errors[stage] += int(outcome == 'error')

    rows = ['collection_success 1', f'window_end_seconds {end}']
    for stage in OUTCOMES:
        durations = sorted(timings[stage])
        count = len(durations)
        rows.append(f'completed{{stage="{stage}"}} {count}')
        rows.append(f'errors{{stage="{stage}"}} {errors[stage]}')
        if count:
            for p in (50, 95, 99):
                value = durations[(p * count - 1) // 100]
                rows.append(f'duration_milliseconds{{stage="{stage}",percentile="p{p}"}} {value}')
    for result in (*OUTCOMES[WEBHOOK], 'error'):
        rows.append(f'webhooks{{outcome="{result}"}} {webhooks[result]}')
    return ''.join(PREFIX + row + '\n' for row in rows).encode('ascii')


def sample(env):
    end = int(time.time()) // WINDOW * WINDOW
    starts = {service: ops.identity(env, service) for service in ('api', 'worker')}
    require(all(timestamp(start) <= end - WINDOW for start in starts.values()))
    streams = {service: read_logs(env[service.upper() + '_CONTAINER'], end) for service in starts}
    require(all(ops.identity(env, service) == start for service, start in starts.items()))
    return render(streams, end)


def collect(env):
    with ops.metrics_directory(env) as (directory, group):
        try:
            data = sample(env)
        except (OSError, ValueError, KeyError, RecursionError, subprocess.SubprocessError):
            ops.publish(directory, group, FILE, (PREFIX + 'collection_success 0\n').encode())
            raise
        ops.publish(directory, group, FILE, data)


def main():
    try:
        collect(os.environ)
        return 0
    except (OSError, ValueError, KeyError, RecursionError, subprocess.SubprocessError):
        print('Checkout collection unavailable. Check release pins, uptime and log access.',
              file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
