#!/usr/bin/env bash
# Builds mirro-hostinger.zip: the Laravel app with its vendor folder and the built web app,
# ready to upload and extract on shared hosting (no SSH, Node or Composer needed there).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/mirro-hostinger.zip"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

(cd "$ROOT/apps/web" && npm ci && npm run build)            # writes apps/api/public/app
rsync -a --exclude vendor --exclude .env --exclude 'storage/logs/*' --exclude 'storage/framework/cache/data/*' \
  --exclude 'storage/framework/sessions/*' --exclude 'storage/framework/views/*' --exclude 'database/database.sqlite' --exclude 'bootstrap/cache/*.php' --exclude .npmrc --exclude .phpunit.result.cache --exclude public/hot \
  "$ROOT/apps/api/" "$WORK/mirro/"
(cd "$WORK/mirro" && composer install --no-dev --optimize-autoloader --no-interaction --no-scripts && php artisan package:discover --ansi)
cp "$ROOT/deploy/hostinger/root.htaccess" "$WORK/mirro/.htaccess"
cp "$WORK/mirro/.env.example" "$WORK/mirro/.env.hostinger.example"
rm -f "$OUT"
(cd "$WORK/mirro" && zip -qr "$OUT" . -x '*.git*')
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
