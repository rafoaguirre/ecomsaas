#!/usr/bin/env python3
"""Apply an explicitly approved upgrade to an existing project after backup and review."""
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import migration_preflight as guard


# The CLI resolves pending versions again when it writes. It needs older filenames
# to match history, but it must never receive the SQL for those migrations.
STOP_REPLAY = "DO $$ BEGIN RAISE EXCEPTION 'Migration history changed'; END $$;\n"


def apply_one(plan, index):
    current = plan.files[index]
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        sql = stage / 'supabase/migrations'
        sql.mkdir(parents=True)
        (stage / 'supabase/config.toml').write_bytes(plan.checked_bytes(guard.ROOT / 'supabase/config.toml'))
        for previous in plan.files[:index]:
            (sql / previous.name).write_text(STOP_REPLAY)
        # Only the next approved file is executable. Future files are absent.
        (sql / current.name).write_bytes(plan.checked_bytes(current))
        result = guard.run_cli(stage, ['db', 'push', '--skip-vault', '--yes'], database=plan.database)
        applied = re.findall(r'^Applying migration (.+)\.\.\.$', result, re.MULTILINE)
        guard.require(applied == [current.name], 'Unexpected migration result.')


def main(args):
    approved = args[1:]
    guard.require(args[:1] == ['--approved'] and approved and sorted(set(approved)) == approved
                  and all(re.fullmatch('[0-9]{14}', version) for version in approved),
                  'Pass --approved followed by the reviewed pending versions in order.')
    with guard.reviewed_plan() as plan:
        guard.require(plan.pending() == approved, 'Plan changed. No migration was sent.')
        try:
            first = len(plan.files) - len(approved)
            for offset, version in enumerate(approved):
                index = first + offset
                guard.require(plan.files[index].name[:14] == version, 'Unexpected migration order.')
                apply_one(plan, index)
                guard.require(plan.pending() == approved[offset + 1:], 'Plan changed after write.')
        except (guard.Stop, OSError, ValueError, subprocess.SubprocessError, KeyboardInterrupt):
            raise guard.Stop('Migration outcome uncertain. Inspect history before retrying.') from None
    print('Verified applied versions: ' + ', '.join(approved))


if __name__ == '__main__':
    guard.safe_main(lambda: main(sys.argv[1:]))
