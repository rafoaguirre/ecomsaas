# Seller dashboard

- Verify role and ownership. In actions, use `getStoreIdForAction` for the first owned store, ordered by creation time then ID. Recheck ownership in the API. Keep first-store onboarding separate. Scope Supabase reads before `newestPage`.
- Send edits through `serverApi` with reviewed originals. Omit unchanged stock. Preserve inventory snapshots, gallery version and drafts across conflicts. Publishing full addresses requires opt-in.
- Use `vendorTransitions` for fulfillment. Retain rejected tracking details. Keep `vendor_paid_revenue` totals separate by currency with inclusive UTC dates and bigint minor units.

Exercise affected forms in `test/browser`. Pagination specs need both clients.
