#!/usr/bin/env python3
"""Check an existing project's migration plan without applying changes or printing CLI output."""
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / 'tools/db/node_modules/.bin/supabase'
MIGRATIONS = ROOT / 'supabase/migrations'


class Stop(Exception):
    pass


def require(valid, reason):
    if not valid:
        raise Stop(reason)


@dataclass(frozen=True, repr=False)
class Database:
    url: str
    password: str


def database_password():
    password = os.environ.get('SUPABASE_DB_PASSWORD')
    filename = os.environ.get('SUPABASE_DB_PASSWORD_FILE')
    require((password is None) != (filename is None),
            'Supply exactly one of SUPABASE_DB_PASSWORD or SUPABASE_DB_PASSWORD_FILE.')
    if filename is not None:
        path = Path(filename)
        require(path.is_absolute() and not path.resolve().is_relative_to(ROOT.resolve()),
                'Use an absolute password file path outside the checkout.')
        # Validate the opened file, before reading it. Never follow the final symlink.
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                meta = os.fstat(fd)
                require(stat.S_ISREG(meta.st_mode) and meta.st_uid == os.getuid()
                        and stat.S_IMODE(meta.st_mode) in (0o400, 0o600) and meta.st_size <= 4096,
                        'Use an owner-only regular password file with mode 0400 or 0600.')
                password = os.read(fd, 4097).decode('utf-8').removesuffix('\n').removesuffix('\r')
            finally:
                os.close(fd)
        except (OSError, UnicodeError):
            raise Stop('Cannot read the private database password file.') from None
    require(password and password.strip() and len(password) <= 4096
            and not any(char in password for char in '\r\n\0'),
            'A single nonempty database password is required. No login was attempted.')
    return password


def database_for(ref):
    # Only accept the provider's password-free session pooler for this exact link.
    # Reconstruct the URI so no options, credentials or alternate hosts can be supplied.
    pooler = ROOT / 'supabase/.temp/pooler-url'
    require(not pooler.is_symlink(), 'Invalid pooler file.')
    if pooler.exists():
        require(pooler.is_file(), 'Invalid pooler file.')
        match = re.fullmatch(
            rf'postgresql://postgres\.{ref}@(aws-[0-9]+-[a-z0-9]+(?:-[a-z0-9]+)*'
            r'\.pooler\.supabase\.com):5432/postgres\n?', pooler.read_text())
        require(match, 'Verify the password-free session pooler and project link.')
        endpoint = f'postgres.{ref}@{match[1]}'
    else:
        endpoint = f'postgres@db.{ref}.supabase.co'
    return Database(f'postgresql://{endpoint}:5432/postgres?sslmode=verify-full', database_password())


def run_cli(folder, args, timeout=45, *, database=None):
    # An explicit database target avoids the CLI's linked-login and Keychain paths.
    env = dict(PATH=os.environ['PATH'], HOME=str(folder), DO_NOT_TRACK='1', NO_COLOR='1')
    if database is None:
        return _invoke(folder, args, timeout, env)
    if 'SUPABASE_DB_CA_FILE' in os.environ:
        ca = Path(os.environ['SUPABASE_DB_CA_FILE'])
        require(ca.is_absolute() and ca.is_file(), 'Use an absolute database CA file path.')
        env['PGSSLROOTCERT'] = str(ca)

    # A fresh 0600 file per command keeps the password out of child environments
    # and argv. Match just the selected endpoint, database and user, never wildcards.
    target = urlsplit(database.url)
    password = database.password.replace('\\', '\\\\').replace(':', '\\:')
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=folder) as credentials:
        credentials.write(f'{target.hostname}:{target.port}:postgres:{target.username}:{password}\n')
        credentials.flush()
        env['PGPASSFILE'] = credentials.name
        return _invoke(folder, [*args, '--db-url', database.url], timeout, env)


