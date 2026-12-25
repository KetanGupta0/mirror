# Mirro architecture

The host is PHP shared hosting, so there is no Node process, no WebSocket server and no queue
daemon. Everything is one Laravel app; realtime runs over short HTTP requests.

## Diagram

```
 Browser (Vue + Konva)                         Shared hosting (Apache/LiteSpeed + PHP)
 ┌───────────────────────────┐                 ┌──────────────────────────────────────────┐
 │ CRDT replica (BoardStore)  │  POST /sync    │ Laravel                                   │
 │  - objects + field clocks  │ ─────────────► │  SyncController ─► BoardDoc (CRDT merge)  │
 │  - outbox of my writes     │  every ~0.5 s  │        │                   │              │
 │  - my undo stack           │ ◄───────────── │        ▼                   ▼              │
 │ local storage (offline)    │  others' writes│  board_ops (log)   board_objects (state)  │
 └───────────────────────────┘  + cursors     │                                           │
                                               │  AI facilitator: runs after the response  │
                                               │  is sent ─► LLM API ─► BoardDoc writes     │
                                               │  Cache (files): cursors, a few seconds     │
                                               └──────────────────────┬───────────────────┘
                                                                      ▼
                                                                MySQL / MariaDB
```

## The CRDT

A board is a map of objects; each object is a map of fields (`type, x, y, w, h, text, color, from,
to, z, createdBy, aiJob, _del`). Each field is a **last-writer-wins register**: it stores a value and
the timestamp of the write that set it.

- Timestamps are hybrid logical clocks: `<ms>-<counter>-<client id>`, fixed width so they compare as
  strings. A browser's next timestamp is always later than any it has seen, so causally later edits win.
- A write is accepted only if its timestamp is later than the field's current one. Merging is
  therefore commutative, associative and idempotent: the same writes in any order, any number of
  times, give the same board. Browsers and the server run the same rule (`crdt.js`, `BoardDoc.php`).
- Exact ties (same ms and counter) are broken by the client id, so every replica picks the same winner.
- Deleting sets `_del`. A delete and a concurrent edit are ordered by their timestamps like any write.

**How a conflict is resolved:** two people moving the same sticky at once: the later timestamp wins
`x` and `y`, everywhere. One moves it while the other types: different fields, both survive.

## Sync

1. Opening a board: `GET /state` returns every object with its field timestamps and the log
   position (`seq`) it covers.
2. Every ~0.5 s (3 s in a background tab) the browser calls `POST /sync` with its new writes, its
   cursor, and its `seq`. The server merges the writes, then returns the writes from others after
   that `seq`, the other people's cursors, and recent AI edits.
3. While merging, the server locks the board row, so log positions follow commit order and a
   poller can never skip a write.
4. Offline: writes stay in the browser's outbox (saved in local storage with the board). When the
   connection returns they are sent, and the merge rule makes the result the same as if they had
   been online.

## How snapshots and updates are stored

- `board_objects` is the merged state (the snapshot): one row per object with its values and field
  timestamps. Loading a 2,000-object board is one query.
- `board_ops` is the append-only log of accepted writes with an increasing `seq`, which pollers read.
- Compaction: since the snapshot is always current, old log entries are only needed by a browser
  that was away for very long. Saving a version prunes the log beyond the last 50,000 writes; a
  browser behind that point gets `reset` and reloads the snapshot.
- `board_versions` stores named copies of the state. Restoring one writes the difference as normal
  writes, so it reaches everyone; the current board is saved as a version first.

## How an AI edit stays undoable for everyone

The AI job runs after the HTTP response is sent (no queue daemon), with progress polled by the UI.
The model only decides content (themes, nodes, summary); the server lays it out and writes it as
normal CRDT writes, recording what it created and the old and new values of what it moved. Any
editor can press Undo (every browser sees the recent AI edit in its sync reply). Undo deletes what
the AI created and restores old values only for fields that still hold the AI's value, so edits
people made after the AI ran are kept.

Per-user undo in the browser keeps a stack of this browser's own writes with their previous values;
Ctrl+Z writes the previous values back, so it never reverts another person's work.

## Permissions

Roles: owner > editor > commenter > viewer. A board role (share link or invite) overrides the
workspace role. Every API route checks it on the server (`Board::allows`). `/sync` rejects writes
from viewers and commenters with 403, so a modified client cannot change the board.

## Data model

| Table | Purpose |
|---|---|
| users, personal_access_tokens | Accounts and Sanctum tokens |
| workspaces, workspace_members(role) | Teams and their default role |
| boards, board_members(role) | A board role overrides the workspace role |
| share_links(token, role) | Revocable links that add the opener with a role |
| board_objects(data, clocks) | Merged CRDT state |
| board_ops(seq, object, field, value, ts) | Log of accepted writes |
| board_versions | Restore points |
| comments(object_id, parent_id) | Threads on an object |
| notifications | @mention notifications |
| ai_jobs(type, status, progress, result) | AI runs and what they changed |

## Trade-offs and what was cut

- **HTTP polling, not WebSockets:** the host runs PHP only. Edits and cursors arrive within about
  half a second instead of instantly, and each open board makes about two small requests a second.
- **Last-writer-wins per field:** two people typing in the same sticky at the same moment keep one
  text, not a character-level merge.
- **Clock skew:** a browser whose clock runs far ahead can win more ties for a while; the server's
  own writes (test hooks, AI, restore) always take a timestamp later than the field's current one.
- **Not done:** voice to stickies, AI critique, multi-instance realtime.
