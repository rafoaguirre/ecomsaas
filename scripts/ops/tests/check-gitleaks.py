"""Verify the installed scanner and repository config using only standard input."""
from pathlib import Path
import string
import subprocess
import tomllib


ROOT = Path(__file__).resolve().parents[3]
CONFIG = ROOT / '.gitleaks.toml'
DETECTED = 42


def check(sample, expected):
    # A distinct finding code separates detections from a broken CLI or config.
    result = subprocess.run(
        ['gitleaks', 'stdin', '--config', str(CONFIG), '--redact', '--no-banner',
         '--exit-code', str(DETECTED)],
        cwd=ROOT, input=sample.encode('ascii'), timeout=30,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if result.returncode != expected:
        raise SystemExit('Gitleaks failed its synthetic detection check')


if __name__ == '__main__':
    if tomllib.loads(CONFIG.read_text()).get('extend', {}).get('useDefault') is not True:
        raise SystemExit('Gitleaks must load its default rules')
    check('ordinary text\n', 0)
    # Assemble a nonfunctional GitHub token shape without storing a token literal.
    check('ghp_' + string.digits + string.ascii_letters[::2] + '\n', DETECTED)
    print('Gitleaks accepted clean input and detected the synthetic credential')
