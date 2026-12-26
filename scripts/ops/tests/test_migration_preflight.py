"""Exercise the release guard without accessing any linked project."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import migration_preflight as guard
import apply_migrations

A, B, C = ('20260101000001', '20260101000002', '20260101000003')
REF = 'a' * 20
POOLER = f'postgresql://postgres.{REF}@aws-0-example-test-1.pooler.supabase.com:5432/postgres'
HEADER = ' Local | Remote | Time (UTC)\n ------|--------|-----------\n'
PENDING = f'DRY RUN: Would push these migrations:\n • {C}_test.sql'
CURRENT = 'DRY RUN: Remote database is up to date.'


def applied(version):
    return f'Applying migration {version}_test.sql...\nFinished supabase db push.'


def history(*rows):
    return HEADER + ''.join(f' {local} | {remote} | timestamp\n' for local, remote in rows)


class MigrationFilesTests(unittest.TestCase):
    def test_untracked_and_edited_files_stop_the_check(self):
        for status in (b'?? migration', b' M migration', b'!! ignored'):
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([],0,status)), self.assertRaises(guard.Stop):
                guard.require_clean_inputs()


class PreflightTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        sql = root / 'supabase/migrations'
        sql.mkdir(parents=True)
        for version in (A, B, C):
            (sql / f'{version}_test.sql').write_text('select 1;')
        (root / 'supabase/config.toml').write_text('project_id="test"')
        (root / 'supabase/.temp').mkdir()
        (root / 'supabase/.temp/project-ref').write_text(REF)
        (root / 'tools/db').mkdir(parents=True)
        (root / 'tools/db/package.json').write_text('{"devDependencies":{"supabase":"1.2.3"}}')
        for ctx in (patch.object(guard, 'ROOT', root), patch.object(guard, 'require_clean_inputs'), patch.object(guard, 'MIGRATIONS', sql),
                    patch.dict(os.environ, {'PATH': os.environ['PATH'], 'EXPECTED_SUPABASE_PROJECT_REF': REF,
                                            'SUPABASE_DB_PASSWORD': 'synthetic-only'}, clear=True)):
            ctx.start()
            self.addCleanup(ctx.stop)

    def test_only_explicit_reviewed_suffix_is_staged_and_output_is_redacted(self):
        os.environ['REVIEWED_FIRST_MIGRATION'] = B
        calls = []

        def run(folder, args, **kwargs):
            calls.append(args)
            clone = Path(folder) / 'supabase'
            self.assertFalse((clone / '.temp').exists())
            self.assertEqual(sorted(p.name[:14] for p in (clone / 'migrations').iterdir()), [B, C])
            return ['1.2.3', 'private detail\n' + history((B,B),(C,'')),
                    f'DRY RUN: private detail\nWould push these migrations:\n • {C}_test.sql'][len(calls)-1]

        output = io.StringIO()
        with patch.object(guard, 'run_cli', run), redirect_stdout(output):
            guard.preflight()
        self.assertIn(C, output.getvalue())
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn(REF, output.getvalue())
        self.assertEqual(calls, [['--version'], ['migration', 'list'],
                                 ['db', 'push', '--dry-run', '--skip-vault']])
        self.assertTrue((guard.MIGRATIONS / f'{A}_test.sql').exists())

    def test_missing_or_blank_password_stops_before_cli_even_with_login_token(self):
        os.environ['SUPABASE_ACCESS_TOKEN'] = 'unused'
        del os.environ['SUPABASE_DB_PASSWORD']
        with patch.object(guard, 'run_cli') as run, self.assertRaises(guard.Stop):
            guard.preflight()
        run.assert_not_called()
        for value in ('', ' ', '\n', 'one\ntwo'):
            with self.subTest(value=value), patch.dict(os.environ, SUPABASE_DB_PASSWORD=value), \
                    patch.object(guard, 'run_cli') as run, self.assertRaises(guard.Stop):
                guard.preflight()
            run.assert_not_called()

    def test_password_file_must_be_private_external_and_unambiguous(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'secret'
            path.write_bytes(b'synthetic @/?%:\r\n')
            path.chmod(0o400)
            os.environ['SUPABASE_DB_PASSWORD_FILE'] = str(path)
            with self.assertRaises(guard.Stop):
                guard.database_password()
            del os.environ['SUPABASE_DB_PASSWORD']
            self.assertEqual(guard.database_password(), 'synthetic @/?%:')
            link = path.with_name('link')
            link.symlink_to(path)
            inside = guard.ROOT / 'secret'
            inside.write_text('synthetic-only')
            inside.chmod(0o600)
            for bad in (inside, link, directory, 'relative', path.with_name('missing')):
                with self.subTest(path=bad), patch.dict(os.environ, SUPABASE_DB_PASSWORD_FILE=str(bad)), \
                        self.assertRaises(guard.Stop):
                    guard.database_password()
            path.chmod(0o644)
            with self.assertRaises(guard.Stop):
                guard.database_password()
            path.chmod(0o600)
            for bad in (b'', b'\xff', b'x' * 4097, b'one\ntwo', b'a\0b'):
                path.write_bytes(bad)
                with self.assertRaises(guard.Stop):
                    guard.database_password()

    def test_apply_requires_explicit_exact_ordered_versions_and_preflight_stays_read_only(self):
        for args in ([], [C], ['--approved'], ['--approved', 'all'],
                     ['--approved', C, C], ['--approved', C, B]):
            with patch.object(guard, 'run_cli') as cli, self.assertRaises(guard.Stop):
                apply_migrations.main(args)
            cli.assert_not_called()
        with patch.object(sys, 'argv', ['preflight', '--approved', C]), \
                patch.object(guard, 'run_cli') as cli, self.assertRaises(guard.Stop):
            guard.main()
        cli.assert_not_called()
        responses = ['1.2.3', history((A,A),(B,B),(C,'')), PENDING]
        with patch.object(guard, 'run_cli', side_effect=responses) as cli, self.assertRaises(guard.Stop):
            apply_migrations.main(['--approved', B, C])
        self.assertEqual(cli.call_count, 3)

    def test_apply_rechecks_history_and_never_retries_uncertain_writes(self):
        before = ['1.2.3', history((A,A),(B,B),(C,'')), PENDING]
        for after in ([guard.Stop('private failure')], [applied(C), *before[1:]],
                      ['Remote database is up to date.'], [applied(B)], [applied(B) + '\n' + applied(C)],
                      [applied(C), history((A,A),(B,B),(C,C)), CURRENT]):
            with patch.object(guard, 'run_cli', side_effect=before + after) as cli, \
                    redirect_stdout(io.StringIO()) as out:
                if after[-1] == CURRENT:
                    apply_migrations.main(['--approved', C])
                    self.assertIn(C, out.getvalue())
                else:
                    with self.assertRaisesRegex(guard.Stop, 'uncertain') as failure:
                        apply_migrations.main(['--approved', C])
                    self.assertNotIn('private', str(failure.exception))
                self.assertNotIn('private', out.getvalue())
                calls = cli.call_args_list
                self.assertEqual(calls[3].args[1], ['db', 'push', '--skip-vault', '--yes'])
                self.assertEqual(sum('--yes' in call.args[1] for call in calls), 1)
                for call in calls[1:]:
                    self.assertIs(call.kwargs['database'], calls[1].kwargs['database'])

    def test_write_stage_never_contains_past_or_future_sql(self):
        for version in (A, B, C):
            (guard.MIGRATIONS / f'{version}_test.sql').write_text(f'select {version};')
        first_plan = f'DRY RUN: Would push these migrations:\n • {B}_test.sql\n • {C}_test.sql'
        responses = iter(['1.2.3', history((A,A),(B,''),(C,'')), first_plan,
                          applied(B), history((A,A),(B,B),(C,'')), PENDING,
                          applied(C), history((A,A),(B,B),(C,C)), CURRENT])
        writes = []

        def run(folder, args, **kwargs):
            if '--yes' in args:
                writes.append(Path(folder))
                version = [B, C][len(writes) - 1]
                sql = Path(folder) / 'supabase/migrations'
                contents = {p.name[:14]: p.read_text() for p in sql.iterdir()}
                self.assertEqual(sorted(contents), [v for v in (A,B,C) if v <= version])
                self.assertEqual(contents.pop(version), f'select {version};')
                for statement in contents.values():
                    self.assertNotIn('select', statement)
                    self.assertIn('RAISE EXCEPTION', statement)
            return next(responses)

        with patch.object(guard, 'run_cli', run), redirect_stdout(io.StringIO()):
            apply_migrations.main(['--approved', B, C])
        self.assertEqual(len(writes), 2)
        self.assertFalse(any(folder.exists() for folder in writes))

    def test_partial_upgrade_stops_if_next_version_is_no_longer_pending(self):
        first_plan = f'DRY RUN: Would push these migrations:\n • {B}_test.sql\n • {C}_test.sql'
        responses = ['1.2.3', history((A,A),(B,''),(C,'')), first_plan, applied(B),
                     history((A,A),(B,B),(C,C)), CURRENT]
        with patch.object(guard, 'run_cli', side_effect=responses) as cli, self.assertRaises(guard.Stop):
            apply_migrations.main(['--approved', B, C])
        self.assertEqual(sum('--yes' in call.args[1] for call in cli.call_args_list), 1)

    def test_changed_staged_sql_stops_before_write(self):
        def tamper(folder, args, **kwargs):
            if args == ['--version']:
                return '1.2.3'
            if args[0] == 'migration':
                return history((A,A),(B,B),(C,''))
            self.assertIn('--dry-run', args)
            (Path(folder) / 'supabase/migrations' / f'{C}_test.sql').write_text('select 2;')
            return PENDING

        with patch.object(guard, 'run_cli', tamper), self.assertRaises(guard.Stop):
            apply_migrations.main(['--approved', C])

    def test_an_interrupted_upgrade_is_stopped_and_never_retried(self):
        with patch.object(subprocess, 'Popen') as launch, patch.object(os, 'killpg') as kill:
            child = launch.return_value.__enter__.return_value
            child.returncode = 0
            child.communicate.side_effect = [(b'1.2.3', None),
                (history((A,A),(B,B),(C,'')).encode(), None), (PENDING.encode(), None),
                KeyboardInterrupt(), (b'private', None)]
            with self.assertRaisesRegex(guard.Stop, 'uncertain'):
                apply_migrations.main(['--approved', C])
            self.assertEqual(launch.call_count, 4)
            kill.assert_called_once_with(child.pid, guard.signal.SIGKILL)

    def test_inputs_changed_after_preflight_never_reach_a_writer(self):
        for name in ('config.toml', f'migrations/{C}_test.sql'):
            with self.subTest(name=name), patch.object(guard, 'run_cli', return_value='1.2.3') as cli, \
                    guard.reviewed_plan() as plan:
                (plan.folder / 'supabase' / name).write_text('changed')
                with self.assertRaises(guard.Stop):
                    apply_migrations.apply_one(plan, 2)
                cli.assert_called_once_with(str(plan.folder), ['--version'])

    def test_pooler_must_be_a_password_free_session_route_for_this_project(self):
        route = guard.ROOT / 'supabase/.temp/pooler-url'
        for raw in ('', POOLER.replace(REF, 'b' * 20), POOLER.replace('5432', '6543'),
                    POOLER.replace('@', ':secret@'), POOLER.replace('@', '@elsewhere.test@'),
                    POOLER.replace('.com:', '.com.other.test:'), POOLER.replace('.com:', '.com%00:'),
                    POOLER.replace('postgresql', 'http'), POOLER.replace('/postgres.', '/admin.'),
                    POOLER + '?sslmode=disable', POOLER + '#fragment', POOLER + '\n' + POOLER):
            route.write_text(raw)
            with self.subTest(value=raw), patch.object(guard, 'run_cli') as run, \
                    self.assertRaises(guard.Stop) as failure:
                guard.preflight()
            run.assert_not_called()
            self.assertNotIn('secret', str(failure.exception))
            self.assertNotIn(REF, str(failure.exception))

    def test_only_database_commands_receive_a_scoped_passfile_and_no_login_profile(self):
        for pooled in (False, True):
            if pooled:
                (guard.ROOT / 'supabase/.temp/pooler-url').write_text(POOLER + '\n')
            expected = POOLER if pooled else f'postgresql://postgres@db.{REF}.supabase.co:5432/postgres'
            with self.subTest(pooled=pooled), patch.dict(os.environ, HOME='/operator',
                    SUPABASE_ACCESS_TOKEN='unused', SUPABASE_CLI_BINARY_OVERRIDE='unused',
                    PGPASSWORD='unused', PGPASSFILE='unused', PGHOST='unused', PGSSLMODE='disable', NODE_OPTIONS='unused'), \
                    patch.object(subprocess, 'Popen') as launch, redirect_stdout(io.StringIO()) as output:
                child = launch.return_value.__enter__.return_value
                child.communicate.side_effect = [(b'1.2.3', None),
                    (history((A,A),(B,B),(C,C)).encode(), None),
                    (b'DRY RUN: private detail\nRemote database is up to date.', None)]
                child.returncode = 0
                guard.preflight()
                self.assertEqual(launch.call_count, 3)
                for index, call in enumerate(launch.call_args_list):
                    argv, env = call.args[0], call.kwargs['env']
                    self.assertEqual(argv[0], guard.CLI)
                    self.assertEqual(env['HOME'], str(call.kwargs['cwd']))
                    self.assertNotEqual(env['HOME'], '/operator')
                    self.assertFalse(Path(env['HOME']).exists())
                    self.assertNotIn('--linked', argv)
                    self.assertNotIn('synthetic-only', str(argv))
                    self.assertNotIn('synthetic-only', str(env))
                    self.assertNotIn('PGPASSWORD', env)
                    self.assertNotIn('SUPABASE_DB_PASSWORD', env)
                    self.assertNotIn('unused', env.values())
                    self.assertIs(call.kwargs['stdin'], subprocess.DEVNULL)
                    if index:
                        self.assertEqual(argv[-2:], ['--db-url', expected + '?sslmode=verify-full'])
                        self.assertFalse(Path(env['PGPASSFILE']).exists())
                    else:
                        self.assertNotIn('PGPASSFILE', env)
                for value in ('private detail', 'synthetic-only', REF):
                    self.assertNotIn(value, output.getvalue())

    def test_private_exact_passfile_with_escaping_is_cleaned_up_on_every_exit(self):
        password = r'fake:colon\slash'
        database = guard.Database(POOLER + '?sslmode=verify-full', password)
        for outcome in ('success', 'failure', 'timeout', 'interrupt', 'start failure'):
            paths = []

            def observe(argv, *, env, **kwargs):
                self.assertNotIn(password, str(argv) + str(env))
                path = Path(env['PGPASSFILE'])
                paths.append(path)
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                self.assertEqual(path.read_text(),
                    f'aws-0-example-test-1.pooler.supabase.com:5432:postgres:postgres.{REF}:'
                    + r'fake\:colon\\slash' + '\n')
                if outcome == 'start failure':
                    raise OSError('private error')
                return child_context

            with self.subTest(outcome=outcome), patch.object(subprocess,'Popen') as launch, \
                    patch.object(os, 'killpg'):
                child_context = launch.return_value
                child = child_context.__enter__.return_value
                child.returncode = 1 if outcome == 'failure' else 0
                if outcome in ('timeout', 'interrupt'):
                    exc = KeyboardInterrupt() if outcome == 'interrupt' else subprocess.TimeoutExpired('cli', 1)
                    child.communicate.side_effect = [exc, (b'private error', None)]
                else:
                    child.communicate.return_value = (b'ok', None)
                launch.side_effect = observe
                if outcome == 'success':
                    guard.run_cli(guard.ROOT, ['migration', 'list'], database=database)
                else:
                    with self.assertRaises((guard.Stop, OSError)):
                        guard.run_cli(guard.ROOT, ['migration', 'list'], database=database)
                self.assertEqual(len(paths), 1)
                self.assertFalse(paths[0].exists())

    def test_target_and_pin_must_match_before_history_access(self):
        with patch.object(guard, 'run_cli', return_value='0.0.1') as cli:
            with patch.dict(os.environ, EXPECTED_SUPABASE_PROJECT_REF='b'*20), self.assertRaises(guard.Stop):
                guard.preflight()
            cli.assert_not_called()
            with self.assertRaisesRegex(guard.Stop, 'version'):
                guard.preflight()
            cli.assert_called_once()

    def test_unknown_missing_reordered_and_incomplete_histories_fail_closed(self):
        for table in ('', history((A,A),(B,''),(C,C)), history((A,A),(B,B),(C,A)),
                      history((A,''),(B,''),(C,'')), history((B,B),(C,C)),
                      history((A,A),(C,C),(B,B)),history((A,A),(B,B),(C,C),('', 'unknown'))):
            with self.subTest(table=table), self.assertRaises(guard.Stop):
                guard.check_history(table,[A,B,C])
        for plan in ('', 'DRY RUN: Remote database is up to date.',
                     PENDING + '\n • unexpected file.sql',
                     f'DRY RUN: Would push these migrations:\n • {A}_test.sql'):
            with self.assertRaises(guard.Stop):
                guard.check_plan(plan,[f'{C}_test.sql'])

    def test_deadline_stops_cli_process_group_without_output_or_ambient_overrides(self):
        with patch.dict(os.environ, SUPABASE_CLI_BINARY_OVERRIDE='never', PGHOST='never'), \
                patch.object(subprocess,'Popen') as launch, patch.object(os,'killpg') as kill:
            child = launch.return_value.__enter__.return_value
            child.communicate.side_effect = [subprocess.TimeoutExpired('private',1), (b'private',None)]
            with self.assertRaisesRegex(guard.Stop,'timed out') as failure:
                guard.run_cli(guard.ROOT, ['--version'], timeout=1)
            self.assertNotIn('private',str(failure.exception))
            self.assertNotIn('never', launch.call_args.kwargs['env'].values())
            kill.assert_called_once_with(child.pid, guard.signal.SIGKILL)
