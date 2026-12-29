#!/bin/sh
# Saves the whole database to backups/ and removes copies older than 14 days. Run it daily with cron.
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
file="backups/threadwell-$(date +%Y-%m-%d-%H%M).dump"
docker compose exec -T db pg_dump -U commonbook -Fc commonbook > "$file.part"
mv "$file.part" "$file"
find backups -name 'threadwell-*' -mtime +14 -delete
echo "Saved $file"
