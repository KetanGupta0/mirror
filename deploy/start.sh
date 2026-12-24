#!/bin/sh
# Starts the three processes of the container: Laravel (FrankenPHP), the queue worker
# for the AI facilitator, and the Node sync server. Crashed workers are restarted.
set -e
cd /app/api

export DB_CONNECTION=pgsql
export DB_URL="${DB_URL:-$DATABASE_URL}"
if [ -z "$APP_KEY" ]; then
  echo "APP_KEY is not set; generating one for this run"
  export APP_KEY="base64:$(head -c 32 /dev/urandom | base64)"
fi

php artisan config:cache
php artisan route:cache
php artisan migrate --force

(while true; do node /app/sync/src/server.js; echo "sync server stopped, restarting"; sleep 1; done) &
(while true; do php artisan queue:work --sleep=1 --tries=1 --max-time=3600; sleep 1; done) &

exec frankenphp run --config /etc/caddy/Caddyfile
