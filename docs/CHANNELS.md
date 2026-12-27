# Shared social channels

CONNECT can host shared friendships, requests, blocks, notifications, conversations, files, replies and reactions for trusted apps. Each channel has its own `DATA_DIR/channels/<key>/` directory with `social.db` and `chat-files`. Run `npm run build:server` before local development to generate the isolated engine from `server/channel`.

## Membership and trust

In **Administration → Canaux sociaux**, create a channel, select its permanent primary application and authorize other services. An app belongs to one channel at a time. Profiles may appear in multiple spaces. New access includes the profile’s channel history. Revocation applies to new requests and closes affected live connections.

Apps display the conversations. CONNECT checks membership in the main database. Only trusted, registered service apps can supply profiles or call the service API. A channel key is a routing identifier. Derive the user from the authenticated session on the app server, check the selected profile and keep service credentials there. CONNECT checks the app, channel and profile owner again.

ORGANIZE can use its dedicated confidential client under `/api/federation/organize`. The client acts for an authenticated subject and validated profile. It cannot create profiles or choose arbitrary channels. Unlink the client to remove that access.

## Server integration

Use `/api/service/social` with bearer authentication, `X-Social-Channel` and `X-Connect-User`. Get the account’s profiles with `GET /profiles` and require explicit selection when there are several. For profile operations add `X-Connect-Profile`. The primary app also supplies `X-Connect-Person` with base64url-encoded JSON containing `name`, `color` and `created`. A changed creation date prevents accidental profile ID reuse.

| Operation | Routes relative to the service prefix |
| --- | --- |
| Read | `GET /me`, `/friends`, `/chats`, `/notifications`, `/chats/<id>/messages` |
| Manage contacts | `POST /friends` with `handle`, `POST /friends/<id>/accept` |
| Chat | `POST /chats` with `members` and optional `title`, `POST /chats/<id>/messages` with body, files or reply target |
| Attach | Binary POST to `/chats/<id>/files`, up to 80 MiB |
| Events | WebSocket `/ws` with the same headers |

The primary service can read `/graph` and `/inventory`. On `POST /graph`, missing or reassigned profiles lose active connections and new private messages. Other participants may retain history. Include archived records in account deletion procedures. The compatibility API under `/api/me/social` requires a full user session.

## Migrating a channel

Back up both services, pause writes and dry-run the source application’s export. For DISTRACT, use its `deploy/export-social.py` exporter and an empty destination. Verify the ready marker, counts, checksums and mapping to CONNECT subjects. Import only into an unused channel directory.

Link applications, configure `CONNECT_SOCIAL_CHANNEL` in the consumer and test two profiles, private messages, attachments, notifications and reads from each app. Before reopening writes, rollback can restore the old configuration. After new writes, freeze both sides and reconcile messages first. Protect attachment backups and test recovery. Downloads can still buffer in memory.

Run `node --test server/social.test.mjs` after building. The fixture uses synthetic accounts and a mock access policy with real channel routes. Verify browser and third-party integrations separately.
