"""Offline host-side checks. All worker identities and output are synthetic."""
from contextlib import redirect_stderr
import fcntl
import io
import itertools
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import collect_operations as ops


NOW = 1800000000
WORKER = 'a' * 64
IMAGE = 'registry.example.test/ecomsaas/worker@sha256:' + 'b' * 64
IDENTITY = f'{WORKER} fixture worker {IMAGE} true start'.encode()


def sample(missing=(), attention=0, *, now=NOW, database=None):
    rows = [f'timestamp_seconds {now}', f'attention {attention}']
    for source, fields in ops.SOURCES.items():
        label = '{source="' + source + '"}'
        rows.append(f'available{label} {int(source not in missing)}')
        if source not in missing:
            counts = database if source == 'database' and database else {}
            rows.extend(f'{field}{label} {counts.get(field, 0)}' for field in sorted(fields))
    return ''.join('ecomsaas_operations_' + row + '\n' for row in rows).encode()


def result(output, code=0):
    return subprocess.CompletedProcess([], code, stdout=output)


class CollectorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.directory.chmod(0o750)
        self.metrics = self.directory / 'ecomsaas_operations.prom'
        self.status = self.directory / 'ecomsaas_operations_collector.prom'
        self.env = dict(WORKER_CONTAINER=WORKER, WORKER_IMAGE=IMAGE,
                        COMPOSE_PROJECT_NAME='fixture', METRICS_DIR=tmp.name)

    def test_all_valid_shapes_and_exit_statuses(self):
        self.assertEqual(len(sample().splitlines()), 41)
        for n in range(4):
            for missing in itertools.combinations(ops.SOURCES, n):
                for attention in (0, 1):
                    code = 2 if missing else attention
                    ops.validate(sample(missing, attention), code, NOW)
                    with self.assertRaises(ValueError):
                        ops.validate(sample(missing, attention), (code + 1) % 3, NOW)

    def test_invalid_output(self):
        data = sample()
        for invalid in (
            b'', data.splitlines(keepends=True)[0], data[:-1], data + b'\n',
            data + data, data + b'\xff\n', data + b'private fixture\n',
            data.replace(b'paused', b'unexpected'), data.replace(b'email"', b'private"'),
            data.replace(b'attention 0', b'attention 2'), data.replace(b' 0\n', b' -1\n'),
            data.replace(b' 0\n', b' 9007199254740992\n'),
            data.replace(b' 0\n', b' 1.5\n'), data.replace(b' 1\n', b' 0\n'),
            data.replace(b' 1\n', b' 2\n'), data * 10,
        ):
            with self.assertRaises(ValueError):
                ops.validate(invalid, 0, NOW)
        for now in (NOW - 1, NOW + 31):
            with self.assertRaises(ValueError):
                ops.validate(data, 0, now)

    def test_export_failure_and_recovery(self):
        with patch.object(ops.time, 'time', return_value=NOW), patch.object(ops, 'docker') as run:
            for data, code in ((sample(attention=1), 1), (sample(['email'], 1), 2), (sample(), 0)):
                run.side_effect = [result(IDENTITY), result(data, code), result(IDENTITY)]
                ops.collect(self.env)
                self.assertEqual(self.metrics.read_bytes(), data)
                self.assertEqual(self.status.read_text(), 'ecomsaas_operations_collection_success 1\n')
                self.assertEqual(run.call_args_list[-2].args,
                                 ('exec', WORKER, 'node', 'dist/operations.js', '--prometheus'))
                for file in self.directory.iterdir():
                    self.assertEqual(file.stat().st_mode & 0o777, 0o640)
                run.side_effect = [result(IDENTITY), result(b'private fixture\n'), result(IDENTITY)]
                with self.assertRaises(ValueError):
                    ops.collect(self.env)
                self.assertEqual(self.metrics.read_bytes(), data)
                self.assertEqual(self.status.read_text(), 'ecomsaas_operations_collection_success 0\n')

    def test_wrong_container_or_start_time(self):
        for field in IDENTITY.split()[:5]:
            with patch.object(ops, 'docker', return_value=result(IDENTITY.replace(field, b'wrong'))) as run:
                with self.assertRaises(ValueError):
                    ops.collect(self.env)
                self.assertEqual(run.call_count, 1)
        with patch.object(ops, 'docker', side_effect=[
                result(IDENTITY), result(sample()), result(IDENTITY + b'2')]):
            with self.assertRaises(ValueError):
                ops.collect(self.env)
        self.assertFalse(self.metrics.exists())

    def test_local_engine_only(self):
        with patch.dict(os.environ, DOCKER_CONTEXT='other', DOCKER_HOST='tcp://other.test',
                        WORKER_IMAGE=IMAGE), patch.object(subprocess, 'run') as run:
            ops.docker('inspect', WORKER)
            self.assertEqual(run.call_args.kwargs['env'], {
                'DOCKER_HOST': 'unix:///var/run/docker.sock', 'PATH': os.environ['PATH']})

    def test_reject_ambiguous_target_before_inspection(self):
        with patch.object(ops, 'docker') as run:
            for key, invalid in [('WORKER_CONTAINER', WORKER[:12]),
                                 ('COMPOSE_PROJECT_NAME', ''),
                                 ('WORKER_IMAGE', 'registry.example.test/ecomsaas/worker:latest')]:
                with self.assertRaises(ValueError):
                    ops.sample({**self.env, key: invalid})
            run.assert_not_called()

    def test_timeout_is_sanitized(self):
        with patch.dict(os.environ, self.env), patch.object(subprocess, 'run', side_effect=[
                result(IDENTITY), subprocess.TimeoutExpired('private fixture', 15)]) as run:
            errors = io.StringIO()
            with redirect_stderr(errors):
                self.assertEqual(ops.main(), 1)
            self.assertNotIn('private fixture', errors.getvalue())
            self.assertNotIn(WORKER, errors.getvalue())
            self.assertEqual(run.call_args.kwargs['timeout'], 15)
            self.assertEqual(run.call_args.kwargs['stderr'], subprocess.DEVNULL)
            self.assertFalse(self.metrics.exists())

    def test_single_writer_and_directory_policy(self):
        fd = os.open(self.directory, os.O_DIRECTORY | os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                ops.collect(self.env)
        finally:
            os.close(fd)
        self.directory.chmod(0o770)
        with self.assertRaises(ValueError):
            ops.collect(self.env)
        self.assertFalse(self.status.exists())

    def test_failed_atomic_replace(self):
        self.metrics.write_bytes(b'previous')
        with patch.object(ops.os, 'replace', side_effect=OSError()):
            with self.assertRaises(OSError):
                ops.publish(self.directory, self.directory.stat().st_gid, self.metrics.name, b'new')
        self.assertEqual(self.metrics.read_bytes(), b'previous')
        self.assertEqual(list(self.directory.iterdir()), [self.metrics])
