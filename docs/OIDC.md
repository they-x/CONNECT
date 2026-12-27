# Integrate an OpenID Connect client

Choose the final public origin before registering clients. In the example below, `CONNECT_URL=https://id.example.com`.

| Setting | Value |
| --- | --- |
| Issuer | `https://id.example.com/api/auth` |
| Discovery | `https://id.example.com/api/auth/.well-known/openid-configuration` |
| Root discovery alias | `https://id.example.com/.well-known/openid-configuration` |
| Standard scopes | `openid profile email`, plus `offline_access` for refresh tokens |
| Identity claims | `sub` for the user, `role` for CONNECT, `app_role` for the client application, `groups` for memberships |

Use your framework’s OIDC library. Load the advertised endpoints and signing keys from discovery. Check the issuer, audience, signature, expiry, state and nonce. Use the issuer and subject together as the account key. Keep secrets and refresh tokens out of URLs and browser bundles.

## Client types

- **Web** — Register exact HTTPS callbacks, use authorization code with PKCE and `client_secret_basic`. Keep the one-time secret in the application server’s secret store. See the [complete LAUNCH example](LAUNCH.md).
- **Public** — Use PKCE with a native callback such as a loopback URL or application scheme. Register the exact return address. A distributed native client cannot keep a shared secret.
- **Device** — Request a code at `/api/auth/device/code`. Show the returned verification URI and user code, or a QR code for `verification_uri_complete`. Poll the token endpoint following the server interval, at least five seconds apart. Respect slow-down, expiry and denial responses. Use `X-Device-Name` to identify the device to the user.

Access tokens normally last 15 minutes. Store the replacement refresh token returned after rotation. Device grants can outlive the browser session that approved them. Remove individual devices from **Appareils**. Time-limited QR sign-in is a separate, restricted session mechanism.

## Account and application permissions

Set `SIGNUP=invite` to restrict account creation. Access to each app is evaluated separately. Its policy can be `open`, `invite`, `request`, `admins` or `closed`. A group or explicit grant can carry an app role and an invitation can be time-limited. CONNECT administrators have special access except to closed apps. The client should use `app_role` to decide app privileges.

```sh
node server/dist/index.js list-clients
node server/dist/index.js policy example request
node server/dist/index.js grant member@example.org example user
node server/dist/index.js revoke member@example.org example
```

CONNECT checks access at authorization, device pairing, token issuance and refresh. An app with an independent session must also enforce revocation. Trusted services can receive signed events and refresh account data through the service API.

## Trusted service integrations

Register only trusted application servers in `SERVICE_APPS`. Each needs its own `SERVICE_TOKEN_<ID>` for `/api/service/*` and, optionally, an `EVENT_HOOK_<ID>` endpoint. Uppercase the ID and replace punctuation with underscores. Handle retries idempotently and verify event signatures. See [events](../server/src/events.ts) and [service routes](../server/src/service.ts). These privileges exceed those of an ordinary OIDC client.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Callback rejected | Scheme, host, port, path, trailing slash and the separately registered logout URL. |
| User signs in but cannot enter | App policy, grant expiry, group membership, verified email and 2FA requirements. |
| User can enter without admin rights | Grant `admin` on this app and sign in again to refresh claims. |
| Cookies or passkeys fail | Public origin, HTTPS, proxy configuration and relying-party domain. |
