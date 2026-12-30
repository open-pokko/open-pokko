# Configuration

[Français](fr/configuration.md)

Almost everything is set in the application (Settings). Environment variables are only for
deployment. With Docker, put them in `.env` at the root (template: `.env.example`).

## Environment variables

| Variable | What it does | Default |
|---|---|---|
| `POKKO_BIND` | Host address the port is published on (Docker) | `127.0.0.1` |
| `POKKO_PORT` | Host port (Docker) | `3000` |
| `POKKO_SECRET` | Encryption key for bot tokens and API keys | generated in `secret.key` |
| `POKKO_DATA_DIR` | Folder of the SQLite database and the key | `/data` (Docker), `./data` otherwise |
| `POKKO_PUBLIC_URL` | Public address, for the preview of shared links (Discord, Telegram, X…) | address of the request (`Host`, `X-Forwarded-Host/Proto`) |
| `POKKO_SHARE_URL` | Public address of your instance, for [mini-app share links](mini-apps.md#share-one-with-a-link), if it is already on the Internet | Tailscale Funnel, port 8443 |
| `COMPOSE_PROFILES` | `tailscale`: starts the [Tailscale](connectors.md#tailscale) container. `burrows`: allows one-click install of [desktops](computer.md), voice and notes. Several: separated by commas (Docker) | empty |
| `POKKO_TAILSCALE_SOCKET` | Tailscale socket | `/var/run/tailscale/tailscaled.sock`; on Windows, the `tailscale` command |
| `POKKO_TAILSCALE_PROXY` | Tailscale HTTP proxy; when given, the app can also sign in to it and leave it | set by Docker |
| `POKKO_APPS_URL` | Address of another [mini-app catalog](mini-apps.md#another-catalog) (its `catalog.json`) | the one of Open-Pokko |
| `POKKO_APPS_KEY` | Public key of that catalog | none |
| `POKKO_TELEGRAM_API` | Your own Telegram API server | `https://api.telegram.org` |
| `TZ` | Time zone of the dates given to the agents | `Europe/Paris` |
| `POKKO_COMMIT` | Version shown in Settings (Docker build argument) | git commit, or `docker` |

### `POKKO_SECRET`

- Empty: a random key is created on the first start in the data folder (`secret.key`).
- Set: it is used as is (generate it with `openssl rand -hex 32`).
- **Don't change it** on an existing instance: the secrets already saved could no longer be read,
  and you would have to enter tokens and API keys again.

## Settings in the application

| Setting | Where | Who |
|---|---|---|
| Instance name, sign-ups open or not | Settings → Instance | admin |
| AI providers (URL, key, default model, backup order, rate limits) | Settings → AI providers | admin |
| Theme (light, dark, system), language | Settings → Appearance | everyone |
| Agents, Telegram and Discord bots | Settings → Poks | everyone |
| Token usage | Settings → Activity | everyone |
| Data export, clearing the history | Settings → Data | everyone |

## Data

Everything is in the data folder:

| File | Contents |
|---|---|
| `pokko.db` | accounts, sessions, agents, activity, approvals, providers (SQLite) |
| `pokko.db-wal`, `pokko.db-shm` | the latest writes, while Open-Pokko runs. They go away when it stops: never copy `pokko.db` without them |
| `secret.key` | encryption key, if `POKKO_SECRET` isn't set |

Passwords are hashed (scrypt). Bot tokens and API keys are encrypted with AES-256-GCM using the key
above. Sessions are `httpOnly`, `SameSite=Strict` cookies.

## Users, admins and badges

The first account created is admin. In **Settings → Users**, an admin sees every account
(Poks, last activity); a right click on an account (or the ⋯ button, or the Menu key) opens:

- **Make admin / Remove admin**: you can't remove your own role, nor the last admin;
- **Change the password**: type one or generate it, then pass it on; the account is signed out
  everywhere. Your own is changed in **Settings → Profile**, like any member's;
- **Badges awarded**: VIP, Beta tester, Bug hunter, Supporter, OG, Artist, Legend, Sage;
- **Copy the email**.

Badges appear next to the name (settings, My account). My account shows the full collection, with
missing badges greyed out. Besides the **Admin** badge, some are earned automatically:

| Badge | Condition |
|---|---|
| Founder | first account of the instance |
| Pioneer | among the first ten accounts |
| Builder / Squad | 3 Poks or more / 5 Poks or more |
| Conductor | a Leader Pok in the team |
| Discordian / Messenger | a Pok on Discord / on Telegram |
| Chatterbox | more than 100 messages sent |
| Night owl | a message between midnight and 5 am |
| Power plant | more than a million tokens used |
| Veteran | account older than 90 days |

The definitions are in `web/lib/badges.ts` (24×24 SVG glyphs); the Admin picture is
`web/public/badges/staff.png`.

## Language

Open-Pokko speaks English and French: the interface, notifications, bots, the Shop and what the server answers. It starts in your browser's language, then you can change it in Settings → Appearance. Poks answer in the language of your message.

To add a language: copy `web/lib/i18n/en.ts` (the interface) and `web/lib/i18n/en-server.ts` (the sentences written by the server). The key is the French text, the value its translation. Translate the values, then declare the language in `LANGUAGES` and `LOADERS` in `web/lib/i18n.ts`, and in `BOOKS` in `web/lib/server/lang.ts`. A text without a translation stays in French.
