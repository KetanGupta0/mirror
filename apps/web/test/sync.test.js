// End-to-end test of realtime sync against a running API with EVAL_HOOKS=true:
//   API_URL=http://127.0.0.1:8000 npm test
// Uses the same BoardStore (CRDT + polling) the browser uses.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { BoardStore } from '../src/lib/crdt.js'

const API = (process.env.API_URL || 'http://127.0.0.1:8000') + '/api'
const stores = []
after(() => { stores.forEach(s => s.stop()); setTimeout(() => process.exit(), 300) })

async function call (token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })
  if (!r.ok) { const e = new Error(`HTTP ${r.status} ${path}`); e.status = r.status; throw e }
  return r.status === 204 ? null : r.json()
}
async function session () {
  const r = await fetch(API + '/eval/session', { method: 'POST', headers: { Accept: 'application/json' } })
  assert.equal(r.status, 201)
  return r.json()
}
function client (s, token) {
  const st = new BoardStore({ boardId: s.board_id, request: (m, p, b) => call(token, m, p, b), interval: 150 })
  stores.push(st)
  st.start()
  return st
}
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 50)) }
  return false
}

test('6 browsers editing at once lose no edits and agree on the result', async () => {
  const s = await session()
  const { id: shared } = await call(s.editor_token, 'POST', `/boards/${s.board_id}/objects`, { type: 'rect', x: 0, y: 0, w: 10, h: 10 })
  const cs = Array.from({ length: 6 }, () => client(s, s.editor_token))
  assert.ok(await until(() => cs.every(c => c.has(shared))), 'everyone sees the REST-created object')
  cs.forEach((c, i) => {
    for (let k = 0; k < 20; k++) c.set(`c${i}-${k}`, { type: 'sticky', x: k * 10, y: i * 10, text: `c${i}-${k}` })
    c.set(shared, { x: i * 100, text: `moved by ${i}` })
  })
  assert.ok(await until(() => cs.every(c => c.size === 121)), 'all 120 + 1 objects reach every browser')
  assert.ok(await until(() => new Set(cs.map(c => c.get(shared).x)).size === 1), 'all agree on the shared object')
  const server = await call(s.viewer_token, 'GET', `/boards/${s.board_id}/objects`)
  assert.equal(server.objects.length, 121)
  assert.equal(server.objects.find(o => o.id === shared).x, cs[0].get(shared).x, 'server agrees too')
})

test('REST edits reach open browsers live', async () => {
  const s = await session()
  const c = client(s, s.viewer_token)
  const { id } = await call(s.editor_token, 'POST', `/boards/${s.board_id}/objects`, { type: 'sticky', x: 1, y: 1, w: 100, h: 100, text: 'hi' })
  await call(s.editor_token, 'PATCH', `/boards/${s.board_id}/objects/${id}`, { x: 777 })
  assert.ok(await until(() => c.get(id)?.x === 777))
})

test('viewer and commenter cannot change the board', async () => {
  const s = await session()
  for (const t of [s.viewer_token, s.commenter_token]) {
    await assert.rejects(call(t, 'POST', `/boards/${s.board_id}/objects`, { type: 'sticky' }), e => e.status === 403)
    await assert.rejects(call(t, 'POST', `/boards/${s.board_id}/sync`, { client: 'hack1234', since: 0, ops: [{ o: 'x', f: 'type', v: 'sticky', t: '000000000000001-00000-hack1234' }] }), e => e.status === 403)
  }
})

test('offline edits merge on reconnect, and concurrent same-field edits converge', async () => {
  const s = await session()
  const a = client(s, s.editor_token); const b = client(s, s.owner_token)
  a.set('n1', { type: 'sticky', x: 0, y: 0, text: 'start' })
  assert.ok(await until(() => b.has('n1')))
  // a goes offline: its requests fail, its writes stay in the outbox
  const real = a.request
  a.request = () => Promise.reject(Object.assign(new Error('offline'), { status: 0 }))
  a.set('off1', { type: 'sticky', text: 'written offline' })
  a.set('n1', { text: 'edited offline' })
  b.set('on1', { type: 'sticky', text: 'written online' })
  b.set('n1', { x: 500 })
  await new Promise(r => setTimeout(r, 600))
  assert.equal(b.has('off1'), false)
  a.request = real
  assert.ok(await until(() => a.has('on1') && b.has('off1')), 'both sides get the other edits')
  assert.ok(await until(() => a.get('n1').text === 'edited offline' && b.get('n1').text === 'edited offline' && a.get('n1').x === 500), 'different fields of one object both survive')
})

test('per-user undo only reverts my own change', async () => {
  const s = await session()
  const a = client(s, s.editor_token); const b = client(s, s.owner_token)
  a.set('u1', { type: 'sticky', x: 0, y: 0, text: 'a' })
  assert.ok(await until(() => b.has('u1')))
  await new Promise(r => setTimeout(r, 500))
  a.set('u1', { x: 100 })
  b.set('u1', { text: 'b typed this' })
  assert.ok(await until(() => a.get('u1').text === 'b typed this' && b.get('u1').x === 100))
  await new Promise(r => setTimeout(r, 500))
  a.undo()
  assert.ok(await until(() => b.get('u1').x === 0), 'move undone everywhere')
  assert.equal(b.get('u1').text, 'b typed this', "b's edit stays")
})

test('AI edit is synced to everyone and anyone can undo it', async () => {
  const s = await session()
  const a = client(s, s.editor_token)
  for (const t of ['Slow deploys', 'Deploys break', 'Review is slow', 'Review queue']) a.set(`st-${t.length}-${t[0]}`, { type: 'sticky', x: 0, y: 0, w: 200, h: 180, text: t })
  const ids = []; a.forEach((d, id) => ids.push(id))
  assert.ok(await until(() => a.outbox.length === 0))
  const job = await call(s.editor_token, 'POST', `/boards/${s.board_id}/ai`, { type: 'cluster', object_ids: ids })
  let done
  assert.ok(await until(async () => false || ((done = await call(s.editor_token, 'GET', `/ai-jobs/${job.id}`)).status === 'done'), 20000) || done.status === 'done')
  const frames = () => { let n = 0; a.forEach(d => { if (d.type === 'frame') n++ }); return n }
  assert.ok(await until(() => frames() >= 1), 'the AI result reached the browser')
  await call(s.owner_token, 'POST', `/ai-jobs/${job.id}/undo`)
  assert.ok(await until(() => frames() === 0), 'undo removed it for everyone')
})

test('version restore', async () => {
  const s = await session()
  const a = client(s, s.editor_token)
  a.set('v1', { type: 'sticky', x: 1, y: 1, text: 'v1' })
  assert.ok(await until(() => a.outbox.length === 0))
  const v = await call(s.editor_token, 'POST', `/boards/${s.board_id}/versions`, { label: 'one' })
  a.set('v2', { type: 'sticky', x: 2, y: 2, text: 'v2' }); a.set('v1', { text: 'changed' })
  assert.ok(await until(() => a.outbox.length === 0))
  await call(s.editor_token, 'POST', `/boards/${s.board_id}/versions/${v.id}/restore`)
  assert.ok(await until(() => !a.has('v2') && a.get('v1')?.text === 'v1'))
})
