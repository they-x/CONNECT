# Optional multi-app deployment

For CONNECT alone, use the [standalone Docker guide](../../docs/OPERATIONS.md). This installer is for operators who also have access to DISTRACT or ORGANIZE images or source checkouts.

Use a Linux host with Docker Compose, OpenSSL, Bash, DNS and inbound ports 80 and 443. Point `connect` and the selected app subdomains at the host. Caddy handles HTTPS. To build locally, place the selected application repositories next to CONNECT.

```sh
git clone https://github.com/they-x/CONNECT.git
cd CONNECT/deploy/compose
./install.sh --build
```

Use `./install.sh` without the flag to pull images if your registry account has access. Choose `distract`, `organize` or both. The script asks for the domain, administrator details and optional TMDB key. It generates service credentials and registers clients. Reuse the same directory for updates.

| Location | What to keep |
| --- | --- |
| `.env` | Domain names and enabled Compose profiles |
| `secrets/` | Per-app settings, service credentials and Caddy configuration |
| Named volumes | CONNECT database, enabled app data and Caddy state |

Back up settings and volumes together. See [CONNECT environment options](../connect.env.example) and [social channels](../../docs/CHANNELS.md).

```sh
docker compose ps
docker compose logs --tail 50 connect
docker compose exec connect node server/dist/index.js list-clients
```
