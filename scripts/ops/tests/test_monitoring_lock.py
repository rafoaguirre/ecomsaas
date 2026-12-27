"""Image locks must leave the rest of the rendered monitoring project intact."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest


check_lock = runpy.run_path(str(Path(__file__).with_name('smoke-monitoring.py')))['check_lock']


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
