// Integration test: needs the API (EVAL_HOOKS=true) and the sync server running.
//   API_URL=http://127.0.0.1:8000 SYNC_URL=http://127.0.0.1:4000 npm test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import WebSocket from 'ws'

const API = process.env.API_URL || 'http://127.0.0.1:8000'
const SYNC = process.env.SYNC_URL || 'http://127.0.0.1:4000'
const WS = SYNC.replace(/^http/, 'ws') + '/ws'

async function session () {
  const r = await fetch(`${API}/api/eval/session`, { method: 'POST', headers: { Accept: 'application/json' } })
  assert.equal(r.status, 201)
  return r.json()
}
function client (board, token) {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(WS, board, doc, { params: { token }, WebSocketPolyfill: WebSocket, disableBc: true })
  return { doc, provider, objects: doc.getMap('objects') }
}
const synced = c => new Promise(res => c.provider.synced ? res() : c.provider.once('sync', res))
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 25)) }
  return false
}
const api = (s, token, path, method = 'GET', body) => fetch(`${SYNC}/api/boards/${s.board_id}${path}`, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
})

test('6 browsers editing at once lose no edits, and REST edits arrive live', async () => {
  const s = await session()
  const clients = Array.from({ length: 6 }, () => client(s.board_id, s.editor_token))
  await Promise.all(clients.map(synced))
  // Every browser creates 20 objects and moves a shared one at the same time.
  const shared = (await (await api(s, s.editor_token, '/objects', 'POST', { type: 'rect', x: 0, y: 0, w: 10, h: 10 })).json()).id
  await until(() => clients.every(c => c.objects.has(shared)))
  clients.forEach((c, i) => {
    for (let k = 0; k < 20; k++) {
      const m = new Y.Map(); m.set('type', 'sticky'); m.set('x', k); m.set('y', i); m.set('text', `c${i}-${k}`)
      c.objects.set(`c${i}-${k}`, m)
    }
    c.objects.get(shared).set('x', i * 100)
  })
  assert.ok(await until(() => clients.every(c => c.objects.size === 121)), 'all 120 + 1 objects everywhere')
  const xs = new Set(clients.map(c => c.objects.get(shared).get('x')))
  assert.equal(xs.size, 1, 'everyone agrees on the shared object after concurrent moves')
  const list = await (await api(s, s.viewer_token, '/objects')).json()
  assert.equal(list.objects.length, 121)
  clients.forEach(c => c.provider.destroy())
})

test('viewer and commenter cannot change the board', async () => {
  const s = await session()
  const v = client(s.board_id, s.viewer_token)
  const e = client(s.board_id, s.editor_token)
  await Promise.all([synced(v), synced(e)])
  const m = new Y.Map(); m.set('type', 'sticky'); v.objects.set('hack', m)
  await new Promise(r => setTimeout(r, 500))
  assert.equal(e.objects.has('hack'), false, 'viewer edit was not accepted')
  for (const t of [s.viewer_token, s.commenter_token]) {
    assert.equal((await api(s, t, '/objects', 'POST', { type: 'sticky' })).status, 403)
  }
  v.provider.destroy(); e.provider.destroy()
})

test('offline edits merge on reconnect', async () => {
  const s = await session()
  const a = client(s.board_id, s.editor_token)
  const b = client(s.board_id, s.owner_token)
  await Promise.all([synced(a), synced(b)])
  a.provider.disconnect()
  const m = new Y.Map(); m.set('type', 'sticky'); m.set('text', 'written offline'); a.objects.set('off1', m)
  const n = new Y.Map(); n.set('type', 'sticky'); n.set('text', 'written online'); b.objects.set('on1', n)
  await new Promise(r => setTimeout(r, 300))
  assert.equal(b.objects.has('off1'), false)
  a.provider.connect()
  assert.ok(await until(() => a.objects.has('on1') && b.objects.has('off1')))
  a.provider.destroy(); b.provider.destroy()
})

// Open HTTP keep-alive sockets would keep the runner waiting.
after(() => setTimeout(() => process.exit(), 200))
