# Database Migration Guide

## Production migration repair

The container runs `drizzle-kit migrate` under a PostgreSQL advisory lock, then
runs `verify-db-schema.mjs` before starting Next.js. It does not automatically
push or regenerate the schema. A successful migration command alone is not
enough if the schema gate still reports missing tables, columns, or indexes.

1. **Stop the app, not Postgres.** Capture startup logs and note the exact image
   tag and reported SQL error or missing schema objects. In production Compose:
   `docker compose -f docker-compose.prod.yml logs --tail=200 sika`, then
   `docker compose -f docker-compose.prod.yml stop sika`. Stop all app replicas
   during repair so nothing attempts to migrate or write concurrently.
2. **Preserve the data.** Save a pre-repair snapshot or PostgreSQL dump and
   retain the last known-good validated [backup](./BACKUP_AND_RESTORE.md)
   separately. Restore the known-good backup to an isolated database to test
   recovery. Never delete the volume or the current database to fix startup.
3. **Diagnose on a copy.** Confirm the app points at the intended database, that
   the server is reachable, and that the migration role has the required DDL
   permissions. Compare the database's `drizzle.__drizzle_migrations` records
   and schema with the matching release's `db/migrations/` SQL and journal.
   For schema drift or a missing object in an already-recorded migration, test
   an explicit, reviewed repair on the copy or restore a known-good backup
   rather than rewriting journal rows. Never run `drizzle-kit push` against
   production or disable the schema gate as a workaround.
4. **Re-run the normal startup checks.** Once the underlying issue is resolved,
   validate the repair on the copy, then apply the reviewed repair in a
   maintenance window as needed. With the production app stopped, use the
   intended release image to run the same locked migration and schema gate:

   ```bash
   docker compose -f docker-compose.prod.yml run --rm --no-deps sika \
     sh -c 'node auto-migrate.mjs && node verify-db-schema.mjs'
   docker compose -f docker-compose.prod.yml up -d
   ```

   Start the app only after the first command exits successfully. On Dokploy
   or other platforms, use the same commands in the target image with its
   runtime database settings. If repair cannot be validated, keep the failing
   database intact and restore a known-good backup into a new database using a
   compatible app release.

Older installations that have not yet applied migration `0012` may encounter
its historical one-account check. That migration refuses to proceed when
multiple users already exist. Do not discard user or financial data to bypass
it; seek a reviewed upgrade plan. Current Sika uses invite-only multi-user auth.

## Migration History

> **Status: Complete** — The Convex → PostgreSQL cutover finished in February 2026.

## Summary

Sika went through two backend migrations:

1. **Supabase → Convex + Better Auth** (v0.5) — moved to Convex's real-time document database with Better Auth for authentication.
2. **Convex → PostgreSQL + Drizzle ORM** (v0.9) — moved to a self-hosted Postgres stack for full infrastructure control.

## Current Architecture (post-migration)

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16 (App Router) |
| Database | PostgreSQL 16 + Drizzle ORM |
| Auth | Better Auth (Postgres adapter) |
| File Storage | S3-compatible (MinIO / R2 / AWS S3) |
| AI/OCR | OpenAI Vision API |
| Deployment | Dokploy (Docker, self-hosted) |

## What Changed in the Postgres Cutover

- **Database**: Convex document store → PostgreSQL with Drizzle ORM schema and migrations.
- **Auth**: Better Auth Convex adapter → Better Auth Postgres/Drizzle adapter.
- **Data access**: Convex `useQuery`/`useMutation` hooks → Next.js API routes + fetch-based hooks.
- **File storage**: Convex file storage → S3-compatible object storage.
- **Scripts**: Removed `convex dev` / `convex deploy`; pure `next dev` / `next build` + `drizzle-kit` for migrations.
- **Dependencies**: Removed `convex`, `@convex-dev/better-auth`, `npm-run-all`.

## For New Contributors

You do not need to know anything about Convex. The app is a standard Next.js + Postgres application. See [SETUP.md](./SETUP.md) for getting started.
