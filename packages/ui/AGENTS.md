# Shared presentation

Keep this package independent of the apps and other workspaces. Pass in state and actions. The two clients own routes, data loading and authorization.

- [The root entry](src/index.ts) exposes tokens and core helpers. Keep `src/native` style helpers independent of the DOM. Follow the consuming import to choose between `src/web` primitives and `src/shadcn` components. Auth forms and the mobile menu also have dedicated entry points.
- Keep [tsup entries](tsup.config.ts) and [exports](package.json) in sync. Both apps import `@ecomsaas/ui/styles.css` and `@ecomsaas/ui/tailwind.css`. These exports resolve to `src/styles`. Check both clients after changing shared tokens or Tailwind sources.
- [Order utilities](src/lib/order-utils.ts) format display values. Keep fulfillment labels separate from payment status. An invoice can describe an unpaid order. The cents formatter assumes two decimal places. Leave monetary arithmetic and transition policy to domain.
- Preserve the base path, filters and offset in [pagination links](src/shadcn/ui/pagination.tsx). Check keyboard navigation and accessible labels when changing interactive controls.

Run `pnpm --filter @ecomsaas/ui test` and rebuild the package before checking consumers. For visual changes, use `pnpm --filter @ecomsaas/ui storybook` for existing stories and check the affected app pages.
