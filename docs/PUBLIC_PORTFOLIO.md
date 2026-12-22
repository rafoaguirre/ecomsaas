# Public portfolio preview

Visitors can browse three sample shops, try a multi-store cart and simulate checkout. A banner identifies the demonstration on every screen. There is no sign-in, address form, payment, order, inventory update or email. The [full test stack](PORTAINER_DEPLOYMENT.md) stays private, including the vendor dashboard and Stripe sandbox.

The [Worker](../clients/portfolio/worker.mjs) is a separate application. Merging its code publishes no Worker, DNS record or Access policy. Use a new hostname with no existing application, shared login cookies, wildcard origin or tunnel fallback. Keep both private application hostnames protected. The Portainer `--public-storefront` option changes probes only and has no role in this release.

## Check the artifact offline

Use the repository's Node and pnpm versions in a clean checkout. After installing dependencies with `pnpm install --frozen-lockfile`, run the following commands from the root. The last command uses a separately installed Wrangler CLI (tested with 4.80.0).

```sh
node --test scripts/ops/tests/portfolio.test.mjs
node scripts/ops/build-portfolio.mjs
wrangler deploy --dry-run --config clients/portfolio/wrangler.jsonc
```

The [builder](../scripts/ops/build-portfolio.mjs) applies migrations and the [sample SQL](../scripts/ops/demo-catalog.sql) to a new, in-memory PGlite instance using synthetic vendor IDs. It accepts no database URL or export. The output in `clients/portfolio/dist` contains the HTML, CSS, two JavaScript files, display-only catalog JSON and 21 bundled WebP images. Each shop exposes a name, slug, description, city, province and six products. Each product exposes a name, slug, description, tag and integer CAD cents. No test account IDs or street addresses are exported.

Wrangler reruns this build before packaging. Investigate any unexpected file or link in the output and rebuild from a clean checkout. Never copy a private project, credentials, database dump or unrelated assets into this directory. Publishing the directory alone would skip the Worker controls.

## Prepare a separate release

1. Review the [Wrangler template](../clients/portfolio/wrangler.jsonc) and the selected Cloudflare account. Reserve an unused Worker name and two unique rate-limit namespace IDs. The numbers in the template are examples. If needed, copy the template to the ignored `clients/portfolio/wrangler.preview.local.jsonc` and pass that path to every `--config` command. Keep `workers_dev` and `preview_urls` disabled, with no routes or other bindings. Review account limits and costs before launch.
2. Create a dedicated managed Turnstile widget restricted to the exact preview hostname. Keep pre-clearance off. Use the [standard widget configuration](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/). Keep all keys out of source control and command arguments.
3. With approval, deploy the reviewed build to the unused Worker with no public route. Use the same Wrangler command as the dry run, removing `--dry-run`. Confirm both default URLs remain disabled. In the Worker dashboard set **only** the following runtime settings. Store the secret using Cloudflare's encrypted secret field. No application credentials, service tokens or build-time settings are needed.

| Runtime name           | Value                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `PORTFOLIO_ORIGIN`     | Exact lowercase HTTPS origin of the new host, without a port, path or trailing slash |
| `TURNSTILE_SITE_KEY`   | Public site key for this widget, returned by `/settings.json`                        |
| `TURNSTILE_SECRET_KEY` | Private Siteverify key for the same widget                                           |

The Worker rejects incomplete configuration, mismatched origins and test key formats. It accepts standard `0x` site keys of 24–25 characters and secret keys of 32–128 characters. Check the format before changing validation if the provider issues a new type.

4. Protect the new hostname with Access during staging. Confirm it is dedicated to this Worker before attaching a custom domain. Test with an approved session. Keep unrelated routes, tunnel settings, Auth redirects and the private stack unchanged.
5. Only after approval for anonymous access, remove the staging restriction for the new hostname alone. Repeat the checks below in a clean browser. Keep a private release record of the commit, Worker version and outcomes.

## Verify and roll back

- Check that the banner is visible, three shops show six products apiece and images load on mobile. Add items from two shops, refresh in the same tab, change quantities and check subtotals. The cart uses session storage, with an in-memory fallback.
- Complete one real Turnstile challenge. The [server check](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) requires success, the exact hostname and the `portfolio_checkout` action. Only the token is posted to `/checkout`. Expect HTTP 204, a simulated receipt and an empty cart. Cancelled or failed checks must preserve the cart. Never record challenge tokens, request bodies or cookies.
- Expect HTTP 404 for `/login`, `/dashboard`, `/api/v1/stores` and `/worker.mjs`. Confirm `/settings.json` contains only the public site key. Verify that the two original apps still deny signed-out requests.
- The [Worker runs before static assets](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/). The [rate limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) cover 180 total requests and five checkout submissions per minute per connecting IP. They are approximate and local to each Cloudflare location. Shared networks may hit the same limit. A denial returns HTTP 429 with a 60-second retry delay. The offline tests cover denials and missing bindings. Review real traffic and usage after launch.
- To stop public access, reinstate Access on this hostname and detach the preview domain. Verify anonymous denial before retiring the Worker or widget. To restore a known-good release, roll back the Worker and its assets together, check the matching runtime bindings and repeat staging checks. This operation requires no database, Portainer or payment rollback.
