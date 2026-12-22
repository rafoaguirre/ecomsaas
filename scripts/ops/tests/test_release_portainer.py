"""Offline release tests. Never use a real Docker socket, registry or Portainer API."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release_portainer as r

SHA = '1' * 40
NEW = SHA[:12] + '-' + 'f' * 32
REG = 'images.example.test:5000'
API = 'https://api.example.test'
BODY = (r.REPO / r.COMPOSE).read_text()
ENV = dict(REGISTRY=REG, NEXT_PUBLIC_API_URL=API, PORTAINER_URL='https://portainer.example.test',
           PORTAINER_API_KEY='private-fixture', PORTAINER_STACK_NAME='testing', PORTAINER_STACK_ID='6',
           PORTAINER_ENDPOINT_ID='2', STOREFRONT_URL='https://shop.example.test',
           VENDOR_URL='https://vendor.example.test', NEXT_PUBLIC_SUPABASE_URL='https://db.example.test',
           NEXT_PUBLIC_SUPABASE_ANON_KEY='sb_publishable_fixture',
           NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY='pk_test_fixture')
DIG = 'sha256:' + 'c' * 64
OLD = 'a' * 12 + '-' + 'b' * 32
SAVED = dict(REGISTRY=REG, ECOMSAAS_IMAGE_TAG=OLD, STRIPE_SECRET_KEY='sk_test_fixture',
             REDIS_PASSWORD='a' * 64, MANY_OTHER_SETTINGS='preserve-all',
             SUPABASE_URL=ENV['NEXT_PUBLIC_SUPABASE_URL'], SUPABASE_ANON_KEY=ENV['NEXT_PUBLIC_SUPABASE_ANON_KEY'],
             CORS_ORIGIN=ENV['STOREFRONT_URL'] + ',' + ENV['VENDOR_URL'],
             SUPABASE_SERVICE_ROLE_KEY='private-fixture', SUPABASE_JWT_SECRET='private-fixture',
             STOREFRONT_URL=ENV['STOREFRONT_URL'], VENDOR_URL=ENV['VENDOR_URL'],
             STRIPE_PUBLISHABLE_KEY=ENV['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'])
SAVED.update({s.upper() + '_DIGEST': 'sha256:' + 'b' * 64 for s in r.SERVICES})
HEALTH = {'status': 'ok', 'checks': {'redis': 'ok', 'database': 'ok'}}


class Simulator:
    def __init__(self):
        self.puts = []
        self.env = SAVED.copy()
        self.extra = {}
        self.body = BODY
        self.unhealthy = set()
        self.tunnel = False
        self.homepage = b'<p data-store-count="0">No stores found</p>'
        self.status = [1]
        self.health_requests = 0
        self.digest = DIG
        self.logs = b'Worker ready\nJob processors registered\nIn-process cron scheduler started\n'

    def __call__(self, origin, path, key=None, payload=None, raw=False, access=False):
        if access:
            assert origin.hostname in ('shop.example.test', 'vendor.example.test')
            assert key is None
        if origin.hostname == 'shop.example.test' and path == '/':
            assert key is None and raw
            self.health_requests += 1
            return self.homepage
        if origin.hostname in ('shop.example.test', 'vendor.example.test'):
            assert key is None and path == '/login' and raw
            marker = b'Vendor Login' if origin.hostname.startswith('vendor.') else b'Welcome back to EcomSaaS'
            return marker + b'<input name="email">'
        assert origin.hostname == 'portainer.example.test' and key == 'private-fixture'
        if payload is not None:
            assert path == '/api/stacks/6?endpointId=2'
            self.puts.append(payload)
            self.env = {e['name']: e['value'] for e in payload['Env']}
            self.status = [3, 3, 1]
            return {'Status': 3}
        if path == '/api/stacks/6':
            return dict({'Name': 'testing', 'Id': 6, 'EndpointId': 2, 'Type': 2,
                         'Status': self.status.pop(0) if len(self.status) > 1 else self.status[0],
                         'Env': [{'name': k, 'value': v} for k, v in self.env.items()]}, **self.extra)
        if path == '/api/stacks/6/file':
            return {'StackFileContent': self.body}
        assert path.startswith('/api/endpoints/2/docker/')
        if 'containers/json?' in path:
            return [dict(Id=str(i) * 64, State='running', ImageID=DIG, Status='Up (unhealthy)' if s in self.unhealthy else 'Up (healthy)',
                         Labels={'com.ecomsaas.release': self.env[r.TAG],
                            'com.docker.compose.service': s, 'com.docker.compose.project': 'testing'})
                    for i, s in enumerate(['api', 'worker', 'redis', 'storefront', 'vendor', 'stripe'] + (['cloudflared'] if self.tunnel else []))]
        if '/images/' in path:
            return dict(RepoDigests=[f'{REG}/ecomsaas/{s}@{self.digest}' for s in r.SERVICES])
        if '/logs?' in path:
            return self.logs
        if path.endswith('/json'):
            return {'RestartCount': 0}
        raise AssertionError(path)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.real_request = r.request
        self.check_main = r.exact_main
        self.fake = Simulator()
        self.output = io.StringIO()
        profile = [BODY, 'linux/amd64']
        self.rec = dict(registry=REG, commit=SHA, tag=NEW, digests=dict.fromkeys(r.SERVICES, DIG),
                        profile=hashlib.sha256(json.dumps(profile).encode()).hexdigest())
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.addCleanup(os.umask, os.umask(0o077))
        for ctx in (patch.dict(os.environ, dict(ENV, HOME=self.folder.name), clear=True), patch.object(sys, 'stdout', self.output),
                    patch.object(sys, 'argv', ['release.py', 'deploy']),
                    patch.object(r, 'compose', return_value=BODY), patch.object(r, 'exact_main'), patch.object(r, 'run', side_effect=lambda args, cwd: '' if args[1] == 'status' else SHA),
                    patch.object(r, 'request', self.fake), patch.object(r.time, 'sleep')):
            ctx.start()
            self.addCleanup(ctx.stop)

        previous = r.receipt_path(OLD)
        previous.parent.mkdir(parents=True)
        previous.write_text(json.dumps(dict(self.rec, tag=OLD, commit='a' * 40,
                                            digests=dict.fromkeys(r.SERVICES, 'sha256:' + 'b' * 64))))

    def test_verify_catalog_even_when_api_and_logins_respond(self):
        self.assertTrue(r.public_checks(self.fake.env))
        self.fake.homepage = b'<p data-store-count="12">12 stores found</p>'
        self.assertTrue(r.public_checks(self.fake.env))
        self.fake.homepage = b'<p>Unable to load stores.</p>'
        self.assertFalse(r.public_checks(self.fake.env))

    def test_invalid_origin_and_wrong_previous_digest_stop_before_build(self):
        for value in (ENV['NEXT_PUBLIC_SUPABASE_URL'], ENV['VENDOR_URL'], ENV['NEXT_PUBLIC_API_URL'],
                      'https://Shop.example.test', 'https://shop.example.test:443'):
            with patch.dict(self.fake.env, STOREFRONT_URL=value), self.assertRaises(r.Stop):
                r.main()
        self.fake.env['API_DIGEST'] = DIG
        with patch.object(r, 'publish', side_effect=AssertionError), self.assertRaises(r.Stop):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_one_change_waits_for_status_and_checks_worker_redis_and_api(self):
        with patch.object(r, 'publish', return_value=self.rec):
            r.main()
        self.assertEqual(len(self.fake.puts), 1)
        payload = self.fake.puts[0]
        self.assertEqual(payload['StackFileContent'], BODY)
        self.assertFalse(payload['Prune'] or payload['RepullImageAndRedeploy'])
        self.assertEqual(self.fake.env, dict(SAVED, **r.release_vars(self.rec)))
        self.assertEqual(self.fake.health_requests, 1)
        self.assertNotIn('private-', self.output.getvalue())
        self.assertIn('Verified the application images', self.output.getvalue())

    def test_invalid_stack_stops_before_build(self):
        for alteration in [{'Id': 8}, {'Type': 1}, {'EndpointId': 7}, {'Name': 'prod'},
                           {'Status': 3}, {'GitConfig': {'URL': 'git'}}, {'WorkflowID': 1},
                           {'AutoUpdate': {'Interval': '5m'}}, {'AdditionalFiles': ['override.yml']}]:
            self.fake.extra = alteration
            with self.assertRaises(r.Stop), patch.object(r, 'publish', side_effect=AssertionError):
                r.main()
        self.assertFalse(self.fake.puts)

    def test_verification_mode(self):
        for mode in ('unsupported', 'hs256'):
            self.fake.env = {**SAVED, 'SUPABASE_JWT_MODE': mode}
            del self.fake.env['SUPABASE_JWT_SECRET']
            with self.assertRaises(r.Stop):
                r.main()
        self.assertFalse(self.fake.puts)
        self.fake.env['SUPABASE_JWT_MODE'] = 'jwks'
        with patch.object(r, 'publish', return_value=self.rec):
            r.main()
        self.assertEqual(len(self.fake.puts), 1)

    def test_test_mode_and_unmasked_env_required(self):
        for key, bad in [('REDIS_PASSWORD', '****'), ('STRIPE_SECRET_KEY', 'sk_live_fixture'),
                         ('REGISTRY', 'other.test'), ('CORS_ORIGIN', SAVED['CORS_ORIGIN'] + '/'),
                         ('CORS_ORIGIN', SAVED['CORS_ORIGIN'] + ',*'), ('API_DIGEST', 'latest'),
                         ('SUPABASE_URL', 'https://127.0.0.1'), ('SUPABASE_ANON_KEY', 'sb_secret_fixture'),
                         ('STRIPE_PUBLISHABLE_KEY', 'sk_test_fixture'), ('STRIPE_WEBHOOK_SECRET', 'obsolete'), ('STORAGE_ENDPOINT', 'http://bad.test')]:
            self.fake.env = {**SAVED, key: bad}
            with self.assertRaises(r.Stop):
                r.main()
        self.assertFalse(self.fake.puts)

    def test_publication_failure_or_concurrent_change_does_not_deploy(self):
        def changed(*args):
            self.fake.env['MANY_OTHER_SETTINGS'] = 'changed'
            return self.rec
        for fail in (r.Stop('failed second push'), changed):
            with patch.object(r, 'publish', side_effect=fail), self.assertRaises(r.Stop):
                r.main()
        self.assertFalse(self.fake.puts)

    def test_earlier_tag_print_is_not_publication(self):
        with patch.object(r, 'run', side_effect=['', b'', '', 'Image tag: ' + NEW]), patch.object(r.tarfile, 'open'):
            with self.assertRaisesRegex(r.Stop, 'publication record'):
                r.publish(SHA, REG, 'linux/amd64', 'test')

    def test_reject_failed_async_update(self):
        self.fake.status = [4]
        with self.assertRaises(r.Stop):
            r.Portainer().verify(self.rec, 20)
        self.assertEqual(self.fake.health_requests, 0)

    def test_no_success_for_mismatched_digest(self):
        self.fake.digest = 'sha256:' + 'e' * 64
        with patch.object(r, 'publish', return_value=self.rec), self.assertRaisesRegex(r.Stop, 'digest'):
            r.main()
        self.assertEqual(len(self.fake.puts), 1)
        self.assertNotIn('Verified', self.output.getvalue())

    def test_tunnel_template_and_health(self):
        body = r.with_tunnel(BODY, (r.REPO / r.TUNNEL).read_text())
        self.assertEqual(body.count('\nservices:\n'), 1)
        self.assertIn('  cloudflared:', body)
        self.assertNotIn('  cloudflared:', BODY)
        p = r.Portainer()
        self.assertIsNone(p.sample(self.rec, True))
        self.fake.tunnel = True
        self.fake.env.update(r.release_vars(self.rec))
        self.assertIsNotNone(p.sample(self.rec, True))
        for name in ('stripe', 'api', 'redis', 'cloudflared'):
            self.fake.unhealthy = {name}
            self.assertIsNone(p.sample(self.rec, True))

    def test_access_credentials_require_explicit_matching_origins(self):
        with patch.dict(os.environ, CF_ACCESS_CLIENT_ID='fixture', CF_ACCESS_CLIENT_SECRET='dummy'):
            self.assertTrue(r.public_checks(SAVED))
            self.assertFalse(r.public_checks(dict(SAVED, VENDOR_URL='https://other.example.test')))
            with self.assertRaises(r.Stop):
                self.real_request(r.https_origin(ENV['PORTAINER_URL']), '/', access=True)
            with patch.object(r.http.client, 'HTTPSConnection') as ctor:
                ctor.return_value.getresponse.return_value.status = 200
                self.real_request(r.https_origin(SAVED['STOREFRONT_URL']), '/', access=True, raw=True)
                sent = ctor.return_value.request.call_args.args[3]
                self.assertEqual(sent['CF-Access-Client-Secret'], 'dummy')
                self.assertNotIn('X-API-Key', sent)

    def test_publish_needs_only_builder_settings(self):
        with patch.dict(os.environ, {'REGISTRY': REG}, clear=True), patch.object(sys, 'argv', ['release.py','publish']), patch.object(r, 'publish') as publish:
            r.main()
            publish.assert_called_once()

    def test_missing_worker_logs(self):
        self.fake.env.update(r.release_vars(self.rec))
        self.fake.logs = b'Worker starting'
        with patch.object(r.time, 'monotonic', side_effect=[0, 1, 2, 11]), self.assertRaisesRegex(
                r.Stop, 'timed out'):
            r.Portainer().verify(self.rec, 10)

    def test_restore_previous_receipt_no_rebuild_or_duplicate_update(self):
        file = r.receipt_path(NEW)
        file.write_text(json.dumps(self.rec))
        with patch.object(sys, 'argv', ['release.py', 'rollback', NEW]), \
                patch.object(r, 'publish', side_effect=AssertionError):
            r.main()
            r.main()
            file.chmod(0o644)
            with self.assertRaises(r.Stop):
                r.main()
            file.chmod(0o600)
            file.write_text(json.dumps(dict(self.rec, registry='other.test')))
            with self.assertRaises(r.Stop):
                r.main()
        self.assertEqual(len(self.fake.puts), 1)
        self.assertEqual(self.fake.health_requests, 2)

    def test_partial_manual_rollback_repairs_digests_even_with_same_tag(self):
        self.fake.env.update(r.release_vars(self.rec))
        self.fake.env['API_DIGEST'] = SAVED['API_DIGEST']
        r.receipt_path(NEW).write_text(json.dumps(self.rec))
        with patch.object(sys, 'argv', ['release.py', 'rollback', NEW]):
            r.main()
            r.main()
        self.assertEqual(len(self.fake.puts), 1)
        self.assertEqual(self.fake.env['API_DIGEST'], DIG)

    def test_wrong_commit_failing_ci_and_branch_advance_block_rollout(self):
        for responses in (['0' * 40], [SHA, '{"workflow_runs":[]}']):
            with patch.object(r, 'run', side_effect=responses), self.assertRaises(r.Stop):
                self.check_main(SHA)
        with patch.object(r, 'exact_main', side_effect=[None, r.Stop('advanced')]), \
                patch.object(r, 'publish', return_value=self.rec), self.assertRaises(r.Stop):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_redirect_is_not_followed_or_logged(self):
        with patch.object(r.http.client, 'HTTPSConnection') as ctor, self.assertRaises(r.Stop):
            response = ctor.return_value.getresponse.return_value
            response.status = 302
            self.real_request(r.https_origin(ENV['PORTAINER_URL']), '/api/stacks/6', key='private-fixture')
        self.assertEqual(ctor.call_count, 1)
        response.read.assert_not_called()
        ctx = ctor.call_args.kwargs['context']
        self.assertTrue(ctx.check_hostname)
        self.assertEqual(ctx.verify_mode, r.ssl.CERT_REQUIRED)
        self.assertNotIn('private-fixture', self.output.getvalue())

    def test_reject_duplicate_variables_and_template_drift(self):
        self.fake.body = BODY + '# edited'
        with self.assertRaises(r.Stop):
            r.main()
        self.fake.body = BODY
        st = self.fake(r.https_origin(ENV['PORTAINER_URL']), '/api/stacks/6', key='private-fixture')
        st['Env'].append(st['Env'][0])
        with patch.object(r.Portainer, 'inspect', return_value=st), self.assertRaises(r.Stop):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_no_plaintext_or_embedded_credentials(self):
        for origin in ('http://example.test', 'https://user:pw@example.test', 'https://example.test/foo',
                       'https://example.test/', 'https://example.test:0', 'https://example.test?a=b'):
            with self.assertRaises(r.Stop):
                r.https_origin(origin)


if __name__ == '__main__':
    unittest.main()
