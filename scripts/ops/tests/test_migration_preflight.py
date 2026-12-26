"""Exercise the release guard without accessing any linked project."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import migration_preflight as guard

A, B, C = ('20260101000001', '20260101000002', '20260101000003')
REF = 'a' * 20
HEADER = ' Local | Remote | Time (UTC)\n ------|--------|-----------\n'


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
                    patch.dict(os.environ, {'EXPECTED_SUPABASE_PROJECT_REF':REF}, clear=True)):
            ctx.start()
            self.addCleanup(ctx.stop)

    def test_only_explicit_reviewed_suffix_is_staged_and_output_is_redacted(self):
        os.environ['REVIEWED_FIRST_MIGRATION'] = B
        calls = []

        def run(folder, args):
            calls.append(args)
            clone = Path(folder) / 'supabase'
            self.assertEqual((clone / '.temp/project-ref').read_text(), REF)
            self.assertEqual(sorted(p.name[:14] for p in (clone / 'migrations').iterdir()), [B, C])
            return ['1.2.3', 'private detail\n' + history((B,B),(C,'')),
                    f'DRY RUN: private detail\nWould push these migrations:\n • {C}_test.sql'][len(calls)-1]

        output = io.StringIO()
        with patch.object(guard, 'run_cli', run), redirect_stdout(output):
            guard.preflight()
        self.assertIn(C, output.getvalue())
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn(REF, output.getvalue())
        self.assertEqual(calls, [['--version'], ['migration','list','--linked'],
                                ['db','push','--linked','--dry-run','--skip-vault']])
        self.assertTrue((guard.MIGRATIONS / f'{A}_test.sql').exists())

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
