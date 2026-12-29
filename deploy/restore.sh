#!/bin/sh
# Replaces everything in the CRM with a backup: sh deploy/restore.sh backups/threadwell-....dump
# The data from before the restore stays on the server as the database "commonbook_before_restore".
set -eu
cd "$(dirname "$0")/.."
file="${1:?Say which backup to restore}"
[ -s "$file" ] || { echo "$file was not found, or is empty."; exit 1; }
printf 'This replaces everything now in the CRM with %s. Type yes to go on: ' "$file"
read -r answer
[ "$answer" = yes ] || { echo 'Nothing was changed.'; exit 1; }
sql() { docker compose exec -T db psql -U commonbook -d postgres -v ON_ERROR_STOP=1 -qc "$1"; }

# Starting everything first creates the database roles that the backup refers to.
docker compose up -d
sql 'DROP DATABASE IF EXISTS commonbook_restoring'
sql 'CREATE DATABASE commonbook_restoring'
# Read in full before anything is replaced, so a damaged backup changes nothing.
docker compose exec -T db pg_restore -U commonbook -d commonbook_restoring --single-transaction --exit-on-error < "$file"
docker compose stop app
sql 'DROP DATABASE IF EXISTS commonbook_before_restore'
sql 'ALTER DATABASE commonbook RENAME TO commonbook_before_restore'
sql 'ALTER DATABASE commonbook_restoring RENAME TO commonbook'
docker compose up -d
echo 'Restored.'
