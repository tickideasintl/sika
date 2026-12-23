#!/bin/sh
set -eu

usage() {
    printf 'Usage: %s [--public-url http(s)://host[:port]] [--force]\n' "$0"
}

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

public_url=http://localhost:3000
force=false
while [ "$#" -gt 0 ]; do
    case "$1" in
        --public-url)
            [ "$#" -ge 2 ] || fail "--public-url requires a URL."
            public_url=$2
            shift
            ;;
        --force) force=true ;;
        --help|-h) usage; exit 0 ;;
        *) usage >&2; fail "Unknown option: $1" ;;
    esac
    shift
done

case "$public_url" in
    *[[:space:]]*) fail "PUBLIC_URL must be an HTTP(S) origin without whitespace." ;;
esac
printf '%s\n' "$public_url" | LC_ALL=C grep -Eq '^https?://([a-zA-Z0-9][a-zA-Z0-9.-]*|\[[a-fA-F0-9:.]+\])(:[0-9]+)?/?$' ||
    fail "PUBLIC_URL must be an HTTP(S) origin (e.g. https://sika.example.com)."
public_url=${public_url%/}

[ ! -d .env ] || fail ".env is a directory."
if [ "$force" = false ] && { [ -e .env ] || [ -L .env ]; }; then
    fail ".env already exists. Use --force to replace it (not for upgrades)."
fi

command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to generate credentials."
postgres_password=$(openssl rand -hex 32)
auth_secret=$(openssl rand -hex 32)
setup_token=$(openssl rand -hex 32)

umask 077
tmp=$(mktemp .env.XXXXXXXXXX)
trap 'rm -f "$tmp"' 0
trap 'exit 1' HUP INT TERM

printf 'POSTGRES_PASSWORD=%s\nBETTER_AUTH_SECRET=%s\nSIKA_SETUP_TOKEN=%s\nPUBLIC_URL=%s\n' \
    "$postgres_password" "$auth_secret" "$setup_token" "$public_url" > "$tmp"

if [ "$force" = true ]; then
    mv -f "$tmp" .env
else
    ln "$tmp" .env || fail "Could not create .env without overwriting an existing file."
fi

printf '%s\n' \
    'Created .env. Keep it private and back it up before upgrading.' \
    'Start Sika: docker compose -f docker-compose.prod.yml up -d' \
    'Use SIKA_SETUP_TOKEN from .env to claim the first account.'
