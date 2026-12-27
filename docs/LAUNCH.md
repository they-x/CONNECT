# Use CONNECT for LAUNCH panel sign-in

This connects the **administration panel**. It does not sign players into Minecraft. Start with a working [LAUNCH installation](https://github.com/they-x/LAUNCH#install-on-linux), a permanent HTTPS origin for each service, a CONNECT administrator and a known working local LAUNCH administrator.

## 1. Register the client in CONNECT

Replace the hostnames and administrator email. Run commands with CONNECT’s production configuration and data directory. With the standalone Docker example, prefix each command with `docker exec -it connect`.

```sh
node server/dist/index.js create-client LAUNCH web \
  https://panel.example.com/api/auth/callback \
  --id launch --uri https://panel.example.com \
  --logout 'https://panel.example.com/login?out=1' --mode invite
node server/dist/index.js grant admin@example.org launch admin
```

Save the client secret when prompted. The `admin` grant applies to LAUNCH. A global administrator who can enter the app still needs the correct app role to manage the panel.

## 2. Configure LAUNCH

Back up the panel’s `.env` privately. Set these values there, replacing the placeholder with the generated web client secret.

```dotenv
PANEL_URL=https://panel.example.com
CONNECT_URL=https://id.example.com
CONNECT_CLIENT_ID=launch
CONNECT_CLIENT_SECRET=<generated web client secret>
```

Use the **base origin** for `CONNECT_URL`. LAUNCH appends `/api/auth` for discovery. Recreate the API from the installed LAUNCH checkout, then restart its proxy.

```sh
docker compose up -d --no-deps --force-recreate api
docker compose restart nginx
```

## 3. Verify access before inviting the team

Use a fresh browser session. Sign in, open the team settings and sign out. Confirm the redirect returns to the panel. Grant an ordinary test user access, check their read-only view, then assign pack permissions as needed. Verify an uninvited regular account cannot enter.

**Recovery** — While CONNECT is enabled the panel refuses local sign-in. If the integration fails, restore the previous local configuration or clear `CONNECT_URL`, recreate the API and restart nginx. Sign in with the pre-existing local administrator. Keep local recovery credentials private and test recovery before depending on it.
