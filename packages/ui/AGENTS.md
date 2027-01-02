# Shared presentation

Keep UI independent of other workspaces. The apps own routing, data and authorization. Keep native helpers DOM-free.

- Match tsup entries to package exports. Both clients consume CSS directly from `src/styles`. Rebuild JS and check both apps for shared changes.
- Keep payment status separate from fulfillment. Invoices can be unpaid. The cents formatter assumes two decimal places.
- Preserve filters, base path and offset in pagination links. Check keyboard navigation and labels. For pagination changes run `node --test test/browser/pagination.test.mjs` with both clients built.
