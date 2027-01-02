# Deployment and monitoring

- GCP demo runs jobs in the API. CI updates images. Terraform deploys Scale with Redis and a worker.
- Portainer releases are operator-only. Verify image digests and serving traffic. Bind ports to loopback. Isolate Redis. Protect private hosts with Access. Guest publication requires approval. Apply migrations before backends, then clients. Check [queue rollback](../docs/PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback).
- Monitor privately. Distinguish missing metrics from zero.

Mirror [CI](../.github/workflows/ci.yml) for image startup, operations and recovery. Run [Terraform lint](../.github/workflows/infra-lint.yml) per layer.
