# Public storefront demo

The optional portfolio profile serves the existing [Next.js storefront](../clients/storefront/src/app) on two origins. The guest site shares the store pages, catalog search, filters, product pages, cart and checkout review with the full storefront. It labels the simulation and stops before sign-in, shipping or payment. Visitors can complete a challenge and see a simulated receipt. Closing the public route leaves private buyer and vendor testing available.

One Portainer stack runs both web applications, the existing API, worker, Redis, Stripe test listener and tunnel. Public requests use host CPU, Redis and database reads. There is no second storefront, separate Worker deployment or public API route. Merging code does not publish the site. Private and portfolio templates have different release fingerprints.

## What crosses the boundary

- [Access checks](../packages/api-client/src/access.ts) match the exact Host. Portfolio mode verifies Cloudflare's signed assertion for each private application with its own audience, team issuer, expiry and issuer keys. Preserve Host at the tunnel. Keep the entire private storefront and vendor hosts behind Access, including login, dashboard and callback paths. Keep published ports on loopback. Trust the client address only on the Cloudflare route.
- [Guest routing](../clients/storefront/src/lib/portfolio/gateway.ts) permits marketplace pages, checkout review, bundled assets and one simulation POST. The gateway drops authentication headers and cookies before guest page rendering. The public site has no auth client, vendor links, Stripe initialization or private runtime settings. Its guest cart persists in browser storage on its own origin. Use host-only cookies and separate origins without shared authentication or wildcard redirects.
- The [catalog migration](../supabase/migrations/20261222000001_portfolio_catalog.sql) removes direct anonymous reads of the underlying stores and products. The [catalog update](../supabase/migrations/20261224000001_catalog_integrity.sql) also hides products of inactive stores from signed-in shoppers. Owners retain access. Tracked stock at zero displays as out of stock without publishing quantities. Inventory any consumers of anonymous PostgREST reads before applying this change. The API uses a service-only function with a fixed list of store/product slug pairs and the `portfolio-v1` marker on both records. Only active records are included. Slugs serve as display identifiers. Review all visible content, including changes to names, tags, location, descriptions and prices, before publication. Product images always use bundled assets. Missing or renamed rows disappear from the demo.
- The [internal controller](../backends/api/src/portfolio/portfolio.controller.ts) requires a dedicated key. Redis counts dynamic requests per visitor in 60-second windows using keyed address hashes. Searches and simulations also count against the browsing budget. Missing configuration or an unavailable limiter blocks guest traffic. Apply edge protection to assets and dynamic traffic and measure load before sharing.
- Only a challenge token goes to [demo completion](../clients/storefront/src/app/demo/complete/route.ts). The server validates it against the fixed [Turnstile verification endpoint](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), expected hostname and `portfolio_checkout` action. A successful response clears the unchanged guest cart. This flow never reserves inventory, creates an order, processes a payment or queues a notification.

## Milestone verification

M1.5 passed on the shared storefront. Signed-out visitors could browse three shops and 18 products. A two-store checkout passed the managed challenge and produced a simulated receipt. The check created no orders, stock changes or Stripe payments. Rate limits were exercised. This check does not establish sustained traffic capacity.

Both private applications denied anonymous access. Buyer and vendor signup and password recovery returned to their respective private applications. The guest origin was removed from the Auth redirect allowlist. Payment testing stayed private. Migration and recovery were rehearsed in isolation.

