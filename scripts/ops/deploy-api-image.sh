#!/usr/bin/env bash
set -euo pipefail

project="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID}"
region="${GCP_REGION:?Set GCP_REGION}"
service="${CLOUD_RUN_API_SERVICE:?Set CLOUD_RUN_API_SERVICE}"
image="${IMAGE:?Set IMAGE to the immutable release tag}"
environment="${DEPLOYMENT_ENV:-demo}"
if [[ "$image" == *@sha256:* ]]; then
  image_base="${image%@*}"
else
  image_base="${image%:*}"
fi

serving_revision() {
  gcloud run services describe "$service" --project "$project" --region "$region" \
    --format=json | python3 -c '
import json, sys
traffic = [target for target in json.load(sys.stdin)["status"]["traffic"] if target.get("percent", 0) > 0]
if len(traffic) != 1 or traffic[0]["percent"] != 100:
    sys.exit("Expected one serving revision at 100 percent before automated rollout")
if sys.argv[1] == "latest" and not traffic[0].get("latestRevision"):
    sys.exit("Expected traffic to follow the latest ready revision")
print(traffic[0]["revisionName"])
' "${1:-any}"
}

revision_digest() {
  gcloud run revisions describe "$1" --project "$project" --region "$region" \
    --format='value(status.imageDigest)'
}

# Resolve the release once, then deploy and pin that immutable digest. A tag
# moving during rollout must not change which image is verified or protected.
resolved_image="$(gcloud artifacts docker images describe "$image" \
  --format='value(image_summary.fully_qualified_digest)')"
digest="${resolved_image##*@}"
if [[ "$resolved_image" != "$image_base@$digest" || ! "$digest" =~ ^sha256:[[:xdigit:]]{64}$ ]]; then
  echo "Unable to resolve the release to a digest in $image_base" >&2
  exit 1
fi

# Pin the actual serving digest before changing the service. Mutable bootstrap
# tags can point elsewhere by the time the next rollout starts.
revision="$(serving_revision)"
previous="$(revision_digest "$revision")"
test -n "$previous"
if [[ "$previous" != "$resolved_image" ]]; then
  gcloud artifacts docker tags add "$previous" "${image_base}:deployed-${environment}-outgoing" --quiet
fi

restore_previous_traffic() {
  echo "Restoring traffic to $revision after a failed rollout" >&2
  if ! gcloud run services update-traffic "$service" --project "$project" --region "$region" \
    --to-revisions "${revision}=100" --quiet; then
    echo "Automatic traffic restoration failed; inspect the serving revision before retrying" >&2
    return 1
  fi
  local restored_revision restored_digest
  restored_revision="$(serving_revision)" || return 1
  restored_digest="$(revision_digest "$restored_revision")" || return 1
  if [[ "$restored_revision" != "$revision" || "$restored_digest" != "$previous" ]]; then
    echo "Unable to verify the restored serving image; inspect Cloud Run traffic" >&2
    return 1
  fi
  # A tag request can be applied even when its response is lost. Restore the
  # deployed pin after confirming that the old image is serving again.
  gcloud artifacts docker tags add "$previous" "${image_base}:deployed-${environment}" --quiet
}

fail_rollout() {
  echo "$1" >&2
  restore_previous_traffic || echo "Rollout recovery incomplete; the previous digest remains protected by the outgoing pin" >&2
  exit 1
}

new_revision="$(gcloud run deploy "$service" --project "$project" --region "$region" \
  --image "$resolved_image" --no-traffic --format='value(status.latestReadyRevisionName)' --quiet)"
test -n "$new_revision"
new_digest="$(revision_digest "$new_revision")"
if [[ "$new_digest" != "$resolved_image" ]]; then
  echo "Deployed revision does not match the requested release digest" >&2
  exit 1
fi

# Follow latest again so a subsequent configuration-only revision can serve.
# Check both the routing policy and the identity of the revision receiving traffic.
if ! gcloud run services update-traffic "$service" --project "$project" --region "$region" \
  --to-latest --quiet; then
  fail_rollout "Unable to route traffic to the new revision"
fi
if ! actual_revision="$(serving_revision latest)" || ! actual_digest="$(revision_digest "$actual_revision")"; then
  fail_rollout "Unable to inspect the serving image after rollout"
fi
if [[ "$actual_revision" != "$new_revision" || "$actual_digest" != "$resolved_image" ]]; then
  fail_rollout "Serving revision does not match the verified release digest"
fi
if ! gcloud artifacts docker tags add "$resolved_image" "${image_base}:deployed-${environment}" --quiet; then
  fail_rollout "Unable to protect the new serving image with its deployment pin"
fi
# Rotate the rollback tag only after the deployment pin is committed.
if [[ "$previous" != "$resolved_image" ]]; then
  if ! gcloud artifacts docker tags add "$previous" "${image_base}:rollback-${environment}" --quiet; then
    # A lost response can follow a committed tag mutation.
    rollback="$(gcloud artifacts docker images describe "${image_base}:rollback-${environment}" --format='value(image_summary.fully_qualified_digest)')" || {
      echo "Rollback tag status unknown; inspect traffic and protected pins before retrying" >&2
      exit 1
    }
    [[ "$rollback" == "$previous" ]] || fail_rollout "Unable to rotate the rollback pin"
  fi
fi
