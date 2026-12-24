# Sika — Production Go-Live Checklist (Dokploy)

This is the exact command/order checklist for single-service Dockerfile deploys.

> Confirmed: no Convex data migration is required.

---

## 0) Preconditions

- Target release image or source commit is identified.
- Dokploy Postgres service is healthy and reachable.
- Dokploy app service env vars are configured.
- For upgrades, take and validate an off-host [backup](./BACKUP_AND_RESTORE.md).

---

## 1) Local preflight (required)

```bash
npm ci
npm run lint
npx tsc --noEmit
npm test
npm run build
```

---

## 2) Verify Dokploy env vars

Required:

```env
DATABASE_URL=postgresql://USER:PASSWORD@<db-host>:5432/sika
BETTER_AUTH_SECRET=<openssl rand -base64 32>
SIKA_SETUP_TOKEN=<openssl rand -hex 32>
PUBLIC_URL=https://your-domain.com
```

Recommended safety defaults:

```env
SKIP_DB_AUTO_MIGRATE=false
SKIP_DB_SCHEMA_CHECK=false
DB_MIGRATE_RETRIES=20
DB_MIGRATE_RETRY_DELAY_MS=2000
DB_SCHEMA_CHECK_RETRIES=20
DB_SCHEMA_CHECK_RETRY_DELAY_MS=2000
```

Configure [optional S3, AI/OCR, SMTP, and Web Push integrations](./SETUP.md#optional-integrations)
only if needed.

---

## 3) Deploy in Dokploy

1. Open Dokploy → app service.
2. Confirm runtime env vars, especially that `PUBLIC_URL` matches the HTTPS origin.
3. Click **Deploy / Redeploy**.

At startup, container runs automatically:
1. `auto-migrate` (applies migrations under a PostgreSQL advisory lock)
2. `db-check` (verifies schema)
3. starts Next.js server

---

## 4) Watch logs (required)

In Dokploy logs, confirm these lines appear in order:

- `[db-migrate] ... Running migrations...`
- `[db-migrate] ... Migrations complete.`
- `[db-check] ... Schema verification passed.`
- `✓ Ready`

If migration or verification fails, follow the
[production migration repair runbook](./MIGRATION_GUIDE.md#production-migration-repair).

---

## 5) Smoke test

```bash
APP_URL='https://<your-domain>'

curl -I "$APP_URL/"
curl -I "$APP_URL/api/auth/get-session"
curl -I "$APP_URL/api/analytics?period=month"
```

Manual checks:
- On a new instance, claim the first account with `SIKA_SETUP_TOKEN`.
- Confirm uninvited signup is rejected, an invited user can register, and sign in still works.
- Quick add transaction
- Create budget/category
- Reports page loads
- Receipt scan works (if OpenAI + S3 configured)

---

## 6) Rollback protocol

1. Check that the previous image is compatible with the current schema.
2. If it is not, load a known-good backup into a new database
   [without upgrading it](./BACKUP_AND_RESTORE.md#restore-drill-or-disaster-recovery)
   before redeploying that image; keep the existing database for investigation.
3. Re-run smoke tests.

---

## 7) Promote the release

Use the repository's pull request and tagged release workflow.
For a public release, verify that the GHCR package is public and that an
operator without GitHub credentials can run
`docker pull ghcr.io/tickideasintl/sika:latest`. If anonymous pulls are denied,
check the [GHCR package settings](https://github.com/orgs/tickideasintl/packages/container/sika/settings)
before advertising the production quick start.
