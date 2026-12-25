# Backup and restore

Sika ships operator commands for complete PostgreSQL disaster recovery. These
commands use PostgreSQL 16 custom-format archives, validate every archive before
accepting it, and never overwrite a populated database.

The production Compose database is not published on a host port. Run the backup
job on a trusted host or container with private database access, or run
`pg_dump` inside the database container as shown below. Do not publish port 5432
just to take backups.

The database archive contains all ledger, workspace, authentication, and app
configuration records. Receipt and supporting-document bytes live in S3-compatible
object storage and must be backed up separately. The Settings **ZIP + files** export
is a useful portable copy of one workspace, but is not a database restore image.

## Requirements

- Node.js 24 and a checkout of the Sika release you are running, with `npm ci` run in
  it. See [Match the tools to your release](#match-the-tools-to-your-release)
- PostgreSQL 16 `pg_dump` and `pg_restore` available on `PATH`. Newer versions cannot
  restore into a PostgreSQL 16 server. If you have several installed, set
  `PG_DUMP_BIN` and `PG_RESTORE_BIN` to the version 16 programs
- `DATABASE_URL` set to the source database
- A destination outside the application host for retained copies

The dump command passes credentials through PostgreSQL environment variables, not
command-line arguments. Protect the archive as sensitive data: it includes account
and session records.

### Match the tools to your release

A fresh `git clone` holds unreleased work, while Compose runs the latest release. The
backup tools must come from the release you run: newer ones can restore a database to a
schema your release does not know, and your release's own tools then refuse to back it
up. With the published image running, go to your Sika checkout and switch it to the same
release:

```bash
version=$(docker compose -f docker-compose.prod.yml exec -T sika \
  node -p "require('./package.json').version")
git fetch --tags
git checkout "v$version"
npm ci
```

Repeat this after every update. If Sika is not running, use `run --rm --no-deps` in place
of `exec`. If you build Sika from source, check out the commit you deployed instead.

## Create and validate a backup

```bash
set -a; . ./.env.local; set +a
npm run backup:create -- --output backups/sika-$(date -u +%F).dump
```

The command writes to a temporary file, creates a PostgreSQL custom-format dump,
checks for the migration journal and every table of the Sika version that wrote the
database, reads the entire archive through `pg_restore`, and only then atomically moves
it to the requested path with owner-only file permissions. It refuses to replace an
existing file unless `--force` is supplied.

Validate any retained copy again without connecting to a database:

```bash
npm run backup:validate -- /secure/off-host/sika-2026-08-14.dump
```

When `BACKUP_REPORT_TOKEN` is configured, set the runtime `PUBLIC_URL` in the
backup job as well. A successful
`backup:create` reports to Sika only after validation passes. Failed or incomplete
archives are never reported as successful.

For production Compose, another option is to dump via the private database service
and then validate with the same validator (run from the repository; requires Node.js
and `pg_restore` on the backup host). Keep the dump outside the checkout so
it cannot be included in a Docker build context:

```bash
umask 077
backup_dir=$(mktemp -d "$HOME/sika-backup.XXXXXXXXXX")
archive="$backup_dir/sika.dump"
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U sika -d sika --format=custom --no-owner --no-privileges > "$archive" &&
  npm run backup:validate -- "$archive"
```

When upgrading from 1.0.0, take this dump while the old stack is still running and
leave out `-f docker-compose.prod.yml`. 1.0.0 has no backup commands, so check out the
release you are upgrading to and validate the dump with that. The commands accept
backups from 1.0.0 and later.

Keep and copy off-host only a successfully validated archive. If using backup
monitoring with this manual path, report success only after validation.

Schedule this command with the platform scheduler of your choice. Copy the completed
archive off-host, retain multiple generations, and periodically perform the restore
drill below. A backup that has never been restored is not proven disaster recovery.

## Restore drill or disaster recovery

Create a **new, empty** PostgreSQL database. Do not point the command at the current
Sika database. Set its URL in the restore-only variable, then type the target database
name as confirmation:

```bash
export RESTORE_DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/sika_restore'
npm run backup:restore -- /secure/off-host/sika-2026-08-14.dump --confirm sika_restore
```

The restore command:

1. validates the complete archive before connecting to the target;
2. confirms the typed database name matches the URL;
3. refuses any target containing non-system tables or sequences;
4. restores in one transaction with ownership and grants omitted;
5. applies any migrations the backup is missing, so a backup from an earlier release
   ends up on the schema of your checkout; and
6. runs Sika's schema verification against the restored database.

A backup that is damaged, incomplete, from another application, or from a newer Sika
version is refused, and the target stays empty. If a migration or the final check fails
after loading, the command says so: fix the cause, then restore into another new, empty
database.

To go back to an older Sika version, do not use this command, because it upgrades the
data. Load the backup into a new, empty database with PostgreSQL's own tool, then point
the older image at it:

```bash
pg_restore --dbname "$RESTORE_DATABASE_URL" --no-owner --no-privileges \
  --exit-on-error --single-transaction /secure/off-host/sika-2026-08-14.dump
```

With the bundled production Compose file, do it from your Sika checkout. This keeps the
newer database as `sika_newer` and puts the backup in its place:

```bash
docker compose -f docker-compose.prod.yml stop sika
docker compose -f docker-compose.prod.yml exec -T db psql -U sika -d postgres \
  -c 'ALTER DATABASE sika RENAME TO sika_newer' -c 'CREATE DATABASE sika'
docker compose -f docker-compose.prod.yml exec -T db pg_restore -U sika -d sika \
  --no-owner --no-privileges --exit-on-error --single-transaction \
  < /secure/off-host/sika-2026-08-14.dump
```

Then set `SIKA_IMAGE_TAG` in `.env` to the version that made the backup, such as
`1.3.0`, and run `docker compose -f docker-compose.prod.yml up -d`. Anything recorded
since the backup is only in `sika_newer`. An older image must not be started on a
database that a newer one has upgraded.

`backup:restore` has no destructive override. To replace an installation, restore into a new
database, verify the application and object-storage backup against it, then switch the
deployment's `DATABASE_URL` during a controlled maintenance window. Keep the old
database until that verification is complete.

## Object-storage recovery

Enable provider-side bucket versioning or scheduled bucket replication for the S3
bucket named by `S3_BUCKET`. Restore those objects with their original keys before
testing receipt downloads. Database restoration alone cannot recreate file bytes.

For an additional user-readable copy, download **Settings → Data resilience → ZIP +
files** for each workspace. Its `attachments.json` contains SHA-256 checksums that can
be checked independently after extraction.
