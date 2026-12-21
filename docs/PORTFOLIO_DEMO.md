# Customer and vendor demo

[Watch the walkthrough (MP4)](media/commerce-demo.mp4) · [Marketplace](media/marketplace.jpg) · [Vendor inventory](media/inventory.jpg)

The recording uses local production builds with synthetic sessions, a disposable catalog and a simulated order API. Checkout stops before submitting payment. The second half follows a sample paid order. See [M1 release evidence](M1_RELEASE_PROOF.md) for the separate Stripe test and replay checks.

## Import three shops and 18 products

The [SQL script](../scripts/ops/demo-catalog.sql) adds six CAD listings per shop. The illustrations ship inside the storefront, so there is no third-party download or storage upload. The script changes no schema, permissions, authentication records, existing inventory or orders. It runs only when an operator invokes it. Never add it to migrations or startup.

1. Deploy the reviewed API and both clients together using the normal [release procedure](PORTAINER_DEPLOYMENT.md). Use a test project. Existing stores remain visible. New stores will be visible to every shopper with access to that environment.
2. Register and confirm **three separate test vendor accounts** using the vendor app. Stop at onboarding, before creating a shop. The dashboard selects the first shop for each vendor. Use controlled test addresses, distinct from real sellers. Copy each Auth **user UUID** privately from the intended Supabase project.
3. Open a private copy of the script in that project's SQL editor. In `owners`, replace `array[null, null, null]` with `array['<coffee-user-uuid>', '<home-user-uuid>', '<outdoors-user-uuid>']`. The order is Atlantic Roasters, Northline Living, Harbour & Field. Keep the identifiers out of Git.
4. Leave `mode` at `'preview'` and run the whole block. Check the result notice for **3 new stores, 18 new products** on a fresh import. For a local copy outside the repository, an alternative is `psql -X -v ON_ERROR_STOP=1 -d "service=ecomsaas_test" -f /private/path/catalog.sql` with an existing secure PostgreSQL service definition.
5. Confirm the target and change only `mode` to `'apply-test-catalog'`. Run once. Repeat the preview and expect zero additions. Allow the storefront cache to refresh, then open each shop. Check the vendor inventory and one buyer cart with a separate test buyer.

An invalid account, duplicate owner, existing unrelated shop (including hidden shops), conflicting slug or incomplete marked catalog aborts the transaction. A replay skips existing marked listings, preserving price and stock changes. It does not reset inventory or resurrect a removed listing. Use the vendor dashboard to hide a demo shop and deactivate its listings after completing outstanding orders. Keep order history. For a pristine reset, use a disposable database.

![Vendor inventory for the coffee shop](media/inventory.jpg)

## Stripe test listener

Stripe needs a delivery route for webhook events. A private API can use one outbound [Stripe CLI](https://docs.stripe.com/cli) listener instead of a publicly registered endpoint. The [companion Compose file](../docker-compose.stripe-test.yml) is independent of application releases and publishes no ports. It forwards only `payment_intent.succeeded` and `payment_intent.payment_failed` to the API service inside Docker. The background worker handles other jobs.

### One-time setup on the Docker host

1. Use the same isolated sandbox as the running API. Enable CLI access in that sandbox if required. Verify the API accepts test keys only. Use the **CLI** webhook signing secret configured in the API. A registered Dashboard endpoint has a different secret.
2. Outside the repository, create an owner-only directory (mode 700) with two single-line files (mode 600) using a password manager or secret provisioner. Put the test API key in `api.key` and the matching CLI signing secret in `signing.key`. No quotes, variable names or shell exports inside the files. Never paste values into Compose, shell history or logs. If obtaining the signing secret for the first time, use an authenticated test-only CLI session and redirect `stripe listen --print-secret` to a new protected file. Set the same secret in the API and recreate it only if its configuration changed.
3. In Portainer, identify the existing application network shared by the two clients and API. Confirm the **only** endpoint named `api` there is the intended service. Use that network, not the Redis network. The listener can reach other services on the selected network. No host ports, public DNS, Docker socket or extra proxy rules are needed.
4. Stop older workstation listeners and check for duplicate forwarding from registered endpoints before enabling this one. The CLI receives matching events across the sandbox. Avoid sharing that sandbox with unrelated projects.
5. From the reviewed repository checkout on that same Linux host, set the three non-secret values below. Use an absolute directory path and the numeric UID of its owner. Use the current user only if they own both files.

```bash
export ECOMSAAS_API_NETWORK='<existing-application-network>'
export STRIPE_TEST_DIR="$HOME/.config/ecomsaas/stripe-test"
export STRIPE_FILE_UID="$(id -u)"
docker compose --env-file /dev/null -f docker-compose.stripe-test.yml up -d
docker compose --env-file /dev/null -f docker-compose.stripe-test.yml logs --tail 12 listener
```

If you use the Portainer stack editor instead of the Docker host CLI, keep the listener in its own stack. Set the same three stack variables and mount the files from the target host. Confirm your Portainer version supports these file-backed Compose secrets before starting. Choose only one method.

The listener checks the CLI signing secret against the mounted value before forwarding. It cannot inspect the API's configuration. Look for `Test listener ready`, then place one test order. Verify a successful delivery in the API, one paid receipt, one stock deduction and the matching vendor order. A running container alone does not establish successful payment.

Docker restarts the listener unless explicitly stopped. For key rotation or a replaced application network, verify both files and the network again, then repeat `up -d --force-recreate`. Stop the listener before removing the application network. If authentication, signing or routing fails, stop the companion, resolve the mismatch and recheck with a single test order. Do not disable signature checks.

```bash
docker compose --env-file /dev/null -f docker-compose.stripe-test.yml down
```

This stops only the companion and leaves the external network intact. For a public deployment, configure a signed HTTPS [Stripe webhook endpoint](https://docs.stripe.com/webhooks) and retire test forwarding.

## Offline verification

Run `node --test test/db/demo-catalog.test.mjs` after installing dependencies. Run `bash scripts/ops/tests/smoke-stripe-test.sh` with Docker Compose. It uses disposable files, an internal network and a CLI stub. Neither test needs a real account.