Repeat the checks below for future releases. First-contact inbox placement, transactional order mail and [vendor setup through a first listing](PORTFOLIO_DEMO.md#check-vendor-onboarding) remain separate checks.

## Prepare a private rehearsal

1. Keep the existing private profile until a rollout is approved. Back up the database and Redis, preserve the current template, release receipt and image digests, and follow the [queue upgrade procedure](PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) before upgrading BullMQ. Rehearse the migration on a disposable copy first. Verify existing authenticated buyer and vendor reads. Apply the reviewed migration to the intended test project during the approved upgrade. Use the [insert-only sample catalog](PORTFOLIO_DEMO.md) only if missing. Verify three shops and 18 products.
2. Keep `STOREFRONT_URL` and `VENDOR_URL` and their existing Auth redirects private. Move any users of [alternate private origins](PORTAINER_DEPLOYMENT.md#alternate-private-origins) to these canonical URLs first. Remove both private alias settings and omit `--private-aliases`. Use two [Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) with distinct audiences and restricted user policies. For automated probes, grant the release service token access only to those two applications. Store its credentials only in the operator environment.
3. Reserve a third, unused HTTPS hostname covered by the certificate. Protect it with Access throughout staging. Use a dedicated [managed Turnstile widget](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/) restricted to this hostname. Leave pre-clearance off. Keep the demo hostname out of Supabase redirects and API CORS. Disable edge caching for HTML, React server responses and checkout. Never route the API, administrative services or an origin fallback.
4. Use the runtime checklist below. Supply actual values privately in the existing Portainer stack. The published image is identical for both profiles. The optional template sets `STOREFRONT_MODE=portfolio` on both web apps and the API. The ordinary templates omit it and default to private operation.

| Stack setting                                                                  | Purpose                                                                                                                                   |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_STOREFRONT_ORIGIN`                                                     | Exact new lowercase HTTPS origin, without path, port or trailing slash. Also set this one value on the release operator for verification. |
| `CF_ACCESS_TEAM_URL`                                                           | Exact Access team issuer, such as `https://example.cloudflareaccess.com`                                                                  |
| `STOREFRONT_ACCESS_AUD`, `VENDOR_ACCESS_AUD`                                   | Private application audience tags. Each web process receives its own as `WEB_ACCESS_AUD`.                                                 |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`                                   | Managed widget keys. Only the site key reaches browsers.                                                                                  |
| `PORTFOLIO_INTERNAL_KEY`                                                       | Fresh 32-byte random secret encoded as 64 lowercase hex characters, shared only by storefront and API                                     |
| `PORTFOLIO_BROWSE_LIMIT`, `PORTFOLIO_SEARCH_LIMIT`, `PORTFOLIO_CHECKOUT_LIMIT` | Optional integer limits of 1–9999 per minute. Defaults are 120, 30 and 5.                                                                 |

5. Follow [publication](PORTAINER_DEPLOYMENT.md#first-publication-from-an-existing-clone) with both flags on every command. Generate the single unexpanded editor template with `./scripts/ops/release-portainer.sh compose --tunnel --public-storefront`. Publish the matching digests with `./scripts/ops/release-portainer.sh publish --tunnel --public-storefront`. Review and replace the template, digests and runtime settings on the **same** stack for this first profile change. Keep the volume, private origins, ports and connector. Never paste expanded credentials into a ticket or build context.
6. Only after the new images are running, route the protected third hostname to the same `http://storefront:3001` service through the existing tunnel. Confirm the original private origins still challenge signed-out users. Verify private buyer checkout and vendor login in approved sessions. Verify the guest banner, three shops, 18 products, a multi-store cart, refresh, search, mobile layout, failed challenge recovery and the real Turnstile success path. Confirm unchanged order counts, inventory, Stripe activity and queue activity attributable to the simulation. Check request limits and response caching.

## Public release and rollback

After approval, remove the staging restriction on the third hostname only. Recheck the guest flow signed out and run `./scripts/ops/release-portainer.sh check --tunnel --public-storefront`. This check expects anonymous access and will fail during protected staging. It verifies the demo marker and the exact links for three shops and six approved products per shop. Missing, duplicate, misplaced or additional listings fail verification. If it fails, inspect the catalog markers and active listings before retrying. The check also verifies denial of login, signup, callbacks, orders and API reads, and requires both private Access challenges and authorized logins. Review dashboard policies separately. Use both flags on subsequent `deploy` and `rollback` operations for this profile.

To stop sharing, restore Access on the demo first, verify anonymous denial and detach only the third route. Keep the private Access policies. Restore the private template, settings and matching images together before retiring unused credentials. Never point a public hostname at an older private-only release. A digest rollback requires a matching template fingerprint. Once the public route is closed, use the saved private template and the private verification steps. Preserve Redis and the catalog. The private applications can keep the restrictive anonymous database policy.

## Local checks

Run these commands from the repository root after a frozen install. The production router test uses loopback and synthetic fixtures. The SQL test uses an in-memory PostgreSQL instance.

```sh
pnpm build
pnpm test
node --test scripts/ops/tests/portfolio*.test.mjs test/db/demo-catalog.test.mjs
python3 -B -m unittest discover -s scripts/ops/tests -p 'test_*.py'
```

For each release, verify DNS, Access, Turnstile, Portainer and the target database separately during staging.
