// Creates a board with 2,000 objects through the test hooks, then times a cold load
// (what a browser does when it opens the board).   API_URL=https://your-site node scripts/load-test.js
const API = (process.env.API_URL || 'http://127.0.0.1:8000') + '/api'
const N = Number(process.env.N || 2000)
const s = await (await fetch(`${API}/eval/session`, { method: 'POST', headers: { Accept: 'application/json' } })).json()
const h = { Authorization: `Bearer ${s.editor_token}`, 'Content-Type': 'application/json', Accept: 'application/json' }
const types = ['sticky', 'rect', 'ellipse', 'text']
let t = Date.now()
for (let i = 0; i < N; i += 20) {
  await Promise.all(Array.from({ length: Math.min(20, N - i) }, (_, k) => fetch(`${API}/boards/${s.board_id}/objects`, {
    method: 'POST', headers: h,
    body: JSON.stringify({ type: types[(i + k) % 4], x: ((i + k) % 50) * 230, y: Math.floor((i + k) / 50) * 210, w: 200, h: 180, text: `Note ${i + k}` }),
  }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`) })))
}
console.log(`created ${N} objects in ${Date.now() - t} ms`)
t = Date.now()
const res = await fetch(`${API}/boards/${s.board_id}/state`, { headers: h })
const body = await res.text()
console.log(`cold load: ${JSON.parse(body).objects.length} objects in ${Date.now() - t} ms (${body.length} bytes)`)
