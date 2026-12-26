#!/usr/bin/env python3
"""Check a linked Supabase migration plan without applying changes or printing CLI output."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / 'tools/db/node_modules/.bin/supabase'
MIGRATIONS = ROOT / 'supabase/migrations'


class Stop(Exception):
    pass


def require(valid, reason):
    if not valid:
        raise Stop(reason)


def run_cli(folder, args, timeout=45):
    # No ambient database URL, binary override, debug flags, proxy or stack credentials.
    allowed = ('PATH', 'HOME', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD')
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(DO_NOT_TRACK='1', NO_COLOR='1')
    with subprocess.Popen([CLI, *args], cwd=folder, env=env, start_new_session=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as child:
        try:
            output, _ = child.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            # The workspace executable starts a native child. Stop both.
            os.killpg(child.pid, signal.SIGKILL)
            child.communicate()
            raise Stop('Pinned CLI timed out. Verify linked access before retrying.') from None
        require(child.returncode == 0, 'Pinned CLI failed. Check installation, access and history.')
        return output.decode('utf-8')


def check_history(output, versions):
    # Pinned CLI renders values in backticks. Reject unfamiliar or incomplete tables.
    rows = [line.split('|') for line in output.splitlines() if '|' in line]
    require(len(rows) == len(versions) + 2 and
            [cell.strip() for cell in rows[0]] == ['Local', 'Remote', 'Time (UTC)'] and
            re.fullmatch(r'[\s|-]+', '|'.join(rows[1])),
            'Unexpected migration list. Inspect private history before proceeding.')
    pending = []
    for version, row in zip(versions, rows[2:]):
        require(len(row) == 3, 'Unexpected migration row.')
        local, remote = (cell.strip().strip('`').strip() for cell in row[:2])
        require(local == version and remote in ('', version) and not (remote and pending),
                'History gap or unknown version. Stop and verify the baseline.')
        if not remote:
            pending.append(version)
    require(len(pending) < len(versions), 'No recorded baseline. Use the clean installation procedure.')
    return pending


def check_plan(output, pending):
    listed = re.findall(r'^\s*•\s+(\S+)\s*$', output, re.MULTILINE)
    require('DRY RUN:' in output and listed == pending and
            ('Would push these migrations:' if pending else 'Remote database is up to date.') in output,
            'Dry run disagrees with migration history. Inspect privately.')


def require_clean_inputs():
    check = subprocess.run(
        ['git', 'status', '--porcelain', '--untracked-files=all', '--ignored', '--',
         'supabase/config.toml', 'supabase/migrations', 'tools/db/package.json'],
        cwd=ROOT, env={'PATH': os.environ['PATH'], 'GIT_OPTIONAL_LOCKS': '0'},
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    require(check.returncode == 0 and not check.stdout,
            'Use a clean checkout of the reviewed migrations, config and CLI pin.')


def preflight():
    ref = os.environ.get('EXPECTED_SUPABASE_PROJECT_REF', '')
    require(re.fullmatch('[a-z0-9]{20}', ref) and
            (ROOT / 'supabase/.temp/project-ref').read_text().strip() == ref,
            'Confirm EXPECTED_SUPABASE_PROJECT_REF and the local project link.')
    require_clean_inputs()
    files = sorted(MIGRATIONS.glob('*.sql'))
    versions = [file.name[:14] for file in files]
    require(files and not MIGRATIONS.is_symlink() and len(set(versions)) == len(files) and
            all(re.fullmatch(r'[0-9]{14}_[a-z0-9_]+\.sql', file.name) and not file.is_symlink()
                for file in files), 'Invalid or duplicate migration names.')
    baseline = os.environ.get('REVIEWED_FIRST_MIGRATION', versions[0])
    require(baseline in versions, 'Unknown first migration.')
    start = versions.index(baseline)
    # Use an isolated link and only the reviewed suffix. Never modify the operator checkout.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / 'supabase'
        (root / '.temp').mkdir(parents=True)
        (root / '.temp/project-ref').write_text(ref)
        (root / 'migrations').mkdir()
        (root / 'config.toml').write_bytes((ROOT / 'supabase/config.toml').read_bytes())
        for file in files[start:]:
            (root / 'migrations' / file.name).write_bytes(file.read_bytes())
        pin = json.loads((ROOT / 'tools/db/package.json').read_text())['devDependencies']['supabase']
        require(run_cli(tmp, ['--version']).splitlines()[0].strip() == pin,
                'CLI version differs from the workspace pin.')
        history = run_cli(tmp, ['migration', 'list', '--linked'])
        pending = check_history(history, versions[start:])
        plan = run_cli(tmp, ['db', 'push', '--linked', '--dry-run', '--skip-vault'])
        check_plan(plan, [file.name for file in files if file.name[:14] in pending])
        require_clean_inputs()
        print(f'Validated {len(files)-start-len(pending)} recorded versions. Excluded {start} earlier files.')
        if pending:
            print('Pending versions: ' + ', '.join(pending))
        else:
            print('No pending migrations.')


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 1, 'This check takes no arguments.')
        preflight()
    except Stop as error:
        sys.exit(str(error))
    except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
        sys.exit('Cannot verify the linked project. Check the pin, link and workspace files.')
