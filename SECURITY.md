# Security Policy

Sika handles personal financial records, so security reports are taken seriously.

## Reporting a vulnerability

**Do not open a public issue for security problems.**

Report privately through either channel:

1. [GitHub private vulnerability reporting](https://github.com/tickideasintl/sika/security/advisories/new) (preferred)
2. Email <developer@tickideas.org>

Please include the affected version or commit, reproduction steps, and the impact
you believe it has. A proof of concept helps but is not required.

You can expect an acknowledgement within 72 hours and a status update within
7 days. If a fix is warranted, we will coordinate a disclosure timeline with you
and credit you in the advisory unless you prefer otherwise.

## Supported versions

Fixes land on `main` and ship in the next tagged release. Only the latest release
is supported. Self-hosters should track tagged releases rather than pinning to an
old image.

## Notes for self-hosters

Sika is self-hosted, so the security of your deployment is largely in your hands:

- **Set a strong `BETTER_AUTH_SECRET`.** Generate it with `openssl rand -base64 32`.
  Never reuse the placeholder from `.env.example`.
- **Do not expose Postgres publicly.** Use `docker-compose.prod.yml`, which
  does not publish any database port and requires a database password.
- **Protect setup and invitation tokens.** Bootstrap generates a
  `SIKA_SETUP_TOKEN` to claim the first account. Additional users need a
  workspace owner's invitation. Share links privately; never put the setup
  token in a URL or log the `x-sika-setup-token` header.
- **Serve over HTTPS** and set runtime `PUBLIC_URL` to the public HTTPS origin,
  so auth uses the correct origin and secure cookies.
- **Keep the container updated.** Dependency advisories are checked in CI, but
  that only helps if you pull new images.
- **Back up your database.** Sika does not create backups. If backup monitoring
  is enabled, keep `BACKUP_REPORT_TOKEN` secret and report only after archive
  validation succeeds.

## Third-party services

Receipt scanning, file storage, SMTP and Web Push are optional. If enabled, data is
sent to those providers under their terms:

- The configured AI provider receives receipt images you choose to scan.
- The configured S3-compatible bucket stores uploaded receipt files.
- The configured SMTP server receives reminder emails and password reset links; browser push uses
  the push service associated with the user's browser.

Leave these integrations unconfigured to keep data local.
