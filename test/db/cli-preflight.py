"""Exercise the pinned CLI upgrade against the disposable loopback fixture only."""
from contextlib import nullcontext
import os
from pathlib import Path
import re
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/ops'))
import apply_migrations
import migration_preflight as guard


def run(address, mode):
    if not re.fullmatch(r'127\.0\.0\.1:[0-9]+', address) or mode not in ('plaintext', 'tls'):
        raise ValueError('Expected the isolated Docker fixture.')
    folder = Path(os.environ['HOME'])
    url = f'postgresql://postgres@{address}/postgres?sslmode=verify-full'
    database = guard.Database(url, guard.database_password())
    files = sorted(guard.MIGRATIONS.glob('*.sql'))
    plan = guard.MigrationPlan(folder, database, files)

    # Reject both a server without TLS and an untrusted certificate.
    try:
        guard.run_cli(folder, ['migration', 'list'], database=database)
    except guard.Stop as failure:
        if 'timed out' in str(failure):
            raise
    else:
        raise AssertionError('Accepted an insecure database connection.')
    if mode == 'plaintext':
        return

    os.environ['SUPABASE_DB_CA_FILE'] = str(folder / 'server.crt')
    expected = [file.name[:14] for file in files if file.name >= '20261225000001']
    if plan.pending() != expected or len(expected) < 2:
        raise AssertionError('Unexpected upgrade plan.')

    # A stale preflight can disagree with the history the CLI sees at write time.
    # Simulate both directions without rewriting any rows. Run the real writer
    # and verify that neither an earlier file nor a later one was applied.
    previous = files[-len(expected) - 1].name[:14]
    for stale in (expected[1:], [previous, *expected]):
        with patch.object(guard, 'reviewed_plan', return_value=nullcontext(plan)), \
                patch.object(guard.MigrationPlan, 'pending', return_value=stale) as preflight:
            try:
                apply_migrations.main(['--approved', *stale])
            except guard.Stop as failure:
                if 'uncertain' not in str(failure):
                    raise
            else:
                raise AssertionError('An altered plan was accepted.')
            preflight.assert_called_once()
        if plan.pending() != expected:
            raise AssertionError('A stale approval changed database history.')

    # The real, unchanged plan must still complete both approved versions.
    with patch.object(guard, 'reviewed_plan', return_value=nullcontext(plan)):
        apply_migrations.main(['--approved', *expected])


if __name__ == '__main__':
    run(*sys.argv[1:])
