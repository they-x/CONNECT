# Contributing to CONNECT

Open a [focused issue](https://github.com/they-x/CONNECT/issues/new/choose) to discuss a change. For vulnerabilities use [private reporting](SECURITY.md). Follow the [community guidelines](CODE_OF_CONDUCT.md).

## Build and test

Use Node.js 22.23 or later in the 22.x line and npm. Work from the repository root with a disposable data directory. Keep the root lockfile in sync.

```sh
npm ci
npm run check
npx tsc -p socle/tsconfig.json
npm run build
npm test
```

The build produces the web assets, server bundle and isolated channel module. The tests cover invitations, clients sharing access and social channel isolation. They use fictional accounts and temporary databases. Exercise browser consent, device flows and passkeys separately when changing those paths.

For live development, build once and run `npm run dev:server` and `npm run dev:web` in separate terminals. Vite proxies API requests. Use the [local quickstart](README.md#run-locally) to test the bundled server. See the [shared UI guide](socle/GUIDE.md) for changes that affect other apps.

## Pull requests

Branch from `master`. Explain the problem, how to reproduce it, the checks you ran and any upgrade implications. Include a regression test for behavior changes. For permissions, cover both allowed and denied access. For UI work, include screenshots with fictional data and check narrow screens.

Keep database files, secrets, cookies, invitation links, production addresses and personal information out of Git and public reports. Contributions are licensed under [MIT](LICENSE).
