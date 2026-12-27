# Shared interface kit

CONNECT maintains the common UI for applications in the they-x suite. See the [design and integration guide](GUIDE.md). Applications carry verified copies so the kit can evolve independently of their releases.

| Source | Purpose |
| --- | --- |
| `web/tokens.css`, `web/theme.css`, `web/fonts.css`, `web/fonts/` | Layout, colors, motion, Tailwind theme and locally served OFL fonts |
| `web/ui.tsx` | Buttons, headers, badges, surfaces and feedback |
| `web/apps.ts`, `web/SuiteMenu.tsx`, `web/brand/` | App registry, symbols and launcher |
| `web/nav/`, `web/menu/`, `web/SearchFrame.tsx`, `web/keys.ts`, `web/overlay.ts` | Navigation, account panel, menus, search, shortcuts and back behavior |
| `web/types.ts`, `web/chat/` | Social channel contracts, messaging and attachments |
| `slint/suite.slint` | Desktop tokens, typography, symbols and profile colors |
| `sync.mjs`, `check.mjs` | Copy and integrity checks |

From the CONNECT checkout, type-check the kit before syncing. Sync replaces the target’s managed files. Start with a clean target checkout and review the diff.

```sh
npx tsc -p socle/tsconfig.json
node socle/sync.mjs ../LAUNCH/frontend
cd ../LAUNCH/frontend
node src/socle/check.mjs
```

For a desktop consumer, use `node socle/sync.mjs ../ORGANIZE --slint` from CONNECT. The kit version is in [VERSION](VERSION).
