# Builds the whole app into one image: web client, Laravel API + AI worker, Node sync server.
FROM node:22-slim AS web
WORKDIR /w
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web ./
RUN npm run build

FROM node:22-slim AS sync
WORKDIR /s
COPY apps/sync/package.json apps/sync/package-lock.json ./
RUN npm ci --omit=dev
COPY apps/sync/src ./src

FROM composer:2 AS vendor
WORKDIR /a
COPY apps/api/composer.json apps/api/composer.lock ./
RUN composer install --no-dev --no-scripts --no-autoloader --prefer-dist --ignore-platform-reqs
COPY apps/api ./
RUN composer dump-autoload --optimize --no-dev --ignore-platform-reqs

FROM dunglas/frankenphp:1-php8.3
RUN install-php-extensions pdo_pgsql pcntl
COPY --from=node:22-slim /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=vendor /a /app/api
COPY --from=sync /s /app/sync
COPY --from=web /w/dist /app/web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY deploy/start.sh /start.sh
RUN chmod +x /start.sh && rm -f /app/api/.env && mkdir -p /app/api/storage/logs /app/api/bootstrap/cache
ENV PORT=8080 APP_ENV=production APP_DEBUG=false LOG_CHANNEL=stderr QUEUE_CONNECTION=database
EXPOSE 8080
CMD ["/start.sh"]
