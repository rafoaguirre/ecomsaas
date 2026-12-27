"""Synthetic, private checkout windows. No real daemon, traces or provider."""
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import collect_checkout as checkout
from test_collect_operations import NOW, WORKER, IMAGE, ops, result

API = 'c' * 64
API_IMAGE = IMAGE.replace('/worker@', '/api@')


def stamp(second):
    return datetime.fromtimestamp(second, timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000000000Z')


def line(stage, outcome, duration=None, when=NOW - 1):
    event = dict(type='commerce.v1', time=stamp(when), stage=stage, outcome=outcome,
                 requestId='private', order='private', unexpected='private')
    if duration is not None:
        event['durationMs'] = duration
    return (stamp(when) + ' ' + json.dumps(event, separators=(',', ':')) + '\n').encode()


def render(streams, end):
    return checkout.render({service: [data] for service, data in streams.items()}, end)


def synthetic_window(end):
    return render({
        'api': line('checkout.create', 'ready', 42, end - 1)
               + line('checkout.create', 'error', 84, end - 1)
               + line('payment.webhook', 'duplicate', 1, end - 1)
               + line('payment.webhook', 'rejected', when=end - 1),
        'worker': line('reconciliation.run', 'ok', 12, end - 1),
    }, end)


class WindowTest(unittest.TestCase):
    def test_nearest_rank_and_bounded_labels(self):
        logs = line('checkout.create', 'started') + line('http', 'error', 50)
        logs += line('private', 'error', 99) + line('checkout.create', 'error', 100)
        logs += b''.join(line('checkout.create', 'ready', i) for i in range(99, 0, -1))
        logs += line('payment.read', 'review', 0)
        data = render({'api': logs}, NOW).decode()
        self.assertNotIn('private', data)
        self.assertNotIn('http', data)
        self.assertIn('completed{stage="checkout.create"} 100\n', data)
        self.assertIn('errors{stage="checkout.create"} 1\n', data)
        for n in (50, 95, 99):
            self.assertIn(f'{{stage="checkout.create",percentile="p{n}"}} {n}\n', data)
        self.assertIn('errors{stage="payment.read"} 0\n', data)
        self.assertIn('duration_milliseconds{stage="payment.read",percentile="p99"} 0\n', data)

    def test_webhook_decisions_and_reconciliation(self):
        logs = b''.join(line(checkout.WEBHOOK, outcome, 8) for outcome in
                        ('duplicate', 'error', 'failed', 'confirmed'))
        logs += line(checkout.WEBHOOK, 'rejected')
        data = render({'api': logs + line(checkout.RUN, 'ok', 2),
                       'worker': line(checkout.RUN, 'error', 11)}, NOW).decode()
        for outcome in ('duplicate', 'rejected', 'failed', 'confirmed', 'error'):
            self.assertIn(f'webhooks{{outcome="{outcome}"}} 1\n', data)
        self.assertIn('completed{stage="payment.webhook"} 4\n', data)
        self.assertIn('errors{stage="payment.webhook"} 1\n', data)
        self.assertIn('completed{stage="reconciliation.run"} 2\n', data)
        self.assertIn('errors{stage="reconciliation.run"} 1\n', data)

    def test_half_open_window_and_idle(self):
        logs = b''.join(line('payment.create', 'ready', 5, t)
                        for t in (NOW - 301, NOW - 300, NOW - 1, NOW))
        logs += (stamp(NOW - 2) + ' unrelated private text\n').encode()
        data = render({'api': logs}, NOW)
        self.assertIn(b'completed{stage="payment.create"} 2\n', data)
        self.assertNotIn(b'private', data)
        idle = render({'api': b'', 'worker': b''}, NOW)
        self.assertNotIn(b'duration_milliseconds', idle)
        self.assertIn(b'completed{stage="checkout.create"} 0\n', idle)

    def test_malformed_or_incomplete_window(self):
        for bad in (None, -1, 1.5, True, 'private', 2**53):
            with self.assertRaises((ValueError, KeyError)):
                render({'api': line('payment.read', 'ready', bad)}, NOW)
        for bad in (line('checkout.cancel', 'private', 1),
                    line('checkout.create', 'ready', 1)[:-3] + b'\n', b'truncated'):
            with self.assertRaises(ValueError):
                render({'api': bad}, NOW)
        with self.assertRaises(ValueError):
            render({'worker': line('payment.read', 'ready', 1)}, NOW)

    def test_private_lines_and_split_traces(self):
        trace = line('payment.read', 'ready', 7)
        marker = b'private-host.invalid Authorization: private'
        noise = stamp(NOW - 1).encode() + b' ' + marker * 1500 + b'\n'
        data = noise + trace.replace(b'private', marker) + noise
        expected = render({'api': trace}, NOW)
        for size in (1, 17, checkout.MAX_TRACE, checkout.CHUNK_SIZE):
            chunks = (data[i:i + size] for i in range(0, len(data), size))
            self.assertEqual(checkout.render({'api': chunks}, NOW), expected)
        oversized = trace[:-1] + b' ' * checkout.CHUNK_SIZE
        for chunks in ([oversized, b'\n'], [trace, noise[:-1]]):
            with self.assertRaises(ValueError):
                checkout.render({'api': chunks}, NOW)

    def test_dump_protection_in_isolated_child(self):
        # The hard limit must never be lowered in the test runner itself.
        code = """
import ctypes, resource, sys
sys.path.insert(0, sys.argv[1])
import collect_checkout
collect_checkout.protect_process()
assert resource.getrlimit(resource.RLIMIT_CORE) == (0, 0)
if sys.platform == 'linux':
    PR_GET_DUMPABLE = 3
    assert ctypes.CDLL(None).prctl(PR_GET_DUMPABLE, 0, 0, 0, 0) == 0
"""
        subprocess.run([sys.executable, '-I', '-B', '-c', code, str(Path(checkout.__file__).parent)],
                       check=True, timeout=10)

    def test_no_access_when_dump_protection_fails(self):
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, METRICS_DIR=tmp), \
                patch.object(checkout, 'protect_process', side_effect=OSError('private')), \
                patch.object(ops, 'docker') as docker, patch.object(checkout, 'read_logs') as read, \
                redirect_stderr(output), redirect_stdout(output):
            directory = Path(tmp)
            directory.chmod(0o750)
            self.assertEqual(checkout.main(), 1)
            docker.assert_not_called()
            read.assert_not_called()
            self.assertNotIn('private', output.getvalue())
            self.assertEqual((directory / checkout.FILE).read_text(), checkout.PREFIX + 'collection_success 0\n')

    def test_abort_closes_active_stream_and_discards_partial_counts(self):
        def interrupted():
            yield line('payment.read', 'ready', 7)
            raise subprocess.TimeoutExpired('private', 10)

        with tempfile.TemporaryDirectory() as tmp, patch.object(checkout, 'protect_process'), \
                patch.dict(os.environ, METRICS_DIR=tmp, API_CONTAINER=API, WORKER_CONTAINER=WORKER), \
                patch.object(checkout.time, 'time', return_value=NOW), \
                patch.object(ops, 'identity', return_value=stamp(NOW - 600)), \
                patch.object(checkout, 'read_logs') as read:
            directory = Path(tmp)
            directory.chmod(0o750)
            for stream in (interrupted(), io.BytesIO(line('payment.read', 'private', 7))):
                unused = io.BytesIO()
                read.side_effect = [stream, unused]
                output = io.StringIO()
                with redirect_stdout(output), redirect_stderr(output):
                    self.assertEqual(checkout.main(), 1)
                self.assertNotIn('private', output.getvalue())
                self.assertTrue(unused.closed)
                if isinstance(stream, io.BytesIO):
                    self.assertTrue(stream.closed)
                self.assertEqual((directory / checkout.FILE).read_text(), checkout.PREFIX + 'collection_success 0\n')

    def test_bounded_docker_output(self):
        popen = subprocess.Popen
        for code, limit, valid in ((0, 5, True), (1, 5, False), (0, 4, False)):
            def fake(command, **kwargs):
                self.assertEqual(command, ['docker', 'logs', '--timestamps', '--since',
                                           str(NOW - 300), '--until', str(NOW), API])
                self.assertEqual(kwargs['env'], ops.docker_env())
                self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)
                return popen([sys.executable, '-I', '-c', f'print("test"); exit({code})'], **kwargs)
            with patch.object(subprocess, 'Popen', fake), patch.object(checkout, 'MAX_BYTES', limit):
                if valid:
                    self.assertEqual(b''.join(checkout.read_logs(API, NOW)), b'test\n')
                else:
                    with self.assertRaises(ValueError):
                        b''.join(checkout.read_logs(API, NOW))

    def test_pins_restarts_partial_reads_and_recovery(self):
        api = f'{API} fixture api {API_IMAGE} true {stamp(NOW - 600)}'.encode()
        worker = f'{WORKER} fixture worker {IMAGE} true {stamp(NOW - 600)}'.encode()
        with tempfile.TemporaryDirectory() as tmp, patch.object(checkout.time, 'time', return_value=NOW + 17), \
                patch.object(checkout, 'protect_process'), patch.object(ops, 'docker') as inspect, \
                patch.object(checkout, 'read_logs') as read, \
                patch.dict(os.environ, METRICS_DIR=tmp, COMPOSE_PROJECT_NAME='fixture',
                           WORKER_CONTAINER=WORKER, WORKER_IMAGE=IMAGE, API_CONTAINER=API,
                           API_IMAGE=API_IMAGE):
            directory = Path(tmp)
            directory.chmod(0o750)
            file = directory / checkout.FILE
            for identities, logs in (
                ([api.replace(b'fixture', b'private')], []),
                ([api, worker, api, worker + b'2'], [b'', b'']),
                ([api, worker.replace(stamp(NOW - 600).encode(), stamp(NOW - 1).encode())], []),
                ([api, worker], [b'', subprocess.TimeoutExpired('private', 10)]),
                ([api, worker, api, worker], [line('checkout.create', 'private', 1), b'']),
            ):
                file.write_bytes(b'previous')
                inspect.side_effect = [result(x) for x in identities]
                read.side_effect = [io.BytesIO(x) if isinstance(x, bytes) else x for x in logs]
                errors = io.StringIO()
                with redirect_stderr(errors):
                    self.assertEqual(checkout.main(), 1)
                self.assertNotIn('private', errors.getvalue())
                self.assertEqual(file.read_text(), checkout.PREFIX + 'collection_success 0\n')
            inspect.side_effect = [result(x) for x in (api, worker, api, worker)]
            read.side_effect = [io.BytesIO(line('payment.read', 'ready', 1)), io.BytesIO()]
            self.assertEqual(checkout.main(), 0)
            self.assertEqual(file.stat().st_mode & 0o777, 0o640)
            self.assertNotIn('private', file.read_text())
            self.assertIn(f'window_end_seconds {NOW}\n', file.read_text())
            self.assertEqual([c.args for c in read.call_args_list[-2:]], [(API, NOW), (WORKER, NOW)])
