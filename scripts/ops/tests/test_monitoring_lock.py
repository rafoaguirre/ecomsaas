"""Offline checks for the standalone monitoring smoke test."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest


smoke = runpy.run_path(str(Path(__file__).with_name('smoke-monitoring.py')))
check_lock = smoke['check_lock']


class AlertStartupTest(unittest.TestCase):
    def test_only_the_expected_firing_alert_is_ready(self):
        ready = smoke['review_firing']
        labels = dict(job='ecomsaas-operations', source='database', instance='ecomsaas-reader',
                      severity='critical', alertname='OperationsPaymentReview')
        self.assertFalse(ready([]))
        self.assertFalse(ready([dict(state='pending', labels=labels)]))
        for key in ('job', 'source', 'severity', 'alertname', 'instance', 'network_hint'):
            self.assertFalse(ready([dict(state='firing', labels={**labels, key: 'other'})]))
        self.assertTrue(ready([dict(state='firing', labels=labels)]))

    def test_no_target_or_exporter_metadata_in_series(self):
        check = smoke['check_target_labels']
        labels = {'job': 'ecomsaas-operations', 'instance': 'ecomsaas-reader'}

        def query(expr):
            return [{'metric': {'__name__': expr.split('{')[0], **labels}}]

        check(query)
        for key in ('instance', 'exported_instance', 'network_hint'):
            with self.subTest(key=key), self.assertRaises(AssertionError):
                labels[key] = 'fixture.invalid:9100'
                check(query)
            labels = {'job': 'ecomsaas-operations', 'instance': 'ecomsaas-reader'}


class MonitoringLockTest(unittest.TestCase):
    def setUp(self):
        self.base = {'services': {
            name: {'image': 'fixture/' + name + ':v1'}
            for name in ('reader', 'prometheus', 'alertmanager', 'grafana')
        }}
        self.locked = deepcopy(self.base)
        for service in self.locked['services'].values():
            service['image'] += '@sha256:' + 'a' * 64

    def test_all_services_pinned_with_or_without_version_label(self):
        self.locked['services']['reader']['image'] = 'fixture/reader@sha256:' + 'b' * 64
        check_lock(self.base, self.locked)
        self.assertEqual(self.base['services']['reader']['image'], 'fixture/reader:v1')

    def test_reject_incomplete_wrong_or_malformed_pin(self):
        for reference in ('fixture/reader:v1', 'fixture/reader@sha256:bad',
                          'fixture/reader:v2@sha256:' + 'a' * 64,
                          'other/reader:v1@sha256:' + 'a' * 64):
            with self.subTest(reference=reference), self.assertRaises(ValueError):
                self.locked['services']['reader']['image'] = reference
                check_lock(self.base, self.locked)

    def test_reject_non_image_override(self):
        self.locked['services']['grafana']['ports'] = ['3000:3000']
        with self.assertRaises(ValueError):
            check_lock(self.base, self.locked)
