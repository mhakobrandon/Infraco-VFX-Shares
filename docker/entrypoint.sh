#!/bin/sh
# Container start-up: prepare config and database, then run the dashboard server (which is also
# the scheduler: it syncs and sends the email at the times set on the Schedule tab).
set -e
cd /app
mkdir -p config data output logs

# config.ini lives in the mounted config/ folder so it survives rebuilds.
if [ ! -f config/config.ini ]; then
    cp config.example.ini config/config.ini
    echo "Created config/config.ini from config.example.ini - edit the [email] section, then restart."
fi
ln -sf /app/config/config.ini /app/config.ini

# Empty database (fresh volume): load the bundled history once.
if [ ! -f data/vfex.db ] && [ -f seed/seed_infraco.csv ]; then
    echo "No database yet - loading the seed history."
    python run_daily.py --seed seed/seed_infraco.csv --no-email || echo "Seed run reported a problem; see logs/."
fi

if [ -z "$VFEX_SMTP_PASSWORD" ]; then
    echo "Note: VFEX_SMTP_PASSWORD is not set - SMTP emails cannot log in (set it in .env)."
fi

exec "$@"
