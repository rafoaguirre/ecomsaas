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
ENV = dict(SUPABASE_URL='https://db.example.test', SUPABASE_SERVICE_ROLE_KEY='private-fixture',
           REGISTRY=REG, NEXT_PUBLIC_API_URL=API, PORTAINER_URL='https://portainer.example.test',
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
ACCESS = dict(CF_ACCESS_CLIENT_ID='fixture', CF_ACCESS_CLIENT_SECRET='operator-only')


class Simulator:
    def __init__(self):
        self.puts = []
        self.env = SAVED.copy()
        self.extra = {}
        self.body = BODY
        self.unhealthy = set()
        self.services = ['api', 'worker', 'redis', 'storefront', 'vendor', 'stripe', 'cloudflared']
        self.inspections = {
            service: dict(Id=str(i) * 64, RestartCount=0,
                          State=dict(Status='running', StartedAt='2026-01-01T00:00:00.123456789Z'),
                          Config={'Env': ['private-inspection-data']})
            for i, service in enumerate(self.services)
        }
        self.tunnel = False
        self.protected = set()
        self.probes = []
        self.homepage = b'<p data-store-count="0">No stores found</p>'
        self.status = [1]
        self.health_requests = 0
        self.digest = DIG
        self.logs = b'Worker ready\nJob processors registered\nIn-process cron scheduler started\n'

    def __call__(self, origin, path, key=None, payload=None, raw=False, access=False, challenge=False, denied=False):
        if origin.hostname == 'demo.example.test':
            assert not access and not challenge and key is None and payload is None
            self.probes.append((origin.hostname,path,access,challenge))
            if denied:
                return path in self.denied
            assert raw
            return self.demo if path == '/' else self.shops[path]
        if origin.hostname in ('shop.example.test', 'vendor.example.test'):
            self.probes.append((origin.hostname, path, access, challenge))
            protected = (origin.hostname, path) in self.protected
            if challenge:
                assert key is None and payload is None and not access
                return protected
            if protected and not access:
                raise r.Stop('Access challenge')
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
                    for i, s in enumerate(self.services) if s != 'cloudflared' or self.tunnel]
        if '/images/' in path:
            digest = self.digest if self.env[r.TAG] == NEW else SAVED['API_DIGEST']
            return dict(RepoDigests=[f'{REG}/ecomsaas/{s}@{digest}' for s in r.SERVICES])
        if '/logs?' in path:
            return self.logs
        if '/containers/' in path and path.endswith('/json'):
            cid = path.split('/')[-2]
            return self.inspections[self.services[int(cid[0])]]
        raise AssertionError(path)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.real_request = r.request
        self.check_main = r.exact_main
        self.fake = Simulator()
        connection = patch.object(r.http.client, 'HTTPSConnection')
        self.database = connection.start()
        self.addCleanup(connection.stop)
        self.response = self.database.return_value.getresponse.return_value
        self.response.status = 200
        self.response.read.return_value = b'true'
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

    def test_deploy_checks_current_schema_before_publishing_and_before_stack_write(self):
        for status, body in [(404, b'{}'), (302, b'true'), (200, b'false'), (200, b'"true"')]:
            self.response.status = status
            self.response.read.return_value = body
            with self.subTest(status=status, body=body), patch.object(r, 'publish') as publish, \
                    self.assertRaisesRegex(r.Stop, 'schema'):
                r.main()
            publish.assert_not_called()
        self.response.read.side_effect = [b'true', b'false']
        with patch.object(r, 'publish', return_value=self.rec) as publish, self.assertRaisesRegex(r.Stop, 'schema'):
            r.main()
        publish.assert_called_once()
        self.assertFalse(self.fake.puts)
        self.assertEqual(self.database.call_args.args[0], 'db.example.test')
        method, path, _, headers = self.database.return_value.request.call_args.args
        self.assertEqual((method, path), ('POST', '/rest/v1/rpc/backend_ready_20261229'))
        self.assertEqual(headers['apikey'], ENV['SUPABASE_SERVICE_ROLE_KEY'])
        self.assertEqual(headers['Authorization'], 'Bearer ' + headers['apikey'])
        self.assertNotIn('private-fixture', self.output.getvalue())

    def test_secret_key_probe_uses_only_the_apikey_header_for_authentication(self):
        with patch.dict(os.environ, SUPABASE_SERVICE_ROLE_KEY='sb_secret_fixture'):
            r.require_release_schema(dict(SAVED, SUPABASE_SERVICE_ROLE_KEY='sb_secret_fixture'))
        headers = self.database.return_value.request.call_args.args[3]
        self.assertEqual(headers['apikey'], 'sb_secret_fixture')
        self.assertNotIn('Authorization', headers)

    def test_deploy_never_uses_unapproved_supabase_settings(self):
        for name, wrong in [('SUPABASE_URL', 'https://other.example.test'), ('SUPABASE_SERVICE_ROLE_KEY', 'other')]:
            with patch.dict(os.environ, {name: wrong}), self.assertRaises(r.Stop):
                r.main()
        self.database.assert_not_called()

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

    def test_unhealthy_api_stops_publication_and_changes_during_build_stop_update(self):
        self.fake.unhealthy = {'api'}
        with patch.object(r, 'publish') as publish, self.assertRaisesRegex(r.Stop, 'unhealthy'):
            r.main()
        publish.assert_not_called()
        self.fake.unhealthy.clear()

        def unhealthy(*args):
            self.fake.unhealthy.add('api')
            return self.rec

        with patch.object(r, 'publish', side_effect=unhealthy), self.assertRaisesRegex(r.Stop, 'health changed'):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_identity_change_during_publication_stops_update(self):
        with patch.object(r.Portainer, 'sample', side_effect=[{'api':'first'}, {'api':'second'}]), \
                patch.object(r, 'publish', return_value=self.rec), self.assertRaisesRegex(r.Stop, 'identity'):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_worker_restart_during_publication_aborts_before_stack_write(self):
        def restart(*args):
            self.fake.inspections['worker']['RestartCount'] = 3
            return self.rec

        with patch.object(r, 'publish', side_effect=restart), self.assertRaisesRegex(r.Stop, 'changed'):
            r.main()
        self.assertFalse(self.fake.puts)
        self.assertNotIn('private-inspection-data', self.output.getvalue())

    def test_same_id_and_restart_count_but_new_start_time_stops_update(self):
        def restart(*args):
            # A manual restart can retain the counter. Preserve sub-microsecond precision.
            self.fake.inspections['redis']['State']['StartedAt'] = '2026-01-01T00:00:00.123456790Z'
            return self.rec

        with patch.object(r, 'publish', side_effect=restart), self.assertRaisesRegex(r.Stop, 'changed'):
            r.main()
        self.assertFalse(self.fake.puts)

    def test_each_expected_service_including_tunnel_contributes_to_stability(self):
        self.fake.tunnel = True
        self.fake.env.update(r.release_vars(self.rec))
        target = r.Portainer()
        baseline = target.sample(self.rec, True, startup=False)
        self.assertEqual(set(baseline), set(self.fake.services))
        self.assertNotIn('private-inspection-data', repr(baseline))
        for service, detail in self.fake.inspections.items():
            with self.subTest(service=service), patch.dict(detail, RestartCount=1):
                self.assertNotEqual(baseline, target.sample(self.rec, True, startup=False))

    def test_invalid_inspection_stops_before_publishing(self):
        for bad in (dict(RestartCount=None), dict(RestartCount=True), dict(RestartCount=-1),
                    dict(Id='f' * 64), dict(State={'Status': 'running'}),
                    dict(State={'Status': 'running', 'Health': None}),
                    dict(State={'Status': 'running', 'StartedAt': 'private-inspection-data'})):
            with self.subTest(detail=bad), patch.dict(self.fake.inspections['api'], bad), \
                    patch.object(r, 'publish') as publish, self.assertRaises(r.Stop) as error:
                r.main()
            publish.assert_not_called()
            self.assertNotIn('private-inspection-data', str(error.exception))
        self.assertFalse(self.fake.puts)

    def test_inspection_catches_change_after_healthy_container_list(self):
        state = self.fake.inspections['api']['State']
        for bad in (dict(Status='restarting'), dict(Health={'Status': 'unhealthy'})):
            with self.subTest(state=bad), patch.dict(state, bad), \
                    patch.object(r, 'publish') as publish, self.assertRaises(r.Stop):
                r.main()
            publish.assert_not_called()
        self.assertFalse(self.fake.puts)

    def test_stable_historical_restart_does_not_prevent_a_release(self):
        self.fake.inspections['storefront']['RestartCount'] = 2
        with patch.object(r, 'publish', return_value=self.rec):
            r.main()
        self.assertEqual(len(self.fake.puts), 1)

    def test_worker_restarts_still_fail_new_release_verification(self):
        self.fake.env.update(r.release_vars(self.rec))
        self.fake.inspections['worker']['RestartCount'] = 1
        with self.assertRaisesRegex(r.Stop, 'Worker has restarted'):
            r.Portainer().sample(self.rec)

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

    def test_old_template_stops_before_build_or_update_and_runtime_origins_survive_a_release(self):
        self.fake.body = ''.join(line for line in BODY.splitlines(True) if 'STOREFRONT_IMAGE_ORIGINS' not in line)
        with patch.object(r, 'publish', return_value=self.rec) as publish:
            with self.assertRaisesRegex(r.Stop, 'Installed Compose differs'):
                r.main()
            publish.assert_not_called()
            self.assertFalse(self.fake.puts)
            self.assertEqual(self.fake.env, SAVED)
            self.fake.body = BODY
            origins = 'https://images.example.test,https://cdn.example.test:8443'
            self.fake.env['STOREFRONT_IMAGE_ORIGINS'] = origins
            r.main()
        self.assertEqual(len(self.fake.puts), 1)
        self.assertEqual(self.fake.env, dict(SAVED, STOREFRONT_IMAGE_ORIGINS=origins, **r.release_vars(self.rec)))
        self.assertNotIn(origins, self.output.getvalue())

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

    def test_private_aliases_require_opt_in_distinct_origins_and_a_matching_template(self):
        alias = 'https://private.example.test:4101'
        env = self.fake.env
        target = r.Portainer()
        env.update(STOREFRONT_PRIVATE_ORIGIN=alias)
        with self.assertRaises(r.Stop):
            target.snapshot(BODY, REG)
        profile = self.fake.body = r.with_private_aliases(BODY)
        self.assertNotIn(alias, profile)
        self.assertEqual(profile.count('WEB_PRIVATE_ORIGIN:'), 2)
        self.assertEqual(target.snapshot(profile, REG)[1], env)
        for value in (alias, env['STOREFRONT_URL'], env['VENDOR_URL'], env['SUPABASE_URL'],
                      'https://*.example.test', 'http://private.example.test', alias + '/',
                      alias + '?url', 'https://private.example.test:04102', 'https://user@private.example.test'):
            with self.subTest(value=value), self.assertRaises(r.Stop):
                r.check_runtime(dict(env, VENDOR_PRIVATE_ORIGIN=value))
        env['VENDOR_PRIVATE_ORIGIN'] = 'https://private.example.test:4102'
        self.assertEqual(target.snapshot(profile, REG)[1], env)
        with self.assertRaises(r.Stop):
            r.check_runtime(dict(env, PUBLIC_STOREFRONT_ORIGIN='https://demo.example.test'))
        with patch.object(sys, 'argv', ['release.py', 'compose', '--private-aliases',
                                       '--public-storefront', '--tunnel']), self.assertRaises(r.Stop):
            r.main()
        with patch.object(sys, 'argv', ['release.py', 'compose', '--private-aliases']):
            r.main()
        self.assertEqual(self.output.getvalue(), profile)
        self.fake.env = SAVED.copy()
        with self.assertRaises(r.Stop):
            target.snapshot(profile, REG)
        self.assertFalse(self.fake.puts)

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

    def test_anonymous_probe_requires_host_bound_access_redirect_and_never_follows(self):
        origin = r.https_origin(ENV['VENDOR_URL'])
        login = 'https://team.cloudflareaccess.com/cdn-cgi/access/login/vendor.example.test?token=private-query'
        with patch.dict(os.environ, ACCESS), patch.object(r.http.client, 'HTTPSConnection') as ctor:
            response = ctor.return_value.getresponse.return_value
            for status, location, expected in [
                (302, login, True), (200, login, False), (403, '', False), (503, '', False),
                (302, '/login', False), (302, login.replace('vendor', 'shop'), False),
                (302, login.replace('.com/', '.com.invalid/'), False),
                (302, login.replace('https:', 'http:'), False),
            ]:
                ctor.reset_mock()
                response.status = status
                response.getheader.return_value = location
                self.assertIs(self.real_request(origin, '/', challenge=True), expected)
                ctor.return_value.request.assert_called_once_with(
                    'GET', '/', None, {'Cache-Control': 'no-cache', 'Accept': 'text/html'})
                response.read.assert_not_called()
            self.assertNotIn('private-query', self.output.getvalue())
            with self.assertRaises(r.Stop):
                self.real_request(origin, '/', challenge=True, access=True)

    def protect_tunnel(self):
        self.fake.tunnel = True
        self.fake.env['CLOUDFLARE_TUNNEL_TOKEN'] = 'connector'
        self.fake.protected = {
            (host + '.example.test', path) for host, last in [('shop', '/checkout'), ('vendor', '/dashboard')]
            for path in ('/', '/login', last)}

    def test_tunnel_requires_credentials_and_denial_on_every_private_route(self):
        self.protect_tunnel()
        self.assertFalse(r.public_checks(self.fake.env))
        self.assertFalse(self.fake.probes)
        with patch.dict(os.environ, ACCESS):
            for route in self.fake.protected.copy():
                self.fake.protected.remove(route)
                self.assertFalse(r.public_checks(self.fake.env))
                self.assertFalse(any(call[2] for call in self.fake.probes))
                self.fake.protected.add(route)
            self.assertTrue(r.public_checks(self.fake.env))
            self.fake.homepage = b'<p>Access denied</p>'
            self.assertFalse(r.public_checks(self.fake.env))

    def enable_demo(self):
        self.protect_tunnel()
        demo = 'https://demo.example.test'
        self.fake.env.update(PUBLIC_STOREFRONT_ORIGIN=demo, CF_ACCESS_TEAM_URL='https://fixture.cloudflareaccess.com',
                             STOREFRONT_ACCESS_AUD='c'*64, VENDOR_ACCESS_AUD='d'*64,
                             PORTFOLIO_INTERNAL_KEY='e'*64, TURNSTILE_SITE_KEY='0x'+'p'*22,
                             TURNSTILE_SECRET_KEY='0x'+'s'*32)
        self.fake.demo = b'<div data-portfolio="demo" data-store-count="3">'
        self.fake.shops = {}
        for shop, items in r.DEMO_PRODUCTS.items():
            path = '/stores/' + shop
            self.fake.demo += f'<a href="{path}"></a>'.encode()
            self.fake.shops[path] = b'<div data-portfolio="demo">' + b''.join(
                f'<a href="{path}/products/{item}"></a>'.encode() for item in items)
        self.fake.denied = {'/login','/register','/auth/callback','/orders','/api/v1/orders/fixture'}

    def test_public_check_requires_all_reviewed_links_on_the_correct_shop(self):
        self.enable_demo()
        self.assertTrue(r.verify_demo(self.fake.env))
        self.assertEqual(len(self.fake.shops), 3)
        for path, page in self.fake.shops.items():
            self.assertEqual(page.count(b'/products/'), 6)
            missing = page[:page.rfind(b'<a ')]
            first = page[page.index(b'<a '):page.index(b'</a>') + 4]
            cases = {
                'missing': missing,
                'duplicate': missing + first,
                'misplaced': page.replace(path.encode(), b'/stores/other', 1),
                'unexpected': page + b'<a href="/stores/other/products/extra"></a>',
                'missing banner': page.replace(b'data-portfolio="demo"', b''),
                'private setting': page + self.fake.env['VENDOR_URL'].encode(),
                'link in script only': missing + b'<script>' + page[len(missing):] + b'</script>',
            }
            for reason, broken in cases.items():
                with self.subTest(path=path, reason=reason), patch.dict(self.fake.shops, {path: broken}):
                    self.assertFalse(r.verify_demo(self.fake.env))
        for broken in (self.fake.demo.replace(b'atlantic-roasters', b'other'),
                       self.fake.demo.replace(b'data-store-count="3"', b'data-store-count="2"')):
            with patch.object(self.fake, 'demo', broken):
                self.assertFalse(r.verify_demo(self.fake.env))

    def test_incomplete_catalog_stops_public_upgrade_before_build_or_stack_write(self):
        self.enable_demo()
        tunnel = r.with_tunnel(BODY, (r.REPO / r.TUNNEL).read_text())
        self.fake.body = r.with_portfolio(tunnel)
        path = '/stores/atlantic-roasters'
        self.fake.shops[path] = self.fake.shops[path].rsplit(b'<a ', 1)[0]
        with patch.dict(os.environ, ACCESS, PUBLIC_STOREFRONT_ORIGIN=self.fake.env['PUBLIC_STOREFRONT_ORIGIN']), \
                patch.object(sys, 'argv', ['release.py', 'deploy', '--tunnel', '--public-storefront']), \
                patch.object(r, 'with_tunnel', return_value=tunnel), \
                patch.object(r, 'publish') as publish:
            with self.assertRaisesRegex(r.Stop, 'application routes'):
                r.main()
            publish.assert_not_called()
            self.assertFalse(self.fake.puts)

    def test_public_storefront_is_a_third_origin_with_no_credentials(self):
        self.enable_demo()
        demo = self.fake.env['PUBLIC_STOREFRONT_ORIGIN']
        with patch.dict(os.environ, ACCESS):
            self.assertFalse(r.public_checks(self.fake.env, public_storefront=True))
            os.environ['PUBLIC_STOREFRONT_ORIGIN'] = demo
            self.assertTrue(r.public_checks(self.fake.env, public_storefront=True))
            self.assertEqual(set(call[0] for call in self.fake.probes if call[2]),
                             {'shop.example.test','vendor.example.test'})
            for route in list(self.fake.denied):
                self.fake.denied.remove(route)
                self.assertFalse(r.public_checks(self.fake.env, True))
                self.fake.denied.add(route)
            for field in ('TURNSTILE_SECRET_KEY','PORTFOLIO_INTERNAL_KEY','SUPABASE_URL','VENDOR_URL',
                          'CF_ACCESS_TEAM_URL','STOREFRONT_ACCESS_AUD','VENDOR_ACCESS_AUD'):
                self.fake.demo += self.fake.env[field].encode()
                self.assertFalse(r.public_checks(self.fake.env, True))
                self.fake.demo = self.fake.demo[:-len(self.fake.env[field])]
            for route in list(self.fake.protected):
                self.fake.protected.remove(route)
                self.assertFalse(r.public_checks(self.fake.env, True))
                self.fake.protected.add(route)
            for field in ('STOREFRONT_URL','VENDOR_URL','SUPABASE_URL'):
                os.environ['PUBLIC_STOREFRONT_ORIGIN'] = self.fake.env[field]
                self.assertFalse(r.public_checks(dict(self.fake.env, PUBLIC_STOREFRONT_ORIGIN=self.fake.env[field]), True))
        for args in (['deploy'], ['publish'], ['compose']):
            with patch.object(sys, 'argv', ['release.py', *args, '--public-storefront']), self.assertRaises(r.Stop):
                r.main()

    def test_portfolio_template_reuses_services_and_scopes_secrets(self):
        tunnel = r.with_tunnel(BODY, (r.REPO / r.TUNNEL).read_text())
        profile = r.with_portfolio(tunnel)
        self.assertNotIn('PORTFOLIO', tunnel)
        self.assertEqual(tunnel.count('    image:'),profile.count('    image:'))
        self.assertEqual(profile.count('STOREFRONT_MODE: portfolio'),3)
        for service in ['api','storefront','vendor','stripe','redis','worker','cloudflared']:
            block = profile.split('\n  ' + service + ':\n')[1].split('\n\n')[0]
            self.assertEqual('PORTFOLIO_INTERNAL_KEY:' in block, service in ('api','storefront'))
            self.assertEqual('TURNSTILE_SECRET_KEY:' in block, service == 'storefront')
            self.assertEqual('WEB_ACCESS_AUD:' in block, service in ('storefront','vendor'))

    def test_tunnel_exposure_blocks_build_and_stack_write_even_if_policy_changes(self):
        self.protect_tunnel()
        self.fake.body = r.with_tunnel(BODY, (r.REPO / r.TUNNEL).read_text())
        with patch.object(sys, 'argv', ['release.py', 'deploy', '--tunnel']), \
                patch.object(r, 'with_tunnel', return_value=self.fake.body), \
                patch.object(r, 'read_receipt', return_value=json.loads(r.receipt_path(OLD).read_text())), \
                patch.object(r, 'publish') as publish:
            with self.assertRaisesRegex(r.Stop, 'CF_ACCESS_CLIENT_ID'):
                r.main()
            with patch.dict(os.environ, ACCESS):
                self.fake.protected.remove(('vendor.example.test', '/'))
                with self.assertRaisesRegex(r.Stop, 'challenge'):
                    r.main()
                publish.assert_not_called()
                self.protect_tunnel()
                with patch.object(self.fake, 'homepage', b'Access denied'), self.assertRaisesRegex(r.Stop, 'service token'):
                    r.main()
                publish.assert_not_called()
                publish.side_effect = lambda *args: self.fake.protected.clear() or self.rec
                with self.assertRaisesRegex(r.Stop, 'challenge'):
                    r.main()
                publish.assert_called_once()
        self.assertFalse(self.fake.puts)

    def test_tunnel_deploy_verifies_both_sides_of_update_without_copying_access_credentials(self):
        self.protect_tunnel()
        self.fake.body = r.with_tunnel(BODY, (r.REPO / r.TUNNEL).read_text())
        with patch.dict(os.environ, ACCESS), patch.object(sys, 'argv', ['release.py', 'deploy', '--tunnel']), \
                patch.object(r, 'with_tunnel', return_value=self.fake.body), \
                patch.object(r, 'read_receipt', return_value=json.loads(r.receipt_path(OLD).read_text())), \
                patch.object(r, 'publish', return_value=self.rec):
            r.main()
        self.assertEqual(len(self.fake.puts), 1)
        self.assertEqual(self.fake.health_requests, 2)
        self.assertNotIn('operator-only', json.dumps(self.fake.puts) + self.output.getvalue())

    def test_verification_cannot_downgrade_to_non_tunnel(self):
        self.fake.env.update(r.release_vars(self.rec))
        with self.assertRaisesRegex(r.Stop, 'Tunnel settings changed'):
            r.Portainer().verify(self.rec, 10, tunnel=True)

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
        self.database.assert_not_called()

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
