# Local checkout and order-list benchmarks

Use this [M3](IMPLEMENTATION_PLAN.md#active-delivery-milestones) baseline to compare changes to service latency, database calls and payment retries. Run it on a development machine with the workspace dependencies installed. No credentials, running services, Docker or connected database are required.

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
