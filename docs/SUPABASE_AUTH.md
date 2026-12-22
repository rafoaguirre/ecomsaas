# Supabase Auth deployment and acceptance

Use an isolated test project for local acceptance. A schema migration cannot set the email destinations or signing mode. Record the previous configuration privately before rollout.

## 1. Select the API mode

| Project signing algorithm | API configuration                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ES256                     | Set `SUPABASE_JWT_MODE=jwks` or leave the mode unset. The API needs outbound HTTPS to the public keys at the configured Supabase origin under `/auth/v1/.well-known/jwks.json`. |
| Legacy HS256              | Before upgrading, set `SUPABASE_JWT_MODE=hs256` and supply the matching `SUPABASE_JWT_SECRET` only to the API.                                                                  |

Use the configured Supabase project origin for `SUPABASE_URL`. Its origin followed by `/auth/v1` must match the issuer. Local ES256 discovery permits loopback HTTP. In Docker, ensure the API can reach that same origin. Other signing algorithms and simultaneous mixed signing modes are outside this release. No key rotation is required to enable the ES256 path.

The verifier requires audience and database role `authenticated`. Application roles come from signed app metadata. Invalid sessions receive 401. A key service connection failure receives 503. Check API egress and the project URL before asking users to log in again.

### Separate seller and customer accounts

Use the signed application role for access decisions. The existing fallback for missing or invalid application roles is Customer. User-editable metadata never grants seller privileges. The [shared policy](../packages/domain/src/commerce-roles.ts) admits Vendor and Admin to vendor setup and profile creation. Checkout accepts Customer, Buyer and Admin. A vendor profile by itself cannot confer access.

Test both wrong-account paths, including a direct visit and a refresh. Customer sessions in the vendor app should reach the account switch page, and vendor sessions in the storefront should stop before shipping. Verify that denied API calls return 403 without creating a profile, store or order. Review any pre-existing partial onboarding records privately before changing data.

## 2. Configure each browser origin

### Portainer test stack

Set `STOREFRONT_URL` and `VENDOR_URL` to distinct, lowercase HTTPS origins in the stack settings. Omit paths, trailing slashes and default ports. Compose supplies the client settings at runtime, derives API CORS and routes server requests to the private API. Browser checkout uses the storefront origin. Keep `NEXT_PUBLIC_*` settings out of the image build. For a tunnel, configure [Access and both hostname routes](PORTAINER_DEPLOYMENT.md#optional-cloudflare-tunnel) before publishing the sites.

### Local development

In each client's `.env.local`, set `NEXT_PUBLIC_SITE_URL` to that app's origin and `NEXT_PUBLIC_API_URL` to the local API origin. Allow both clients in the API's CORS configuration.

### Supabase redirects for both environments

In Supabase Authentication → URL Configuration, set **Site URL** to the canonical storefront origin. Add the signup and recovery URLs for **both** apps. The table shows local defaults. For a hosted project, replace each local origin with the corresponding HTTPS origin and preserve the exact path and query. Keep developer origins out of unrelated shared projects.

| Client     | Signup and resend                     | Password recovery                                         |
| ---------- | ------------------------------------- | --------------------------------------------------------- |
| Storefront | `http://localhost:3001/auth/callback` | `http://localhost:3001/auth/confirm?next=/reset-password` |
| Vendor     | `http://localhost:3002/auth/callback` | `http://localhost:3002/auth/confirm?next=/reset-password` |

Keep the API origin on port 3000 out of the email flow. Check both signup and recovery templates use the provider-generated confirmation link and honor the requested redirect. Inspect any custom links that use a fixed Site URL. Existing emails retain their original destinations. Use a fresh link after a change. Never copy a one-time code or confirmation URL into a ticket. Redact callback query strings in proxy and application logs.

## 3. Deploy and verify

1. Configure the verifier before replacing the API. For an older Portainer template, follow the [one-time upgrade](PORTAINER_DEPLOYMENT.md#upgrade-an-existing-test-deployment) to install the template, four matching application images and runtime settings together. For later domain changes, update the routes, Supabase redirects, stack origins and any release probe origins. Recreate the affected containers with the same image digests and reload open tabs.
2. Plan for one fresh login in each app. Separate cookie names prevent the two local clients from overwriting each other's session or code verifier. Request new email links for any flows still in progress at upgrade.
3. With email confirmation enabled, register one customer and one vendor in the same browser. Verify each inbox page, correct app origin, refresh and role. The vendor should reach onboarding and be able to create a test store with a full business address. A customer must receive 403 on the vendor-only check. Test the immediate-session branch separately in an isolated environment.
4. Exercise resend, a different browser, an expired link and a repeated link. A resend can confirm the address without returning a usable authorization code. The app discards implicit fragments and directs the customer to sign in. A code exchange requires the original browser. After a failed recovery, request a fresh email there.
5. Test each reset from a signed-out browser, complete it within 15 minutes of exchange, and verify that only the new password works. Check the orders login return. No database edits or temporary API adapter should be necessary.
6. Record the version, roles, response status and final route without query strings. If verification fails, pause affected entry points until compatible API, clients and URL settings are restored together. Keep hosted release proof separate from local tests.

See Supabase's [JWT guide](https://supabase.com/docs/guides/auth/jwts), [redirect settings](https://supabase.com/docs/guides/auth/redirect-urls) and [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow).
