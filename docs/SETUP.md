# Sika Setup Guide

## Quick Start (Prebuilt Docker Image)

Install Docker, Docker Compose v2, and OpenSSL; Node.js is not required.

```bash
git clone https://github.com/tickideasintl/sika.git
cd sika
./scripts/bootstrap.sh --public-url https://sika.example.com
docker compose -f docker-compose.prod.yml up -d
```

Omit `--public-url` for local use at `http://localhost:3000`. For public use,
set up a TLS reverse proxy to Sika on `127.0.0.1:3000` and set `PUBLIC_URL`
to the exact HTTPS origin. If the proxy is on another host, set
`SIKA_BIND_ADDRESS` to the interface the proxy can reach and restrict access
to port 3000 to the proxy. Postgres has no host port and persists in the
`pgdata` named volume.

Bootstrap writes only `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`,
`SIKA_SETUP_TOKEN`, and `PUBLIC_URL`. Compose sets the internal database URL.
Keep `.env` private and never regenerate it during an upgrade. Sign up with the
setup token to claim the first account. Subsequent accounts require an invitation
from a workspace owner (**Settings → Workspace members**).

### Updating an existing install

[Back up the database](./BACKUP_AND_RESTORE.md) and any stored objects before
updating. Keep the same Compose project name (normally derived from the directory name) so
`docker-compose.prod.yml` reuses the existing `pgdata` volume. If switching from
the source-build Compose file, preserve the existing database password and auth
secret, set `SIKA_SETUP_TOKEN` if missing, rename the site URL variable to
`PUBLIC_URL`, and stop the old stack without removing volumes. The bundled
production stack expects an existing `sika` database and user; for external
databases, keep using a custom deployment with that `DATABASE_URL`.

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

