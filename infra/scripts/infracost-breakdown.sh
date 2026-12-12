#!/usr/bin/env bash
set -euo pipefail

root="${1:?Usage: infracost-breakdown.sh <terraform-root> <output-json>}"
output="${2:?Usage: infracost-breakdown.sh <terraform-root> <output-json>}"

if [[ -d "$root" ]]; then
  exec infracost breakdown --path="$root" --format=json --out-file="$output"
fi

# An initial infrastructure PR has no resources on its base revision.
cat > "$output" <<'JSON'
{
  "version": "0.2",
  "metadata": {
    "infracostCommand": "",
    "vcsBranch": "",
    "vcsCommitSha": "",
    "vcsCommitAuthorName": "",
    "vcsCommitAuthorEmail": "",
    "vcsCommitTimestamp": "0001-01-01T00:00:00Z",
    "vcsCommitMessage": ""
  },
  "currency": "USD",
  "projects": [],
  "totalHourlyCost": null,
  "totalMonthlyCost": null,
  "pastTotalHourlyCost": null,
  "pastTotalMonthlyCost": null,
  "diffTotalHourlyCost": null,
  "diffTotalMonthlyCost": null,
  "timeGenerated": "0001-01-01T00:00:00Z",
  "summary": {}
}
JSON
