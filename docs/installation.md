# Installation

[Français](fr/installation.md)

## With Docker (recommended)

You need Docker with Compose v2.

```bash
git clone https://github.com/open-pokko/open-pokko.git && cd open-pokko
cp .env.example .env      # optional
docker compose up -d
```

On the first start, the container copies the code, installs the dependencies and builds (a few
minutes, follow along with `docker compose logs -f`), then Open-Pokko listens on http://localhost:3000.

- The data (SQLite database, encryption key) lives in the `pokko-data` volume, mounted on `/data`.
- The code and the builds live in the `pokko-app` volume.
- The container restarts on its own (`restart: unless-stopped`) and exposes a healthcheck.
- The server runs as the unprivileged `node` user.
- Only **committed** code is deployed: the container clones the `.git` folder.

Useful commands:

```bash
docker compose logs -f pokko     # logs (build, bots, errors)
docker compose ps                 # status and healthcheck
docker compose down               # stop (the data stays in the volumes)
```

### Web search

Compose also starts [SearXNG](https://docs.searxng.org/), a free search engine behind the Poks'
`web_search` tool. No API key, no published port. Its settings are in `searxng/settings.yml`.

On an existing installation: `git pull && docker compose up -d --build`.

### The Poks' house

**The house** (in the menu, for the admin) shows everything that runs around Open-Pokko, says whether it works, and what to do when it doesn't: the app, voice, notes, burrows, your computers and messaging.

It also installs voice ([Pokko Chirp](voice.md)) and notes ([Pokko Den](connectors.md#memory-pokko-den)) in one click. To allow it, put `COMPOSE_PROFILES=burrows` in `.env`, then `docker compose up -d`. Without it, the page gives you the commands to copy.

- Only an admin can install, stop or uninstall. Poks can't.
- No port is opened, and burrows can't see the voice or the notes: each has its own network (`voice`, `notes`), created by Compose. The one for the notes has no Internet access.
- Uninstalling doesn't delete your notes: they stay in their volume (`pokko-den-notes`). Install it again and your Poks find them.
- A Chirp or a Den you started yourself is recognized, and never modified.
- Whoever controls Docker controls the machine: protect your admin account well.

On an existing install, once, to create the two networks: `git pull && docker compose up -d`.

### Updating

**Automatically**: put `POKKO_AUTO_UPDATE=1` in `.env` and run `docker compose up -d`. Every 6 hours, if there is something new, it updates itself with no downtime (a failed update leaves the running version alone).

**From the app, with no downtime**: Settings → Instance → Updates → **Update**. The container runs
`git pull`, builds next to the live version, then switches over (details in
[the section below](#hosting-with-live-updates)).

If the repository is private, the container needs a read-only GitHub token
(Settings → Developer settings → Fine-grained tokens, “Contents: Read” permission):

```bash
echo "POKKO_GIT_TOKEN=github_pat_..." >> .env
docker compose up -d
```

**From the host** (with a short interruption): `git pull && docker compose restart`.

`docker compose up -d --build` is only needed when `web/Dockerfile`, `web/docker-entrypoint.sh` or
`docker-compose.yml` changed.

### Backing up

Back up the whole volume: without `secret.key` (or your `POKKO_SECRET` variable), the saved tokens
and API keys can't be read.

```bash
docker run --rm -v open-pokko_pokko-data:/data -v "$PWD":/backup busybox \
  tar czf /backup/pokko-data.tgz -C /data .
```

The volume name starts with the Compose project name (the folder): check it with
`docker volume ls`.

To restore:

```bash
docker compose down
docker run --rm -v open-pokko_pokko-data:/data -v "$PWD":/backup busybox \
  sh -c "rm -rf /data/* && tar xzf /backup/pokko-data.tgz -C /data"
docker compose up -d
```

## Exposing it on a network

By default, the port is only published on `127.0.0.1` of the host machine.

1. **Create the administrator account first**: the first account created becomes admin.
2. Put Open-Pokko behind an HTTPS reverse proxy. With Caddy, for example:

   ```
   pokko.example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

3. Or publish it directly on the network with `POKKO_BIND=0.0.0.0` in `.env` (not advised without HTTPS).

Sign-ups can be closed in Settings → Instance.

## Hosting with live updates

For a server that updates itself from the app with no downtime, start Open-Pokko with its supervisor,
from a git clone of the repository:

```bash
cd web
npm ci
PORT=3000 npm run serve       # POKKO_HOST=0.0.0.0 to listen on the network
# Windows, in PowerShell: $env:PORT=3000; npm run serve
```

The supervisor keeps the port open and passes requests on to the running Next server. In
**Settings → Instance → Updates**, an admin sees what's new in the repository and clicks **Update**:

1. `git pull --ff-only` on the tracked branch;
2. `npm ci`, only if `package.json` or `package-lock.json` changed;
3. `next build`, copied into `web/.releases/<commit>`: the live version isn't touched;
4. the new version starts next to it, with its Discord bots on standby;
5. the old one stops its bots, the new one takes over and receives every new request;
6. the old one stops once its answers in progress (AI streams) are finished.

If a step fails, the live version keeps running and the log is shown in the app.
The last two releases are kept in `web/.releases/`. The data stays in
`web/data/` (or `POKKO_DATA_DIR`). To start with the system, have systemd, pm2 or similar run
`npm run serve`.

Under Docker, this same supervisor is already running: there is nothing to start by hand.

## Without Docker

You need Node.js 22.19 or later (SQLite is built into Node).

```bash
cd web
npm ci
npm run build
npm start            # http://127.0.0.1:3000
```

For development: `npm run dev`. The data goes into `web/data/` (change it with
`POKKO_DATA_DIR`).

For a production server without Docker, the build also produces a standalone server:

```bash
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
HOSTNAME=127.0.0.1 PORT=3000 node .next/standalone/server.js
```

## Backups

Every day, Open-Pokko copies its database into `backups/`, next to it, and keeps the last 7 copies. The administrator can also make one and download it in **Settings → Data**. A deleted conversation therefore stays in those copies for a week.

These copies are on the same disk. To keep some elsewhere, connect a server (Connectors → Servers), then choose it in **Settings → Data → Also copy to a server**: every copy is sent there over SSH, into `~/open-pokko-backups/`, and the last 14 stay there. If the server is off, Open-Pokko tries again every hour. “With the encryption key” also sends `secret.key`: handy to get everything back, but whoever reads that folder can then read everything.

Without a server, download a copy now and then, along with the `secret.key` file (or the value of `POKKO_SECRET`). Without that key, the API keys and bot tokens can't be read.

To go back to a copy: stop Open-Pokko, delete `pokko.db-wal` and `pokko.db-shm` if they are there, replace `pokko.db` with the copy, check that `secret.key` is still next to it, then start again.
