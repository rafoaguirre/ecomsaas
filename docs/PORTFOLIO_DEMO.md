# Customer and vendor demo

[Watch the walkthrough (MP4)](media/commerce-demo.mp4) · [Marketplace](media/marketplace.jpg) · [Vendor inventory](media/inventory.jpg) · [Order fulfillment](media/fulfillment.jpg)

The recording uses local production builds with synthetic sessions, a disposable catalog and a simulated order API. Checkout stops before submitting payment. The second half follows a sample paid order. See [M1 release evidence](M1_RELEASE_PROOF.md) for the separate Stripe test and replay checks.

For anonymous visitors, stage the [public storefront profile](PUBLIC_PORTFOLIO.md) on the same stack. It uses the tagged sample listings below. Check for an existing import first. The vendor dashboard and actual checkout stay private.

## Check order progress and fulfillment

Use a synthetic paid order in separate buyer and vendor sessions. Refresh the buyer’s order after each vendor update.

1. In the vendor dashboard, start processing, mark the order packed and choose **Ship Order**. Enter a carrier and tracking number, then confirm shipment. A rejected update should retain both fields. If the result is uncertain, reload the order before retrying.
2. In **My Orders**, open the same order. Check the current step, carrier and tracking details. Mark the order delivered and then complete it as the vendor. Verify each change as the buyer.
3. Check a payment hold and a cancelled or refunded order separately. Vendors should see why fulfillment is unavailable. Cancelled and refunded orders should show no future delivery steps.
4. Check the loading message, failed read with retry, empty history and empty vendor filter. At 320, 375, 430, 768 and 1280 CSS pixels, check that prices stay readable and any horizontal scrolling stays within the item table.

Local verification used [buyer](../clients/storefront/src/app/orders/progress.test.ts) and [vendor](../clients/vendor/src/app/dashboard/orders/fulfillment.test.ts) rendering tests, offline Safari previews with production CSS at all five widths, and a simulated shipment rejection and retry. Repeat the connected two-session journey before release.

## Check seller address visibility

1. Use a synthetic business address. On an active store, confirm that **Show my full business address publicly** is unchecked in **Store Settings**. Check both public store endpoints (ID and slug) and the storefront. Only city, province and country should appear.
2. Enable the setting, save and reload. Check that the street and postal code appear. Disable it, save, then confirm both disappear. The guest portfolio always shows only the locality.
3. Check the buyer's order history and printable invoice with both settings. The store name should remain visible and the invoice should include the full address. A different account must not be able to read that invoice.

## Check store edits and list navigation

1. Open **Store Settings** in two tabs. Hide the shop in one, then edit only the phone number in the other. Reload and confirm the shop stays hidden with the new phone number. Repeat with competing phone edits. The second save should show a conflict and preserve the draft.
2. Start with the full address hidden in both tabs. Change the street in one tab and enable sharing in the other. Try both save orders from a fresh starting state. The second save should report a conflict. Confirm that the new street remains private until the vendor reviews it and opts in.
3. Use a test shop with at least 21 visible products and 101 orders for one buyer in a single status. Use **Next** and **Previous** in both catalogs and both order histories. Open the extra item on the second page. Use the return link or **Cancel** and check that the second page and the vendor order filter are preserved. Check the vendor dashboard revenue and open an invoice as the buyer.

## Check vendor onboarding

Use a disposable private project for this journey, with a separate test vendor from the three catalog owners. Use synthetic business details. New stores show only city, province and country by default.

1. Register a vendor, check the masked email prompt and follow the confirmation in the same browser. Confirm that a new vendor lands on store setup. Select **Sign Out** with the form empty, verify the login screen and sign back in. Confirm no store was created.
2. Check slug generation, address validation and the public-address notice. Try a slug reserved by a different fixture vendor. Correct the conflict and ensure the second step retains the entered address.
3. Open setup in two tabs. Submit the first, verify the hidden store and empty dashboard, then retry the other with a different slug. Verify a single store, including after a lost response. Sign out, sign back in and open `/onboarding` directly. Confirm it returns to the same dashboard.
4. Create a listing and verify that a second vendor cannot edit it. Verify that shoppers only see it when both the store and product are active. In two tabs, change the name and price separately and confirm both survive. Repeat with two names and expect a reload prompt on the stale save.
5. Use **Track quantity** to set one unit. Keep an edit tab open. Reserve the unit in a private test checkout and refresh the shopper page. Confirm **Out of Stock** and a disabled purchase button. Try to save a different count in the stale tab. Reload when prompted and verify the count is still zero. Cancel the unpaid checkout and confirm purchasing is available again.
6. Hide the product and then the store. Open and reload each saved private link. Check for **Page not found**, a working cart and a link back to the marketplace. In a local fixture, simulate a catalog outage and verify **Try again**. Only a successful empty response should show an empty shop.

