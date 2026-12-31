# Foundry example

This workspace contains [Counter](src/Counter.sol) and [its unit and fuzz tests](test/Counter.t.sol). It has no runtime connection to checkout, Stripe or the TypeScript contracts in [packages/contracts](../../packages/contracts/AGENTS.md). Keep work here scoped to Solidity.

The [package scripts](package.json) invoke Forge. Build and test can install `forge-std` when `lib/forge-std` is missing. On an offline checkout check that dependency and the local compiler first. Run `pnpm --filter @ecomsaas/smart-contracts test` and `pnpm --filter @ecomsaas/smart-contracts lint`. The [broadcast script](script/Counter.s.sol) is separate from verification.
