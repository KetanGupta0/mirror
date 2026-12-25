# Deploying Mirro

The whole app is one Docker image (web app, Laravel API, AI worker, sync server) plus Postgres.
It needs one public HTTPS address that also passes WebSockets (`/ws/...`).

## Option A: your own VPS (always on)

Tested target: Ubuntu server with Docker and an Nginx-based panel such as CloudPanel.

1. **DNS:** add an `A` record, for example `mirro.yourdomain.in`, pointing to the server's IP.
2. **Docker** (skip if `docker compose version` already works):
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. **Code and settings:**
   ```bash
   cd /opt && git clone https://github.com/KetanGupta0/mirror.git mirro && cd mirro
   cp .env.prod.example .env.prod
   nano .env.prod     # set APP_URL, DB_PASSWORD, SYNC_INTERNAL_SECRET, APP_KEY (commands are in the file)
   ```
4. **Start:**
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   curl -s http://127.0.0.1:8081/up      # should print an HTML page from Laravel
   ```
5. **HTTPS and proxy:** in CloudPanel, add a site of type **Reverse Proxy** for the domain, with
   reverse proxy URL `http://127.0.0.1:8081`, then issue a Let's Encrypt certificate for it.
   The proxy must pass WebSockets. If the board says "Connecting…" forever, add these lines to the
   site's Nginx `location /` block in CloudPanel's vhost editor:
   ```nginx
   proxy_http_version 1.1;
   proxy_set_header Upgrade $http_upgrade;
   proxy_set_header Connection "upgrade";
   proxy_read_timeout 3600s;
   ```
6. **Update later:** `git pull && docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`

## Option B: free hosting (sleeps when idle)

1. Create a free Postgres database on Neon and copy its connection string (add `?sslmode=require`).
2. On Render, create a **Web Service** from the GitHub repo, runtime **Docker**.
3. Environment: `DATABASE_URL` (Neon string), `DATABASE_SSL=true`, `APP_KEY`, `APP_URL`,
   `SYNC_INTERNAL_SECRET`, `EVAL_HOOKS=true`, and the `LLM_*` values.
4. Free services sleep after a while with no traffic, so the first request after a pause is slow.

## After deploying

```bash
URL=https://mirro.yourdomain.in
curl -s -X POST $URL/api/eval/session        # returns a board and four role tokens
```
Then open the site in two browsers, sign up as two users, share a board, and check live editing.
