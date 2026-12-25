# Mirro

A realtime collaborative whiteboard with an AI facilitator. Many people edit one infinite canvas at
once without conflicts (Yjs CRDT), offline edits merge when you reconnect, and an AI facilitator
clusters sticky notes into themes, turns text into diagrams and summarises the board.

Built for India AI Open 2026, Round 2 (Full Stack Developer, Scale).

- **Live link:** _added at deploy_
- **Test logins:** _added at deploy_ (one per role: owner, editor, commenter, viewer)

## What's inside

| App | Stack | Job |
|---|---|---|
| `apps/web` | Vue 3, Vite, Konva, Yjs, y-websocket, y-indexeddb | Canvas client, offline copy in IndexedDB |
| `apps/sync` | Node 22, ws, Yjs, y-protocols, Postgres | Realtime sync server, persistence, objects API, version restore, AI edits |
| `apps/api` | Laravel 13, Sanctum, Postgres, queue | Auth, workspaces, roles, share links, comments, mentions, notifications, AI worker |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model and trade-offs.

## Run it locally

Requirements: PHP 8.3 with `pdo_pgsql`, Composer, Node 22, Postgres 16.

```bash
# 1. Database
createuser -s mirro && createdb -O mirro mirro   # password: mirro, or set your own in the .env files

# 2. API (http://127.0.0.1:8000)
cd apps/api
cp .env.example .env && composer install && php artisan key:generate
php artisan migrate
php artisan serve --port=8000          # terminal 1
php artisan queue:work                  # terminal 2, runs the AI facilitator jobs

# 3. Sync server (http://127.0.0.1:4000)
cd apps/sync && npm install
cp .env.example .env && npm start       # terminal 3

# 4. Web app (http://127.0.0.1:5173)
cd apps/web && npm install && npm run dev
```

Or run everything in one container: `docker compose up --build`, then open http://localhost:8080.

### Environment

`apps/api/.env.example` and `apps/sync/.env.example` list every setting. The important ones:

| Variable | Used by | Meaning |
|---|---|---|
| `DATABASE_URL` / `DB_*` | sync, api | The same Postgres database for both |
| `SYNC_INTERNAL_SECRET` | sync, api | Shared secret for the API to call the sync server's internal routes |
| `EVAL_HOOKS` | api | `true` turns on `POST /api/eval/session` for the automated tests |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | api | Any OpenAI-compatible chat endpoint. Without a key the facilitator uses a simple built-in fallback |

## Feature status

| # | Requirement | Status |
|---|---|---|
| M1 | Auth, workspaces, boards, roles enforced on the server, share links | Done |
| M2 | Infinite pan/zoom; sticky, rect, ellipse, text, connector, frame; select, move, resize; per-user undo/redo | Done |
| M3 | CRDT sync, live cursors and names, 10+ editors, reconnect and offline merge | Done |
| M4 | Updates + snapshot compaction, version history with restore, fast load at 2,000 objects | Done: 2,000 objects sync in about 0.1 s locally (356 KB), see `apps/sync/scripts/load-test.js` |
| M5 | Comments and @mentions on objects, notifications | Done |
| M6 | AI cluster, text to diagram, board summary; async with progress; lands as a CRDT edit; undoable | Done |
| G1 | Export PNG/SVG/PDF (PDF through the print dialog), retro and user-journey templates | Done |
| G2 | Smooth panning at 2,000 objects | Done: off-screen objects are not drawn |
| Bonus | Voice to stickies, AI critique, 2 instances with Redis | Not started |

## Test hooks

Turn on with `EVAL_HOOKS=true`. All requests use `Authorization: Bearer <token>`.

```bash
curl -X POST $URL/api/eval/session
# {"board_id": "...", "owner_token": "...", "editor_token": "...", "commenter_token": "...", "viewer_token": "..."}

curl $URL/api/boards/$BOARD/objects -H "Authorization: Bearer $TOKEN"
curl -X POST $URL/api/boards/$BOARD/objects -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"type":"sticky","x":0,"y":0,"w":200,"h":180,"text":"Hello"}'
curl -X PATCH $URL/api/boards/$BOARD/objects/$ID -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"x":300}'
```

The objects endpoints are served by the sync server and edit the same Yjs document as the canvas,
so open browsers see the change at once. Viewers and commenters get `403` on writes.

## Tests

```bash
cd apps/api && php artisan test            # roles, share links, mentions, eval hook
cd apps/sync && npm test                    # needs api + sync running with EVAL_HOOKS=true:
                                            # 6 concurrent editors, read-only roles, offline merge
```

## Load test

```bash
cd apps/sync && API_URL=$URL SYNC_URL=$URL node scripts/load-test.js
# created 2000 objects in 1506 ms
# cold load: 2000 objects synced in 91 ms (355758 bytes)   <- local machine
```

## Deploy

See [DEPLOY.md](DEPLOY.md): one Docker image plus Postgres, on a VPS or a free host.

## AI usage log

| Where | Tool | What it did | What I checked or changed |
|---|---|---|---|
| Whole project | Claude (Anthropic), as a pair programmer | Proposed the architecture and wrote first drafts of the three apps | _fill in as you review each part_ |
