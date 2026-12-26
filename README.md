# Mirro

A realtime collaborative whiteboard with an AI facilitator. Many people edit one infinite canvas at
once without conflicts (a CRDT), offline edits merge when you reconnect, and an AI facilitator
clusters sticky notes into themes, turns text into diagrams and summarises the board.

Built for India AI Open 2026, Round 2 (Full Stack Developer, Scale). It runs on plain PHP shared
hosting: no Node, WebSockets or background daemon are needed on the server.

- **Live link:** https://ornate-darkred-weasel-49.hostingersite.com
- **Try it:** sign up on the live site with any email (no verification needed). You own every board
  you create.
- **Other roles:** sign up with a second email, then open a share link (editor, commenter or viewer) that
  the owner creates from the board's Share button. For automated tests, `POST /api/eval/session`
  returns a board with one token per role.

## What's inside

| Part | Stack | Job |
|---|---|---|
| `apps/web` | Vue 3, Vite, Konva | Canvas client, CRDT replica in the browser, offline copy in local storage |
| `apps/api` | Laravel 13, Sanctum, MySQL/MariaDB | Auth, workspaces, roles, share links, CRDT merge + sync, test hooks, versions, comments, mentions, notifications, AI facilitator |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model and trade-offs, and
[DEPLOY.md](DEPLOY.md) for shared hosting.

## Run it locally

Requirements: PHP 8.3 with `pdo_mysql`, Composer, Node 22, MySQL or MariaDB.

```bash
# API (also serves the built web app) on http://127.0.0.1:8000
cd apps/api
cp .env.example .env              # set DB_*, APP_URL=http://127.0.0.1:8000, APP_ENV=local, APP_DEBUG=true
composer install && php artisan key:generate && php artisan migrate
PHP_CLI_SERVER_WORKERS=8 php artisan serve --port=8000

# Web app with hot reload on http://127.0.0.1:5173 (forwards /api to :8000)
cd apps/web && npm install && npm run dev
# or build it into apps/api/public/app:  npm run build
```

### Environment (`apps/api/.env`)

| Variable | Meaning |
|---|---|
| `DB_*` | MySQL / MariaDB connection |
| `EVAL_HOOKS` | `true` turns on `POST /api/eval/session` for the automated tests |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | Any OpenAI-compatible chat endpoint, for example Groq's free tier: `https://api.groq.com/openai/v1` with `openai/gpt-oss-120b`. Without a key, or if the provider fails, the facilitator uses a simple built-in fallback |
| `INSTALL_KEY` | One-time web installer for hosts without SSH (see DEPLOY.md) |

## Feature status

| # | Requirement | Status |
|---|---|---|
| M1 | Auth, workspaces, boards, roles enforced on the server, share links | Done |
| M2 | Infinite pan/zoom; sticky, rect, ellipse, text, connector, frame; select, move, resize; per-user undo/redo | Done |
| M3 | CRDT sync, live cursors and names, 10+ editors, reconnect and offline merge | Done (HTTP sync about twice a second) |
| M4 | Merged state + write log with compaction, version history with restore, 2,000-object board under 2 s | Done: 2,000 objects load in about 35 ms server time locally |
| M5 | Comments and @mentions on objects, notifications | Done |
| M6 | AI cluster, text to diagram, board summary; async with progress; lands as CRDT writes; undoable for everyone | Done |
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

These endpoints write to the same CRDT as the canvas, so open browsers show the change on their
next sync. Viewers and commenters get `403` on writes.

## Tests

```bash
cd apps/api && php artisan test     # CRDT merge rules, roles, share links, mentions, eval hook
cd apps/web && API_URL=http://127.0.0.1:8000 npm test
#   needs the API running with EVAL_HOOKS=true. Uses the browser's own sync code:
#   6 concurrent editors, live REST edits, read-only roles, offline merge,
#   per-user undo, AI edit + undo for everyone, version restore
cd apps/web && API_URL=$URL node scripts/load-test.js   # 2,000-object board
```

## AI usage log

Claude (Anthropic) wrote most of the code in this repo as a pair programmer, in a cloud coding
session, and authored the commits. I set the goals, made the deployment and provider decisions,
deployed it and tested it live.

| Part | What Claude did | What I did |
|---|---|---|
| Architecture | Proposed the PHP-only design: CRDT merge in Laravel, HTTP polling sync, op log + snapshots | Chose PHP-only so it runs on my Hostinger shared hosting |
| Backend (Laravel) | Wrote the models, migrations, controllers, CRDT service, roles, AI jobs and tests | Uploaded it to Hostinger and ran the installer |
| Web client (Vue + Konva) | Wrote the canvas, sync store, offline outbox, undo/redo, panels and export | Tested on the live site from my own devices (live sync between two browsers) |
| AI facilitator | Wrote the prompts, the LLM client, the built-in fallback and AI undo | Picked Groq's free tier, set the key and model in `.env`, confirmed it draws diagrams live |
| Debugging | Found a retired Groq model name (404 `model_not_found`) from the Groq log I shared | Spotted the failure in the Groq dashboard and changed the model |
| Docs | Wrote README, ARCHITECTURE and DEPLOY | Followed DEPLOY to put the site live |
