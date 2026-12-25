// Creates a board with 2,000 objects through the test hooks, then times a cold load of it
// the way a browser does (WebSocket sync of the whole document).
//   API_URL=https://your-site SYNC_URL=https://your-site node scripts/load-test.js
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import WebSocket from 'ws'

const API = process.env.API_URL || 'http://127.0.0.1:8000'
const SYNC = process.env.SYNC_URL || 'http://127.0.0.1:4000'
const N = Number(process.env.N || 2000)

const s = await (await fetch(`${API}/api/eval/session`, { method: 'POST' })).json()
const headers = { Authorization: `Bearer ${s.editor_token}`, 'Content-Type': 'application/json' }
const types = ['sticky', 'rect', 'ellipse', 'text']
let t = Date.now()
for (let i = 0; i < N; i += 50) {
  await Promise.all(Array.from({ length: Math.min(50, N - i) }, (_, k) => fetch(`${SYNC}/api/boards/${s.board_id}/objects`, {
    method: 'POST', headers,
    body: JSON.stringify({ type: types[(i + k) % 4], x: ((i + k) % 50) * 230, y: Math.floor((i + k) / 50) * 210, w: 200, h: 180, text: `Note ${i + k}` }),
  })))
}
console.log(`created ${N} objects in ${Date.now() - t} ms`)

t = Date.now()
const doc = new Y.Doc()
const p = new WebsocketProvider(SYNC.replace(/^http/, 'ws') + '/ws', s.board_id, doc, { params: { token: s.viewer_token }, WebSocketPolyfill: WebSocket, disableBc: true })
await new Promise(r => p.once('sync', r))
console.log(`cold load: ${doc.getMap('objects').size} objects synced in ${Date.now() - t} ms (${Y.encodeStateAsUpdate(doc).length} bytes)`)
p.destroy(); process.exit(0)
