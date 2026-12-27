# Self-host CONNECT

Run one instance with a persistent SQLite data directory. Choose a stable HTTPS domain before issuing tokens or enrolling passkeys. Changing it changes the issuer and can invalidate access to existing passkeys.

## Standalone Docker installation

From a clean checkout, build the image and bind its HTTP port to loopback. Replace the sample administrator email and domain. The first run generates the authentication secret on the persistent volume.

```sh
docker build --build-arg BUILD_REVISION="$(git rev-parse --short=12 HEAD)" -t connect:local .
docker run -d --name connect --restart unless-stopped \
  -p 127.0.0.1:3100:3100 -v connect-data:/data \
  -e CONNECT_URL=https://id.example.com -e SIGNUP=invite connect:local
curl -fsS http://127.0.0.1:3100/api/health
docker exec -it connect node server/dist/index.js create-user admin@example.org "Admin" --admin
```

Wait for the health check to succeed. Complete administrator setup before opening public access. Put an HTTPS reverse proxy in front of port 3100. Preserve the request host, forward the client IP and scheme, and enable WebSocket upgrades for messaging. Set `TRUST_PROXY` only for your own proxy addresses. Verify discovery over the public domain.

For extra settings, add a restricted `--env-file` outside the checkout when creating the container. See [the configuration reference](../deploy/connect.env.example). Avoid secrets in shell history. Keep `ALLOW_HTTP_REDIRECT_HOSTS` empty on public installations. Configure mail for recovery, address verification and email codes. Test a regular account before enforcing mail-based policies.

## Backups and upgrades

1. Preserve configuration and the full `/data` volume, including `connect.db`, `auth.secret` and optional channel data. If you supply `AUTH_SECRET` externally, keep that value with the protected backup. Loss of the secret can make second-factor data unreadable.
2. For a cold backup, stop writes and stop the container before copying the volume. If using a live SQLite backup, use its backup API and account for channel files. Keep encrypted copies away from the server.
3. Test recovery in isolation against a separate volume. Verify the app list, account access, discovery and channel attachments without sending production webhooks.
4. For an upgrade, retain the previous image and backup. Recreate the container with the new image, same volume, origin and environment. Verify health, login and token refresh. A rollback after a schema change may require restoring the matching data snapshot.

## Administrative commands

Run the CLI in the same environment as the server. With Docker, prefix commands with `docker exec -it connect`. The password prompt hides input. Invitation links and client secrets are sensitive.

```sh
node server/dist/index.js create-user member@example.org "Member"
node server/dist/index.js set-password member@example.org
node server/dist/index.js set-role member@example.org user
node server/dist/index.js invite --app example --uses 1
node server/dist/index.js list-clients
```

Use [app grants](OIDC.md) to manage app privileges separately. `attach-client` lets a desktop client use the same access policy as its web app. Use `rename-client` only before issuing tokens.

## Migrating from DISTRACT

Use a protected SQLite backup on an isolated instance. The `import-distract` command can import account IDs, password hashes and linked accounts. Its optional `--secret-file` input is needed for transferring two-factor data. Keep inputs private and delete temporary copies after verification. Passkeys remain tied to their relying party and require re-enrollment. Plan a cutover for subsequent password changes. See [the importer](../server/src/importDistract.ts) and [shared channels](CHANNELS.md).
