#!/usr/bin/env python3
"""Apply an explicitly approved upgrade to an existing project after backup and review."""
import re
import subprocess
import sys

import migration_preflight as guard


def main(args):
    approved = args[1:]
    guard.require(args[:1] == ['--approved'] and approved and sorted(set(approved)) == approved
                  and all(re.fullmatch('[0-9]{14}', version) for version in approved),
                  'Pass --approved followed by the reviewed pending versions in order.')
    with guard.reviewed_plan() as plan:
        guard.require(plan.pending() == approved, 'Plan changed. No migration was sent.')
        try:
            guard.run_cli(plan.folder, ['db', 'push', '--skip-vault', '--yes'], database=plan.database)
            guard.require(not plan.pending(), 'Pending versions remain.')
        except (guard.Stop, OSError, ValueError, subprocess.SubprocessError, KeyboardInterrupt):
            raise guard.Stop('Migration outcome uncertain. Inspect history before retrying.') from None
    print('Verified applied versions: ' + ', '.join(approved))


if __name__ == '__main__':
    guard.safe_main(lambda: main(sys.argv[1:]))