The private onboarding check covered email confirmation, sign-out, a duplicate slug, a second setup tab, the first product and a cancellation. A later private release verified dashboard stock controls and stale edits in the browser. The private API placed and cancelled a last-unit reservation. The buyer pages reflected availability changes and recovered from direct links to hidden products and stores on navigation and refresh. Product image upload, replacement and removal passed in isolation. Verification with approved hosted storage remains open. See the [delivery plan](IMPLEMENTATION_PLAN.md#active-delivery-milestones).

## Manage inventory

In **Products**, choose **Add product** or **Edit**. Select **Track quantity** under **Inventory** and enter the units available to sell after current reservations. New products start with tracking off. Enter whole numbers from 0 to 999,999,999 for new counts and thresholds.

- An available listing with zero tracked units is sold out. Restocking preserves manual availability settings such as **Coming Soon**. Hiding a product or shop still removes it from shopper results.
- A custom low-stock threshold applies to both the dashboard and scheduled alerts. The threshold includes the number you enter. Zero limits alerts to depleted stock. Clear the field to restore the existing defaults of five for the dashboard and ten for the scheduled check. Alert delivery depends on notification settings.
- Disabling tracking removes the stock limit. The saved count and threshold are retained. Cancellations return only the units actually reserved. Review the count before enabling tracking again.
- If a save fails, the editor keeps the draft, including visibility and stock tracking. Correct the rejected value and retry. If the editor reports a conflict, reload the saved product and review the latest count before reapplying your changes.
- A change to stock, tracking or the threshold checks the full inventory that was loaded in the editor. If checkout or another editor has changed it, reload and review the current values. A price or description edit alone leaves concurrent stock changes intact.

## Manage a product image

Use a separate test listing, [configured storage](PORTAINER_DEPLOYMENT.md#product-image-storage) and an illustration you can publish. Anyone with the image URL can read it, including after a listing is hidden or the image is replaced.

1. In **Products → Add product**, select a still JPEG, PNG or WebP up to 4 MiB and 16 megapixels. Check the preview. **Clear selection** cancels the upload. Saving sends the file with the product.
2. Enter a price of 1000000. Confirm that the editor reports the 999999.99 maximum and retains the selection. Set a price between 0.01 and 999999.99 with up to two decimal places, then save.
3. Verify the saved thumbnail in the dashboard. Check the store listing and product detail in the private storefront, then add the item to an empty cart and refresh. Existing cart lines keep their original snapshot. Guest demo artwork stays bundled.
4. Open the listing in two tabs. Replace the photo in one. In the older tab try to remove it. Expect a conflict and reload before retrying. An independent description edit should keep the new photo. **Remove main image** unlinks only the primary photo when saved. Check that the next photo or a placeholder appears.
5. With uploads enabled, create a listing without choosing a photo. Edit an existing listing, select a replacement, then choose **Clear selection**. Save a price change and verify that the original photo remains. Repeat both saves with the picker untouched and after clearing it.
6. Check an unsupported file and a failed save. Keep the draft available for retry. With storage disabled, save a text change and verify the gallery is unchanged.

The [vendor](../test/browser/vendor-images.test.mjs) and [storefront](../test/browser/storefront-images.test.mjs) browser tests use local fixtures. The [API tests](../backends/api/test/e2e/product-images.e2e.spec.ts) exercise image processing and the S3 adapter against a local test service. Repeat these steps against the selected storage service before claiming a deployed upload.

## Import three shops and 18 products

The [SQL script](../scripts/ops/demo-catalog.sql) adds six CAD listings per shop. The illustrations ship inside the storefront, so there is no third-party download or storage upload. The script changes no schema, permissions, authentication records, existing inventory or orders. It runs only when an operator invokes it. Never add it to migrations or startup.

1. Deploy the reviewed API and both clients together using the normal [release procedure](PORTAINER_DEPLOYMENT.md). Use a test project. Existing stores remain visible. New stores will be visible to every shopper with access to that environment.
2. Register and confirm **three separate test vendor accounts** using the vendor app. Stop at onboarding, before creating a shop. The dashboard selects the first shop for each vendor. Use controlled test addresses, distinct from real sellers. Copy each Auth **user UUID** privately from the intended Supabase project.
3. Open a private copy of the script in that project's SQL editor. In `owners`, replace `array[null, null, null]` with `array['<coffee-user-uuid>', '<home-user-uuid>', '<outdoors-user-uuid>']`. The order is Atlantic Roasters, Northline Living, Harbour & Field. Keep the identifiers out of Git.
4. Leave `mode` at `'preview'` and run the whole block. Check the result notice for **3 new stores, 18 new products** on a fresh import. For a local copy outside the repository, an alternative is `psql -X -v ON_ERROR_STOP=1 -d "service=ecomsaas_test" -f /private/path/catalog.sql` with an existing secure PostgreSQL service definition.
5. Confirm the target and change only `mode` to `'apply-test-catalog'`. Run once. Repeat the preview and expect zero additions. Refresh the storefront and open each shop. Check the vendor inventory and one buyer cart with a separate test buyer.

An invalid account, duplicate owner, existing unrelated shop (including hidden shops), conflicting slug or incomplete marked catalog aborts the transaction. A replay skips existing marked listings, preserving price and stock changes. It does not reset inventory or resurrect a removed listing. Use the vendor dashboard to hide a demo shop and deactivate its listings after completing outstanding orders. Keep order history. For a pristine reset, use a disposable database.

![Vendor inventory for the coffee shop](media/inventory.jpg)

## Stripe test listener

The [Portainer test stack](PORTAINER_DEPLOYMENT.md) includes the listener. Supply one dedicated sandbox’s `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` in the stack. The former is private. The latter is a browser key. Verify the sandbox permits CLI access and stop other workstation listeners and duplicate webhook destinations for these events before the first deployment. The listener sees matching events across the sandbox.

1. The pinned [Stripe CLI](https://docs.stripe.com/cli/listen) rejects live keys through its startup wrapper. It retrieves the signing secret, starts the listener, requires a matching reported secret and publishes the result atomically in a private memory-backed volume. The wrapper filters both CLI streams in memory and logs only fixed messages.
2. The API waits for Redis and up to 60 seconds for the signing file. This lets it start even while the listener reports a failed delivery. Only the API mounts the signing volume as a reader. It checks the file at startup, rereads it for each signature verification and rejects missing or malformed data. Only `payment_intent.succeeded` and `payment_intent.payment_failed` go to the internal webhook route. No inbound webhook URL, manual CLI session or separate signing credential is required.
3. Confirm healthy containers and the fixed message `Test listener ready`. Place one sandbox order. Verify one paid receipt, one stock deduction, one vendor order and successful delivery. A running process alone cannot verify a payment.

Health requires a verified signing file and a WebSocket heartbeat less than 15 seconds old. A disconnect clears readiness until a new heartbeat arrives. An expired session also requires a fresh signing check. A failed POST, unreadable response or non-2xx response keeps that listener unhealthy across reconnects until the API accepts a subsequent event. Check the API, reconcile each affected payment and verify a fresh sandbox delivery. Restarting the container clears its local failure marker. A later healthy check cannot prove that an earlier event was processed.

To rotate credentials, replace both keys together in Portainer and redeploy. For a failed listener, pause checkout, verify sandbox permissions and connectivity, then redeploy. Review interrupted payments before retrying. CLI forwarding can miss events during downtime. Leave signature verification enabled. A production deployment should use a registered [signed Stripe endpoint](https://docs.stripe.com/webhooks) with its own signing secret and delivery retries. Never mix both paths.

## Offline verification

Run `node --test test/db/demo-catalog.test.mjs` after installing dependencies. Run `bash scripts/ops/tests/smoke-stripe-test.sh` with Docker Compose. The test uses a disposable project, internal network, test signing volume and CLI stub. Neither test needs a real account.
