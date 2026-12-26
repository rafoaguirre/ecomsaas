# M1 release and recovery record

**M1 passed for the test release.** Pull request and merge CI passed. The deployed checkout and the isolated recovery exercise are documented separately below. Keep the mapping between the release, image digests and runtime settings in the private release record.

## What passed

| Check                | Evidence                                                                                                                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployed journey     | A test buyer paid for one item with Stripe in a browser. The storefront verified payment and cleared the cart. The seller fulfilled the order. After refresh the buyer saw the carrier, tracking number and completed status.                                                           |
| Payment handling     | Successful and failed sandbox events were acknowledged. Replaying the paid order's signed event preserved a single paid receipt and one inventory deduction. The failed event was a separate fixture.                                                                                   |
| Scheduling           | Each sampled reconciliation job matched its completion record by job ID.                                                                                                                                                                                                                |
| Database recovery    | A PostgreSQL 17 custom archive restored to a fresh cluster after removal of the synthetic source. The schema, sequence values, all 16 tables and the 34-entry migration ledger through `20261213000001` matched. Both notification RPC versions and the next order number were checked. |
| Application rollback | On the restored database, the alternate clients returned HTTP 200 but omitted the catalog. Reapplying the known-good image set restored the store and product. Both sets used identical API and worker images.                                                                          |
| Access and queues    | The buyer and seller read the restored paid order. Another buyer received HTTP 403. Signed replay was skipped, Redis retained its marker across container replacement and a reconciliation job completed after rollback.                                                                |

The exercise required no new hosted services. Cost estimates for another environment should include compute, storage, connectivity and external providers.

## Repeat the commerce demo

1. Use the test environment, isolated buyer and vendor accounts, a temporary store and one tracked product. Record starting stock. Check both HTTPS clients and the database and Redis fields of the API health response.
2. Check that the client, API and listener use the same Stripe sandbox. Verify the signing configuration privately. Forward both payment success and failure events to the test endpoint. Keep the listener running during checkout. See [Stripe setup](STRIPE_SETUP.md).
3. Buy one unit using Stripe test mode. Confirm the signed webhook, verified buyer receipt, empty cart, one paid ledger entry and exactly one stock deduction. Replay that event and compare the same records.
4. Process, pack, ship with synthetic tracking, mark delivered and complete the order as the vendor. Refresh the buyer view to confirm payment, tracking and completion.
5. Match an enqueued reconciliation job with its completion. Retire the test credentials and deactivate the shop. After catalog revalidation, check that it is absent from search.

## Repeat the recovery check

Use isolated containers with no published ports, no default network route, no shared volumes, no live credentials and no external scheduler. Keep a separate copy of each pinned image set. Use only synthetic data. Leave the running deployment and its database untouched.

1. Apply the release migrations to fresh PostgreSQL with synthetic auth roles and users. Seed a seller, buyer, unrelated buyer, active store, tracked product, reservation, paid order, provider receipt and pending notifications. Capture ordered table contents, schema, privileges, sequence state and migration versions.
2. Create a custom-format archive with `pg_dump -Fc`. Record its SHA-256 checksum, check the archive listing and verify the checksum before restoring. Provision the required roles on a second empty cluster. Restore with `pg_restore --single-transaction --exit-on-error`. Reject any mismatch with the source evidence.
3. As the service role, require the readiness check for the image set to return true. The original rehearsal used `public.backend_ready_20261213()`. For current images, use the [upgrade checklist](../infra/terraform/README.md#backend-upgrade-and-rollback). Verify the order totals, reservation evidence, inventory and both notification contracts. Retain the additive schema across application rollback. See [compatibility requirements](../infra/terraform/README.md#supported-rollback-targets).
4. Start the four known-good images against the restored services. Check the rendered storefront for the seeded store **and** product. Check that the buyer and seller can read the order and that an unrelated buyer cannot. Check a signed duplicate and a queue round trip. Confirm Redis can reopen its isolated append-only volume.
5. Drain producers and consumers. Exercise the alternative image set on the same disposable services. Reject the release if the catalog disappears, even with HTTP 200. Restore all four known-good image references and matching runtime settings. Repeat step 4 and compare the order, stock and queue evidence.
6. Clean up only resources labeled for that run. Keep the archive and release receipts private. Compare the original deployment's container identities and start times before and after the exercise.

The recovery test used Docker Compose, local PostgREST and synthetic authentication. It covered image rollback while retaining the restored schema. Hosted database recovery and managed control-plane rollback remain untested. Transactional email delivery, retries and deduplication are deferred. Review queued test notifications before enabling a sender.

See the [active milestones](IMPLEMENTATION_PLAN.md#active-delivery-milestones) for subsequent checkout and operations work.
