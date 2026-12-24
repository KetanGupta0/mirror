// Connects one board: a Yjs document kept in IndexedDB (offline) and synced over WebSockets.
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import { wsUrl } from './api.js'

const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d']

export function connectBoard (boardId, token, user) {
  const doc = new Y.Doc()
  // Local copy: the board opens offline, and edits made offline are kept and merged later.
  const local = new IndexeddbPersistence(`mirro-${boardId}-${user.id}`, doc)
  const provider = new WebsocketProvider(wsUrl(), boardId, doc, { params: { token }, maxBackoffTime: 5000 })
  const objects = doc.getMap('objects')
  const aiLog = doc.getArray('aiLog')

  // Per-user undo: only transactions made in this browser (origin null) are tracked,
  // so Ctrl+Z never reverts someone else's work.
  const undo = new Y.UndoManager(objects, { captureTimeout: 400 })

  provider.awareness.setLocalStateField('user', {
    id: user.id, name: user.name, color: COLORS[user.id % COLORS.length],
  })

  return {
    doc, objects, aiLog, provider, undo, local,
    destroy () { provider.destroy(); local.destroy(); doc.destroy() },
  }
}
