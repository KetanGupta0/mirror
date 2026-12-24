# Mirro architecture

## Diagram

```
                 ┌──────────────────────── one container ────────────────────────┐
 Browser         │  Caddy / FrankenPHP (:8080)                                    │
 ┌──────────┐    │   ├─ /ws/{board}            ─► Node sync server (:4000)        │
 │ Vue +    │◄──►│   ├─ /api/boards/*/objects  ─► Node sync server                │
 │ Konva +  │    │   ├─ /api/boards/*/versions ─► Node sync server                │
 │ Yjs doc  │    │   ├─ /api/*                 ─► Laravel (PHP)                   │
 │ IndexedDB│    │   └─ /*                     ─► built web app                   │
 └──────────┘    │                                                                │
                 │  Laravel ── dispatch ──► queue (Postgres) ──► AI worker        │
                 │                                   │ LLM API (OpenAI-compatible)  │
                 │                                   └─► sync /internal/ai-apply  │
                 └──────────────────────────────┬─────────────────────────────────┘
                                                ▼
                                           Postgres
```

## Data model

| Table | Owner | Purpose |
|---|---|---|
| users, personal_access_tokens | api | Accounts and Sanctum tokens. The sync server checks the same tokens |
| workspaces, workspace_members(role) | api | Teams and their default role |
| boards, board_members(role) | api | A board role (from a share link or invite) overrides the workspace role |
| share_links(token, role) | api | Revocable links that add the opener with a role |
| comments(object_id, parent_id) | api | Threads attached to a canvas object id |
| notifications | api | Laravel database notifications for @mentions |
| ai_jobs(type, status, progress, result) | api | AI facilitator runs, polled by the UI |
| board_updates(seq, data) | sync | Every incremental Yjs update, append-only |
| board_snapshots(data, last_seq) | sync | One compacted state per board, covers updates up to last_seq |
| board_versions(label, data) | sync | Named restore points |

The canvas itself is one Yjs document per board:

- `objects`: `Y.Map<objectId, Y.Map>` with fields `type, x, y, w, h, text, color, from, to, z, createdBy, aiJob`
- `aiLog`: `Y.Array` of AI edits, so every browser can show "AI edit, Undo"

## How a conflict is resolved

Each object is its own `Y.Map`, and each field is a separate entry. So two people editing the same
sticky at once do not conflict unless they change the same field: one moves it (`x`, `y`) while the
other types (`text`), and both changes survive. When both change the same field, Yjs keeps one value
by a fixed rule (the update with the higher client id wins for concurrent sets), and every replica
applies the same rule, so all browsers end with the same board without a server deciding. Creating
and deleting objects are map inserts and deletes, which commute in the same way.

## How snapshots and updates are stored

1. Every change, from any source, is one Yjs update. The sync server appends it to `board_updates`
   in order (one write chain per board, so order is kept).
2. Every 300 updates, and when the last person leaves a board, the server writes the full state
   (`Y.encodeStateAsUpdate`) to `board_snapshots` with the last sequence number it covers, and
   deletes those updates in the same database transaction.
3. Loading a board = apply the snapshot, then the few updates after it. A 2,000-object board is one
   binary snapshot of a few hundred KB, sent to the browser in the first sync message.
4. A version is a saved full state. Restoring it computes the difference to the live document and
   applies it as a normal edit, so it reaches everyone and the current state is saved as a version first.

## How an AI edit stays undoable for everyone

The AI worker never writes to the canvas directly. It sends a list of operations to the sync server,
which applies them in **one transaction whose origin is that AI job**. A `Y.UndoManager` that tracks
only that origin is kept for the job. "Undo" (any editor, from any browser) calls that manager, which
reverts exactly the AI's changes. Edits that people made after the AI ran are kept, because Yjs undo
works on the CRDT items the transaction created, not on a saved copy of the board. If the server
restarted in between, it falls back to the stored result (ids it created and old positions).

Per-user undo in the browser uses a separate `Y.UndoManager` that tracks only local transactions, so
Ctrl+Z never reverts another person's work.

## Permissions

- Laravel checks the role on every API route (`Board::allows`).
- The sync server checks the token and role when a WebSocket opens and on every REST call. Viewer and
  commenter sockets are read-only: the server answers their sync requests but drops any update they
  send, so a modified client cannot change the board.

## Offline

The browser keeps the document in IndexedDB. Offline edits go into the local Yjs document; when the
socket reconnects, the sync handshake exchanges state vectors and each side sends only what the
other is missing, so offline and online edits merge.

## Trade-offs and what was cut

- **One container:** simple to deploy and keep up until 31 Jan, but the sync server is one process.
  Scaling to two instances would need Redis pub/sub between them (a bonus item, not done).
- **Last-writer-wins per field:** two people typing in the same sticky at the same moment keep one
  text, not a character-level merge. A `Y.Text` per object would fix it at more cost per object.
- **Layout by code, content by the model:** the LLM only decides themes, nodes and summary; the
  server lays them out, so the result is always clean and editable.
- **Not done:** export, templates, voice, AI critique, multi-instance realtime.
