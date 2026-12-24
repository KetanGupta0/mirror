// WebSocket side: the standard Yjs sync + awareness protocol (compatible with y-websocket's
// WebsocketProvider), plus a permission check on every incoming message.
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import { WebSocketServer } from 'ws'
import { getBoard, touch } from './boards.js'
import { boardExists } from './db.js'
import { userFromToken, roleFor, atLeast } from './auth.js'

const MSG_SYNC = 0
const MSG_AWARENESS = 1
const READY = 1 // WebSocket.OPEN

export function attachRealtime (server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url, 'http://x')
      const m = url.pathname.match(/^\/ws\/([0-9a-f-]{36})$/i)
      if (!m || !(await boardExists(m[1]))) return reject(socket, 404)
      const user = await userFromToken(url.searchParams.get('token'))
      if (!user) return reject(socket, 401)
      const role = await roleFor(user.id, m[1])
      if (!role) return reject(socket, 403)
      wss.handleUpgrade(req, socket, head, ws => onConnection(ws, m[1], user, role))
    } catch (e) {
      console.error('[upgrade]', e.message)
      reject(socket, 500)
    }
  })
  return wss
}

function reject (socket, code) {
  socket.write(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`)
  socket.destroy()
}

async function onConnection (ws, boardId, user, role) {
  ws.binaryType = 'arraybuffer'
  // Queue messages that arrive while the board loads from the database.
  const early = []
  ws.on('message', d => early.push(d))
  const board = touch(await getBoard(boardId))
  ws.removeAllListeners('message')

  // Viewers and commenters may read and show their cursor, but never change the document.
  const conn = { user, role, readOnly: !atLeast(role, 'editor'), clientIds: new Set() }
  board.conns.set(ws, conn)

  ws.on('message', data => onMessage(ws, board, conn, new Uint8Array(data)))
  ws.on('close', () => close(ws, board))
  for (const d of early) onMessage(ws, board, conn, new Uint8Array(d))

  // Start the sync handshake and send everyone's cursors.
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, MSG_SYNC)
  syncProtocol.writeSyncStep1(enc, board.doc)
  send(ws, encoding.toUint8Array(enc))
  const states = board.awareness.getStates()
  if (states.size) {
    const a = encoding.createEncoder()
    encoding.writeVarUint(a, MSG_AWARENESS)
    encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(board.awareness, [...states.keys()]))
    send(ws, encoding.toUint8Array(a))
  }

  // Keep-alive: drop dead connections so their cursors disappear.
  let alive = true
  ws.on('pong', () => { alive = true })
  const ping = setInterval(() => {
    if (!alive) { ws.terminate(); return }
    alive = false
    try { ws.ping() } catch { /* closed */ }
  }, 30_000)
  ws.on('close', () => clearInterval(ping))

  ensureBroadcast(board)
}

function onMessage (ws, board, conn, message) {
  try {
    const dec = decoding.createDecoder(message)
    const type = decoding.readVarUint(dec)
    if (type === MSG_SYNC) {
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, MSG_SYNC)
      if (conn.readOnly) {
        // Only answer "what do you have?" (step 1); ignore any document changes.
        const sub = decoding.readVarUint(dec)
        if (sub === syncProtocol.messageYjsSyncStep1) syncProtocol.readSyncStep1(dec, enc, board.doc)
      } else {
        // Step 2 and updates are applied with the connection as origin, so they are
        // broadcast to everyone else but not echoed back.
        syncProtocol.readSyncMessage(dec, enc, board.doc, ws)
      }
      if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc))
    } else if (type === MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(dec)
      // Remember which awareness client ids belong to this socket, to clear them on close.
      const d2 = decoding.createDecoder(update)
      const len = decoding.readVarUint(d2)
      for (let i = 0; i < len; i++) {
        conn.clientIds.add(decoding.readVarUint(d2))
        decoding.readVarUint(d2); decoding.readVarString(d2)
      }
      awarenessProtocol.applyAwarenessUpdate(board.awareness, update, ws)
    }
  } catch (e) {
    console.error('[message]', e.message)
  }
}

function close (ws, board) {
  const conn = board.conns.get(ws)
  board.conns.delete(ws)
  touch(board)
  if (conn) awarenessProtocol.removeAwarenessStates(board.awareness, [...conn.clientIds], null)
}

const wired = new WeakSet()
function ensureBroadcast (board) {
  if (wired.has(board)) return
  wired.add(board)
  // Document changes from any source go to every socket except the one they came from.
  board.doc.on('update', (update, origin) => {
    if (origin === 'load') return
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_SYNC)
    syncProtocol.writeUpdate(enc, update)
    const msg = encoding.toUint8Array(enc)
    for (const ws of board.conns.keys()) if (ws !== origin) send(ws, msg)
  })
  board.awareness.on('update', ({ added, updated, removed }, origin) => {
    const changed = added.concat(updated, removed)
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_AWARENESS)
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(board.awareness, changed))
    const msg = encoding.toUint8Array(enc)
    for (const ws of board.conns.keys()) if (ws !== origin) send(ws, msg)
  })
}

function send (ws, msg) {
  if (ws.readyState !== READY) return
  try { ws.send(msg) } catch { ws.close() }
}

export { Y }
