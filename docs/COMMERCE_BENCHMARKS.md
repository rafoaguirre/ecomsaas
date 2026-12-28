# Local checkout and order-list benchmarks

Use this [M3](IMPLEMENTATION_PLAN.md#active-delivery-milestones) baseline to compare changes to service latency, database calls and payment retries. Run it on a development machine with the workspace dependencies installed. The service baseline requires no credentials, running services, Docker or connected database. The [local demo acceptance](#local-demo-acceptance) used a separate HTTP workload.

## Reproduce

From the repository root, use the Node version in `.nvmrc` and the pinned pnpm version. Rebuild after changing any service or dependency.

```sh
pnpm --filter @ecomsaas/api... build
node --test backends/api/benchmarks/*.test.mjs
pnpm --silent bench:commerce
```

The [entry point](../backends/api/benchmarks/run.mjs) refuses arguments and a nonempty `CI` variable. It blocks Node socket connections and fetch before importing the services. The runner starts no listener, reads no application configuration and has no target URL option. Keep runs manual and local. The normal test command and CI do not run the workload.

Standard output is one JSON report. Check `passed`, then each profile's `stateValid` and each scenario's `breaches`. A budget breach, an invalid final state or a failed run returns a nonzero exit code. Setup and warm-up failures can abort before a report is available.

## Workload and acceptance budgets

The provisional demo workload assumes one visitor or a burst of four simultaneous actions. Reserve 100 ms of service time at p95 for reads and retries and 150 ms for new checkout with stock reservation and payment setup. These are local regression limits. Transport, external provider and rendering times still need separate budgets.

| Scenario      | Work per operation                                     | p95 limit | Max DB calls | Max simulated gateway calls |
| ------------- | ------------------------------------------------------ | --------: | -----------: | --------------------------: |
| `buyerFirst`  | First 20 of 50 customer orders                         |    100 ms |            1 |                           0 |
| `vendorFirst` | Verify ownership, first 20 of 500 store orders         |    100 ms |            3 |                           0 |
| `vendorLast`  | Verify ownership, offset 480, last 20 orders           |    100 ms |            3 |                           0 |
| `checkout`    | Place a new order and attach a simulated intent        |    150 ms |            5 |                           1 |
| `resume`      | Resume the same pending order with the original intent |    100 ms |            2 |                           1 |

Require zero errors in every scenario. Check call limits per operation so one extra query cannot disappear in an average. A database call is one repository read or RPC. SQL inside an RPC and fixture work are excluded. A gateway call includes retrieval of a previous intent.

- Each concurrency profile starts with a new in-memory PGlite database, the repository migrations and [synthetic fixtures](../backends/api/benchmarks/database.mjs). Two vendors own one store each. Four products start at 1,000 units each. Twenty buyers have 1,000 completed orders with 2,000 lines and distinct timestamps.
- [Scenarios](../backends/api/benchmarks/commerce.mjs) run in table order. Lists check the exact IDs, order, pagination, item counts and totals before checkout changes the dataset. Each profile uses 112 additional buyers alternating between stores. Each buys two units at CAD 12.50 and one at CAD 7.50. Resume checks the original session. The final audit checks orders, lines, reservations, initiated payments, distinct matching intents and stock per product.
- Each scenario has 12 warm-ups followed by 100 measured attempts, shared across one or four lanes. Each lane starts its next operation when the previous one finishes. [Measurements](../backends/api/benchmarks/measure.mjs) use nearest-rank percentiles, including failures. Latency ends before response assertions. Throughput counts attempts over elapsed batch time including assertions. Error rate is the fraction of attempts that threw or failed validation.

## Baseline

Three consecutive local runs on December 27, 2026 used macOS arm64, Node 24.10.0 and PGlite 0.6.1. Each cell is the median of the three run-level values. All 3,000 measured attempts passed with zero errors. Across those attempts the runner counted 8,400 database calls and 1,200 simulated gateway calls. All six final state checks passed.

| In flight | Scenario      | p50 ms | p95 ms | p99 ms | Operations/s |
| --------: | ------------- | -----: | -----: | -----: | -----------: |
|         1 | `buyerFirst`  |   1.72 |   2.48 |   2.61 |       548.92 |
|         1 | `vendorFirst` |   2.62 |   3.21 |   3.46 |       384.11 |
|         1 | `vendorLast`  |   2.36 |   3.16 |   3.44 |       409.38 |
|         1 | `checkout`    |   2.58 |   3.56 |   4.55 |       374.33 |
|         1 | `resume`      |   0.54 |   0.90 |   1.19 |      1630.27 |
|         4 | `buyerFirst`  |   6.21 |   7.66 |   8.09 |       629.27 |
|         4 | `vendorFirst` |   9.30 |  10.55 |  10.69 |       427.46 |
|         4 | `vendorLast`  |   9.31 |  10.62 |  12.30 |       420.09 |
|         4 | `checkout`    |   9.39 |  11.51 |  11.95 |       414.89 |
|         4 | `resume`      |   2.22 |   4.24 |   4.44 |      1569.90 |

Repeat three times under similar machine load before comparing medians. With only 100 attempts per scenario, a few pauses can move p99. Investigate changes in call counts, errors or inventory first, then compare latency on the same machine.

The compiled API services, use cases and repositories run against a small adapter that translates supported PostgREST operations to SQL and executes the checkout procedures locally. PGlite serializes queries on one connection. Concurrent service calls include queueing. The results cannot establish database lock behavior across connections, hosted throughput or customer-visible latency. HTTP, authentication, real PostgREST plans, Stripe, webhooks and workers remain outside this measurement.

## Local demo acceptance

On December 28, 2026, revision `9e81d69` passed the M3 demo checks. This was a separate manual run with synthetic data. The commands above reproduce the service baseline only.

The compiled API handled authenticated requests over loopback HTTP with PostgREST, PostgreSQL and a local payment simulator. Each row covers 100 measured requests after eight warm-ups. All 400 measured requests succeeded. Each scenario met the provisional **500 ms p95** budget.

| In flight | Action   | p50 ms | p95 ms | p99 ms | Requests/s |
| --------: | -------- | -----: | -----: | -----: | ---------: |
|         1 | Checkout |  67.78 |  88.39 |  93.34 |      14.61 |
|         1 | Resume   |  33.61 |  50.03 |  58.38 |      28.20 |
|         4 | Checkout |  58.98 |  78.35 |  86.04 |      70.20 |
|         4 | Resume   |  32.74 |  41.92 |  46.59 |     126.00 |

- At four requests in flight, the API used four distinct PostgreSQL sessions. Including warm-ups, 216 checkouts and 216 resumes left 216 new orders with one initiated payment each. Retries preserved the original intents. Stock and reservation counts matched.
- The simulator added 20 ms for creation and 10 ms for lookup. Observed payment stage p95 values were 31 ms and 21 ms respectively. The [window renderer](../scripts/ops/collect_checkout.py) processed one five-minute bucket in 2.64 ms and counted 216 completions at each of the four stages. This excludes log retrieval and storage.
- Three [worker reports](OPERATIONS.md) read the database and both queues. The slowest report took 997 ms. The collector timeout is 45 seconds. Separate synthetic checks covered missing and stale samples, recovery and [matching firing and resolved notifications](../scripts/ops/tests/test-monitoring.sh).

These short batches establish a local regression reference. [Release checks](IMPLEMENTATION_PLAN.md#release-checks-outside-the-local-demo) cover hosted operating costs, routing, provider timing and sustained capacity.