Optionally pin a published GHCR tag with `SIKA_IMAGE_TAG` in `.env`. If yours is
pinned, change it to the new version before you pull. Check the
startup logs for migrations and schema verification. See
[migration repair](./MIGRATION_GUIDE.md#production-migration-repair) if startup
is blocked.

If GHCR denies the pull, check that the requested tag has been published and
is public. Until it is available, use the source-build `docker-compose.yml`
for local evaluation or [deploy the Dockerfile in Dokploy](#dokploy-deployment).

### Optional integrations

- **S3/MinIO:** Set the endpoint, bucket, region and access credentials only if
  you want receipt images or supporting files stored. Receipt scanning works
  without it, but the image is not kept.
- **AI/OCR:** Set `OPENAI_API_KEY` for OpenAI, or configure an OpenAI-compatible
  provider in Settings, with its key if it needs one. Receipt scanning is optional.
- **SMTP:** Set `SMTP_URL` and `SMTP_FROM` for reminder emails and for password
  reset links on the sign-in page. SMTP is not required for registration or
  workspace invitations. Without it, [reset passwords from the server](#reset-a-forgotten-password).
- **Web Push:** Generate a VAPID pair with `npx web-push generate-vapid-keys --json`,
  then set the keys and contact subject. For either reminder channel, configure
  `NOTIFICATION_DISPATCH_TOKEN` and [schedule the dispatcher](../README.md#optional-integrations).

See [`.env.example`](../.env.example) for the optional variable names.

### Reset a forgotten password

Anyone who is signed in can change their own password in **Settings → Password**.
If SMTP is configured, someone who is locked out can choose **Forgot your password?**
on the sign-in page.

Without SMTP, the person hosting the server resets it. From the folder that holds
the Compose file, run this with the account's email address:

```bash
docker compose -f docker-compose.prod.yml exec sika node reset-password.mjs you@example.com
```

The command prints a temporary password, signs that account out on every device,
and cancels any reset links already emailed. Financial records are not touched.
Share the temporary password privately, then choose a new one in
**Settings → Password**.

For Dokploy or another container platform, open a terminal in the running Sika
container and run `node reset-password.mjs you@example.com`. From a source
checkout, set `DATABASE_URL` and run `npm run password:reset -- you@example.com`.

## Quick Start (Local Development)

### 1. Install Dependencies

```bash
npm install
```

### 2. Provision a PostgreSQL Database

Use any Postgres 16+ instance — local, Neon, Supabase, or Docker:

```bash
# Docker one-liner for local dev
docker run -d --name sika-db \
  -e POSTGRES_USER=sika \
  -e POSTGRES_PASSWORD=localdev \
  -e POSTGRES_DB=sika \
  -p 5432:5432 postgres:16-alpine
```

### 3. Configure Environment Variables

```bash
cp .env.example .env.local
```

Edit `.env.local`:

```env
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/sika
BETTER_AUTH_SECRET=<run: openssl rand -base64 32>
SIKA_SETUP_TOKEN=<run: openssl rand -hex 32>
PUBLIC_URL=http://localhost:3000
```

Keep `SIKA_SETUP_TOKEN` server-only. Do not put it in a URL, browser storage, or a
`NEXT_PUBLIC_*` variable, and redact the `x-sika-setup-token` header in any proxy or
request-logging configuration.

### 4. Run Database Migrations

```bash
npm run db:migrate
```

### 5. Start the Dev Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Dokploy Deployment

Sika is designed for self-hosted deployment via [Dokploy](https://dokploy.com).

### Architecture

```
┌─────────────────────┐     ┌──────────────┐     ┌──────────────┐
│  Next.js Container  │────▶│  PostgreSQL   │     │  S3 / MinIO  │
│  (App + API routes) │     │  (persistent) │     │  (receipts)  │
└─────────────────────┘     └──────────────┘     └──────────────┘
```

All components run on a single Dokploy server. No external SaaS dependencies required (except OpenAI for receipt scanning).

### Step 1: Create Services in Dokploy

1. **PostgreSQL service** — use Dokploy's built-in Postgres template.
   - Set `POSTGRES_DB=sika`
   - Note the internal connection string (e.g., `postgresql://postgres:pw@sika-db:5432/sika`).

2. **(Optional) MinIO service** — for receipt image storage.
   - Create a bucket named `sika-receipts`.

3. **Application service** — use a published GHCR image or build `Dockerfile` from Git.
   - Container port: `3000`

### Step 2: Set Environment Variables

In the application service → Environment:

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | Postgres connection string |
| `BETTER_AUTH_SECRET` | Yes | `openssl rand -base64 32` |
| `SIKA_SETUP_TOKEN` | Yes | First-account setup secret, `openssl rand -hex 32` |
| `PUBLIC_URL` | Yes | Your public HTTPS origin; runtime only |

Optional integrations and startup tuning:

| Variable | Required | Description |
|----------|----------|-------------|
| `WEB_PUSH_VAPID_PUBLIC_KEY` | No | VAPID public key for browser reminders |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | No | VAPID private key (keep secret) |
| `WEB_PUSH_VAPID_SUBJECT` | No | Operator contact URI, e.g. `mailto:admin@example.com` |
| `NOTIFICATION_DISPATCH_TOKEN` | No | Bearer token protecting `/api/notifications/dispatch` |
| `BACKUP_REPORT_TOKEN` | No | Bearer token for a validated backup job to report success |
| `SMTP_URL` | No | SMTP connection URL; URL-encode credentials |
| `SMTP_FROM` | No | Sender mailbox, e.g. `Sika <sika@example.com>` |
| `OPENAI_API_KEY` | No | For AI receipt scanning |
| `S3_ENDPOINT` | No | S3/MinIO endpoint |
| `S3_BUCKET` | No | Bucket name |
| `S3_REGION` | No | Bucket region |
| `S3_ACCESS_KEY_ID` | No | S3 access key |
| `S3_SECRET_ACCESS_KEY` | No | S3 secret key |
| `S3_PUBLIC_URL` | No | Public CDN/URL prefix |
| `SKIP_DB_AUTO_MIGRATE` | No | Keep `false` in production (enable auto migration) |
| `DB_MIGRATE_RETRIES` | No | DB connection retries for auto-migrate (default 20) |
| `DB_MIGRATE_RETRY_DELAY_MS` | No | Delay between migrate retries in ms (default 2000) |
| `SKIP_DB_SCHEMA_CHECK` | No | Keep `false` in production (enable startup schema gate) |
| `DB_SCHEMA_CHECK_RETRIES` | No | DB readiness retries for schema check (default 20) |
| `DB_SCHEMA_CHECK_RETRY_DELAY_MS` | No | Delay between retries in ms (default 2000) |

Backup monitoring is opt-in and does not replace a backup job. After an external
job creates and validates an archive, it should send `POST` to
`$PUBLIC_URL/api/backup-status/report` with
`Authorization: Bearer $BACKUP_REPORT_TOKEN`. The Settings page then shows the
last reported success. Never call the endpoint before archive validation succeeds.
When monitoring is configured, Sika alerts through the default workspace after
48 hours without a reported success.

Use Sika's validated PostgreSQL commands to create, inspect, and restore database
archives. The full procedure and separate object-storage requirement are documented
in [Backup and restore](./BACKUP_AND_RESTORE.md).

### Step 3: Automatic Migration + Schema Gate (Enabled)

For single-service Dockerfile deploys, the container now performs startup steps
in this order:

1. `node auto-migrate.mjs` (applies pending Drizzle migrations)
2. `node verify-db-schema.mjs` (ensures required tables/columns exist)
3. `node server.js` (starts app)

So you do **not** need to run migrations manually before each deploy.

Recommended production settings:

```env
SKIP_DB_AUTO_MIGRATE=false
SKIP_DB_SCHEMA_CHECK=false
```

If DB connectivity is unavailable, startup fails fast and container restarts
until the database is reachable.

If migrations or schema verification fail, follow the
[production migration repair runbook](./MIGRATION_GUIDE.md#production-migration-repair).

### Step 4: Deploy

Click **Deploy** in Dokploy. Monitor build logs. Once complete, access via your configured domain.

### Step 5: Domain & SSL

1. Go to **Domains** tab in Dokploy.
2. Add your custom domain.
3. Enable HTTPS (Let's Encrypt auto-provisions).
4. Container port: `3000`.

### Production Runbook

For exact production command order, use:
- [docs/PROD_GO_LIVE_CHECKLIST.md](./PROD_GO_LIVE_CHECKLIST.md)

---

## Testing the Setup

1. Claim the first account with `SIKA_SETUP_TOKEN`, then verify that a second
   account can register with a workspace invitation but not without one.
2. Add a transaction and confirm it appears in the dashboard.
3. If configured, upload a receipt and verify AI scanning works.
4. Check the analytics dashboard and export a CSV report.

## Troubleshooting

### Database connection errors
- Verify `DATABASE_URL` is correct and the Postgres service is running.
- Ensure the database exists (`CREATE DATABASE sika;`).

### Auth errors
- Ensure `PUBLIC_URL` matches your actual domain (including protocol).
- Verify `BETTER_AUTH_SECRET` is unchanged from the existing deployment.
- On an empty database, ensure `SIKA_SETUP_TOKEN` is configured and matches the token entered on the setup page.
- If someone has forgotten their password, [reset it](#reset-a-forgotten-password).

### Receipt scan says the image was not kept
- If it says no image storage is set up, set all four of `S3_ENDPOINT`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
- If it says the upload failed, check the server log for `Receipt image upload failed`.
- Verify S3 credentials and bucket exist.
- Check that the bucket policy allows PutObject.

### Receipt scan cannot reach Ollama
- Set `SIKA_ALLOW_PRIVATE_AI_ENDPOINTS=true` and restart Sika (with Compose, run
  `up -d` again). It lets any signed-in user point the server at internal hosts, so
  use it only on trusted installs.
- In Docker, the default `http://localhost:11434/v1` is Sika's own container. Run
  Ollama as a container on the same Compose network and enter
  `http://ollama:11434/v1` in Settings, using that container's name.
- If Ollama runs on the Docker host instead, enter the host's network address. Ollama
  must listen on it (`OLLAMA_HOST`), not only on `127.0.0.1`; keep that port off
  untrusted networks because Ollama has no login.

### Build fails
- Ensure `next.config.js` has `output: "standalone"`.

## Useful Commands

```bash
npm run dev          # Start dev server
npm run build        # Production build
npm run start        # Start production server
npm run lint         # Run ESLint
npm run db:generate  # Generate migrations from schema changes
npm run db:migrate   # Apply pending migrations
npm run db:studio    # Open Drizzle Studio
```
