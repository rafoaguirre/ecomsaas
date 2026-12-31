# Working in EcomSaaS

Read the [shared engineering guide](docs/AGENT_GUIDE.md) first. Before editing, read each `AGENTS.md` on the path to the target file, from the workspace down to the feature. Do this even when starting at the repository root. Follow only the branches relevant to the task.

## Find the owner

- [API](backends/api/AGENTS.md) is one NestJS application. Start with its feature module for HTTP and persistence, especially [checkout and webhooks](backends/api/src/checkout/AGENTS.md), [orders and fulfillment](backends/api/src/orders/AGENTS.md) or [products and images](backends/api/src/products/AGENTS.md).
- [Worker](backends/worker/AGENTS.md) runs scheduled and queued work. Some deployments execute the same use cases in the API.
- [Storefront](clients/storefront/AGENTS.md) owns shopping, buyer history and the guest demo. [Vendor](clients/vendor/AGENTS.md) owns seller onboarding, inventory, fulfillment and reporting.
- [Domain](packages/domain/AGENTS.md) owns business rules. [Application](packages/application/AGENTS.md) coordinates use cases and defines ports. [Infrastructure adapters](packages/infrastructure/AGENTS.md) implement shared external integrations.
- [Contracts](packages/contracts/AGENTS.md) describe the wire format. [Validation](packages/validation/AGENTS.md) parses incoming data. [API client](packages/api-client/AGENTS.md) provides shared web transport, auth and settings. [UI](packages/ui/AGENTS.md) provides reusable presentation.
- [Supabase](supabase/AGENTS.md) owns SQL, grants and row policies. The [database tools guide](tools/db/AGENTS.md) covers the CLI and `scripts/ops/*migration*.py`. Read both for migration changes. For `scripts/ops/demo-catalog.sql`, use the Supabase guide.
- The [deployment and monitoring guide](infra/AGENTS.md) also covers root Compose files, delivery workflows and release or collector scripts under `scripts/ops`. [Foundry](blockchain/contracts/AGENTS.md) is an isolated example.

For changes under `test/` or `scripts/ops/tests/`, read the guide for the behavior under test. For a change spanning workspaces, trace a real caller to its read or write and check both guides. For example, changing an order field can affect the API mapper and direct Supabase reads in both clients.
