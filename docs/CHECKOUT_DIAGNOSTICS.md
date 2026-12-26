# Following a private checkout

Use this guide to locate an interrupted purchase or a failed notification. The API and worker emit one JSON object per decision with `type` set to `commerce.v1`. This requires no monitoring account, new container or deployment setting. Treat the logs as restricted operational data. The short identifiers are pseudonyms and may be guessable for sequential IDs.

## Reproduce a trace locally

From an installed checkout, run the following commands.

```sh
pnpm exec turbo build --filter=@ecomsaas/api...
pnpm --filter @ecomsaas/api exec vitest run --config vitest.config.e2e.mjs test/e2e/commerce-trace.e2e.spec.ts
```

The [fixture](../backends/api/test/e2e/commerce-trace.e2e.spec.ts) exercises the HTTP API, payment adapter, signed webhook verification, email relay and shared delivery handlers. It uses synthetic buyers, simulated provider and persistence responses, and an in-memory queue. It sends no payment or email. It asserts that two stores can reuse a display reference without mixing notifications. It also checks signature rejection, duplicate processing and the absence of sensitive inputs in the captured records.

## Diagnose one purchase

1. In the private browser's Network panel, select the relevant checkout request. Copy only the `X-Request-Id` response header and note the time. The API issues a new ID per request. The storefront forwards only a well-formed API ID. A request stopped before reaching the API may have no ID. Never request a browser network export, cookie, access token, payment secret or full URL from a buyer.
2. In the restricted API logs for the same deployment and time window, find the matching `requestId`. Inspect `http` for status and duration. Follow `checkout.create` or `checkout.resume` to the scoped `attempt` and `order`. These are derived from the buyer, store and attempt. An early attempt can have a proposed order ID before any reservation exists. Only a verified result establishes ownership or payment state.
3. Follow `order` and `intent` through `payment.create` or `payment.read` and a separately received `payment.webhook`. A webhook has its own request ID. The `webhook` value groups replays of a verified event. Invalid signatures cannot supply links. Compare the payment ledger and the provider record before acting on a conflict.
4. Search the API and worker records for that same `order` in `reconciliation.order`. Use `reconciliationJob` to inspect the run. A reconciliation job can process many orders. Never attribute other rows in that batch to this buyer.
5. Follow each matching `notification.link` to its `notification`. Match the same key in `notification.dispatch` and `notification.delivery`. The `emailJob` identifies one queue job. A retry retains it and a redispatch can change it. The one-based `attemptNumber` counts queue attempts, independently of database leases. Busy leases may defer work without consuming an attempt. Use links rather than log order because dispatch and processing can overlap.

For example, to inspect a single order in an authorized private Compose session, set `ORDER_TRACE` to the 32-character lowercase hexadecimal `order` value from step 2. This example requires `jq`. It displays only selected event fields. Run it in the intended project and narrow the time range as needed.

```sh
docker compose logs --since 15m --no-log-prefix --no-color api worker |
  jq -Rc --arg order "$ORDER_TRACE" '
    fromjson? | objects
    | select(.type == "commerce.v1" and .order == $order and ($order | test("^[0-9a-f]{32}$")))
    | {time, stage, outcome, durationMs, notification, reconciliationJob}'
```

## Interpret the outcome

| Observation                                      | Next check                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready` or `approved`                            | The payment may still be unpaid. Check the authenticated order and payment ledger.                                                                                                         |
| `error`, `aborted` or a start with no completion | A response may have been lost. Resume the existing attempt using [checkout recovery](STRIPE_SETUP.md#interrupted-payments-and-upgrades). Never create a replacement charge based on a log. |
| Webhook `duplicate`                              | Check the original outcome. Replays do not confirm the order a second time.                                                                                                                |
| `review`, `flagged` or inconsistent receipts     | Keep stock reserved until the [payment review](STRIPE_SETUP.md#buyer-cancellation-and-support) is resolved.                                                                                |
| `notification.link` unavailable or missing       | Delivery continues independently. Verify the committed event and its order privately. Never join on the display reference alone.                                                           |
| `deferred`, `held` or `hold_failed`              | Check the lease and [delivery hold procedure](PORTAINER_DEPLOYMENT.md#order-email-holds). Verify the provider receipt before considering any replay.                                       |
| `sent` or `duplicate` from delivery              | The configured sender completed and the receipt was recorded, or an earlier receipt suppressed delivery. Neither proves inbox placement.                                                   |

## Boundaries

The [trace writer](../packages/infrastructure/src/tracing/CommerceTrace.ts) accepts fixed stages and outcomes. It emits the server-generated request UUID and hashed links for selected internal identifiers. It excludes request bodies, URLs, customer details, provider payloads, secrets, raw errors and stacks. Keep logs private even when filtered. The identifiers confer no access.

One time-limited, read-only lookup per nonempty claim batch maps existing outbox event IDs to internal order IDs. Delivery never waits for it. Existing message formats, retry limits and payment keys stay unchanged. One notification can have several dispatches. Records may be lost if a process exits or the output sink fails. Never use traces as a financial ledger.

## Private verification

An authenticated API checkout on a private test release linked reservation, resume and approval to one Stripe test payment. The listener confirmed the order. A signed replay left stock and payment records unchanged. Both order notifications reached separate worker jobs on their first attempt with a simulated sender. Normal worker settings were restored. A scheduled reconciliation completed with no eligible orders. Guest restrictions and both private access gates passed.

This check covered the private API and worker. Signed-in browser checkout, reconciliation of an actual discrepancy and inbox delivery require separate evidence. Use the [operations report](OPERATIONS.md) for aggregate exceptions. Keep per-order traces restricted to authorized investigations.