def _invoke(folder, args, timeout, env):
    with subprocess.Popen([CLI, *args], cwd=folder, env=env, start_new_session=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as child:
        try:
            output, _ = child.communicate(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as error:
            # The workspace executable starts a native child. Stop both.
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.communicate()
            if isinstance(error, KeyboardInterrupt):
                raise Stop('Pinned CLI interrupted. Verify history before retrying.') from None
            raise Stop('Pinned CLI timed out. Verify database access before retrying.') from None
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
    listed = [line.strip() for line in output.splitlines() if line.strip().startswith('•')]
    require('DRY RUN:' in output and listed == [f'• {name}' for name in pending] and
            ('Would push these migrations:' in output) == bool(pending) and
            ('Remote database is up to date.' in output) == (not pending),
            'Dry run disagrees with migration history. Inspect privately.')


def require_clean_inputs():
    check = subprocess.run(
        ['git', 'status', '--porcelain', '--untracked-files=all', '--ignored', '--',
         'supabase/config.toml', 'supabase/migrations', 'tools/db/package.json'],
        cwd=ROOT, env={'PATH': os.environ['PATH'], 'GIT_OPTIONAL_LOCKS': '0'},
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    require(check.returncode == 0 and not check.stdout,
            'Use a clean checkout of the reviewed migrations, config and CLI pin.')


@dataclass(frozen=True)
class MigrationPlan:
    folder: Path
    database: Database
    files: list[Path]
    excluded: int = 0

    def checked_bytes(self, source):
        copy = self.folder / source.relative_to(ROOT)
        require(not copy.is_symlink() and copy.is_file(), 'Invalid staged input.')
        content = copy.read_bytes()
        require(not source.is_symlink() and source.is_file() and content == source.read_bytes(),
                'Staged inputs changed. Review the plan again.')
        return content

    def pending(self):
        history = run_cli(self.folder, ['migration', 'list'], database=self.database)
        pending = check_history(history, [file.name[:14] for file in self.files])
        plan = run_cli(self.folder, ['db', 'push', '--dry-run', '--skip-vault'], database=self.database)
        check_plan(plan, [file.name for file in self.files if file.name[:14] in pending])
        require_clean_inputs()
        stage = self.folder / 'supabase'
        directory = stage / 'migrations'
        require(not directory.is_symlink() and sorted(p.name for p in directory.iterdir()) ==
                [file.name for file in self.files], 'Staged migration list changed.')
        for file in [ROOT / 'supabase/config.toml', *self.files]:
            self.checked_bytes(file)
        return pending


@contextmanager
def reviewed_plan():
    ref = os.environ.get('EXPECTED_SUPABASE_PROJECT_REF', '')
    link = ROOT / 'supabase/.temp/project-ref'
    require(re.fullmatch('[a-z0-9]{20}', ref) and not link.parent.is_symlink()
            and not link.is_symlink() and link.is_file() and link.read_text().strip() == ref,
            'Confirm EXPECTED_SUPABASE_PROJECT_REF and the local project link.')
    require_clean_inputs()
    config = ROOT / 'supabase/config.toml'
    require(config.is_file() and not config.is_symlink(), 'Invalid migration configuration.')
    files = sorted(MIGRATIONS.glob('*.sql'))
    versions = [file.name[:14] for file in files]
    require(files and not MIGRATIONS.is_symlink() and len(set(versions)) == len(files) and
            all(re.fullmatch(r'[0-9]{14}_[a-z0-9_]+\.sql', file.name) and file.is_file() and not file.is_symlink()
                for file in files), 'Invalid or duplicate migration names.')
    baseline = os.environ.get('REVIEWED_FIRST_MIGRATION', versions[0])
    require(baseline in versions, 'Unknown first migration.')
    start = versions.index(baseline)
    database = database_for(ref)
    # Stage only the reviewed suffix. No CLI login, linked metadata or password files.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / 'supabase'
        (root / 'migrations').mkdir(parents=True)
        (root / 'config.toml').write_bytes(config.read_bytes())
        for file in files[start:]:
            (root / 'migrations' / file.name).write_bytes(file.read_bytes())
        pin = json.loads((ROOT / 'tools/db/package.json').read_text())['devDependencies']['supabase']
        require(run_cli(tmp, ['--version']).splitlines()[0].strip() == pin,
                'CLI version differs from the workspace pin.')
        yield MigrationPlan(Path(tmp), database, files[start:], start)


def preflight():
    with reviewed_plan() as plan:
        pending = plan.pending()
        print(f'Validated {len(plan.files)-len(pending)} recorded versions. Excluded {plan.excluded} earlier files.')
        if pending:
            print('Pending versions: ' + ', '.join(pending))
        else:
            print('No pending migrations.')


def main():
    require(len(sys.argv) == 1, 'This check takes no arguments.')
    preflight()


def safe_main(action):
    try:
        action()
    except Stop as error:
        sys.exit(str(error))
    except (OSError, ValueError, KeyError, IndexError, RuntimeError, subprocess.SubprocessError):
        sys.exit('Cannot verify the linked project. Check the pin, link and workspace files.')


if __name__ == '__main__':
    safe_main(main)
