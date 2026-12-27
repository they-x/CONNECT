<div align="center">
  <img src="docs/brand/banner.svg" alt="CONNECT." width="100%">
  <p><strong>Self-hosted single sign-on with access rules for each app.</strong></p>
  <a href="https://github.com/they-x/CONNECT/actions/workflows/build.yml"><img alt="Build and test" src="https://github.com/they-x/CONNECT/actions/workflows/build.yml/badge.svg?branch=master"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-24272c"></a>
  <a href="#run-locally"><img alt="Node.js 22" src="https://img.shields.io/badge/Node.js-22-24272c"></a>
  <p><a href="#run-locally"><strong>Quickstart</strong></a> · <a href="docs/OPERATIONS.md">Self-host</a> · <a href="docs/OIDC.md">Connect an app</a> · <a href="docs/LAUNCH.md">LAUNCH setup</a> · <a href="CONTRIBUTING.md">Contribute</a></p>
</div>

A moderator can publish a modpack in [LAUNCH](https://github.com/they-x/LAUNCH), request access to another app and stay out of identity administration. All three decisions use the same account.

CONNECT is an OpenID Connect provider built with Fastify, Better Auth and SQLite. It serves the sign-in flow, account settings and administration UI from one Node.js service. The UI and interactive prompts currently use French. This guide uses the CLI so you can follow along in English.

## What you can configure

| Need | In CONNECT |
| --- | --- |
| Sign in across apps | Authorization code with PKCE, native clients and device codes for screens with limited input. |
| Control access | Open, invite-only, approval-based, admins-only or closed policies. Add groups, expiration, verified email and two-factor requirements. |
| Separate roles | The `role` claim describes the account in CONNECT. The `app_role` claim describes its privileges in the requesting app. |
| Protect accounts | Passkeys, passwords, TOTP, recovery codes and optional email codes. Link existing accounts to Google or Discord. |
| Manage devices | Review sessions, revoke a client or lend restricted access via a time-limited QR sign-in. |

## Run locally

Use Node.js 22.23 or newer in the 22.x line, npm and Git. If a prebuilt SQLite module is unavailable, install Python 3, Make and a C++ compiler. These commands start a local, invitation-only instance.

```sh
git clone https://github.com/they-x/CONNECT.git
cd CONNECT
npm ci
npm run build
export SIGNUP=invite
node server/dist/index.js create-user admin@example.org "Local Admin" --admin
node server/dist/index.js
```

Choose a password when prompted. Open [localhost:3100](http://localhost:3100) and sign in. The default `data/` directory stores the database and generated `auth.secret`. Keep both private. In another terminal, check the service and discovery document.

```sh
curl -fsS http://localhost:3100/api/health
curl -fsS http://localhost:3100/api/auth/.well-known/openid-configuration
```

Expect `ok: true` in the health response and `http://localhost:3100/api/auth` as the issuer. For an internet-facing installation, set the permanent HTTPS origin **before** enrolling passkeys. [Deploy with Docker](docs/OPERATIONS.md).

## Register a web app

From the same checkout and environment, substitute the full callback URL your application expects.

```sh
node server/dist/index.js create-client "Example app" web \
  https://app.example.org/auth/callback --id example --mode invite
node server/dist/index.js grant admin@example.org example admin
```

Store the client secret shown once in the app’s server-side configuration. Set the issuer to `<CONNECT_URL>/api/auth` and request `openid profile email`. The app uses the authorization code flow with PKCE and authenticates at the token endpoint using `client_secret_basic`.

[Integrate web, native and device clients](docs/OIDC.md) · [Set up LAUNCH sign-in](docs/LAUNCH.md) · [Review access policy code](server/src/access.ts)

## Repository map

| Path | Contents |
| --- | --- |
| [server/src](server/src) | Authentication, app policies, devices, invitations, CLI and audit events |
| [web](web) | React, Vite and Tailwind account and administration pages |
| [socle](socle) | Shared UI kit for they-x applications |
| [server/channel](server/channel) | Optional [shared messaging](docs/CHANNELS.md) for trusted applications |
| [deploy](deploy) | [Configuration reference](deploy/connect.env.example) and [multi-app Compose setup](deploy/compose/README.md) |

[Testing and contributions](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md) · [MIT license](LICENSE) · [Font licenses](socle/web/fonts)
