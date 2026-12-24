// Mirro sync server: HTTP routes + WebSocket realtime on one port.
import http from 'node:http'
import express from 'express'
import { attachRealtime } from './realtime.js'
import { getBoard, touch, startJanitor, flushAll, OBJECT_TYPES, RestOrigin } from './boards.js'
import { boardExists } from './db.js'
import { userFromToken, roleFor, atLeast, bearer } from './auth.js'
import { q } from './db.js'

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))

app.get('/health', (_req, res) => res.json({ ok: true }))

// ---- auth helper for public routes: Bearer token + role on this board ----
function board (needed) {
  return async (req, res, next) => {
    try {
      const id = req.params.boardId
      if (!(await boardExists(id))) return res.status(404).json({ message: 'Board not found' })
      const user = await userFromToken(bearer(req))
      if (!user) return res.status(401).json({ message: 'Unauthenticated' })
      const role = await roleFor(user.id, id)
      if (!role) return res.status(403).json({ message: 'No access to this board' })
      if (!atLeast(role, needed)) return res.status(403).json({ message: `Needs ${needed} role, you are ${role}` })
      req.user = user
      req.role = role
      req.board = touch(await getBoard(id))
      next()
    } catch (e) { next(e) }
  }
}

// ---- objects API (contest test hooks). Same CRDT as the canvas, so browsers update live ----
app.get('/api/boards/:boardId/objects', board('viewer'), (req, res) => {
  res.json({ objects: req.board.list() })
})

app.post('/api/boards/:boardId/objects', board('editor'), (req, res) => {
  const b = req.body || {}
  if (!OBJECT_TYPES.includes(b.type)) return res.status(422).json({ message: `type must be one of ${OBJECT_TYPES.join(', ')}` })
  const id = req.board.create({ ...b, createdBy: req.user.id }, new RestOrigin(req.user.id))
  res.status(201).json({ id })
})

app.patch('/api/boards/:boardId/objects/:objectId', board('editor'), (req, res) => {
  const ok = req.board.update(req.params.objectId, req.body || {}, new RestOrigin(req.user.id))
  if (!ok) return res.status(404).json({ message: 'Object not found' })
  res.json({ id: req.params.objectId })
})

app.delete('/api/boards/:boardId/objects/:objectId', board('editor'), (req, res) => {
  const objs = req.board.objects
  if (!objs.has(req.params.objectId)) return res.status(404).json({ message: 'Object not found' })
  req.board.doc.transact(() => objs.delete(req.params.objectId), new RestOrigin(req.user.id))
  res.status(204).end()
})

// ---- version history ----
app.get('/api/boards/:boardId/versions', board('viewer'), async (req, res) => {
  const r = await q(
    `select v.id, v.label, v.object_count, v.created_at, u.name as created_by
     from board_versions v left join users u on u.id = v.created_by
     where v.board_id = $1 order by v.id desc limit 50`, [req.params.boardId])
  res.json({ versions: r.rows })
})

app.post('/api/boards/:boardId/versions', board('editor'), async (req, res) => {
  const label = String(req.body?.label || '').slice(0, 120) || null
  res.status(201).json(await req.board.saveVersion(label, req.user.id))
})

app.post('/api/boards/:boardId/versions/:versionId/restore', board('editor'), async (req, res) => {
  const r = await q('select data from board_versions where id = $1 and board_id = $2', [req.params.versionId, req.params.boardId])
  if (!r.rowCount) return res.status(404).json({ message: 'Version not found' })
  // Save the current state first, so a restore can always be taken back.
  await req.board.saveVersion(`Before restoring #${req.params.versionId}`, req.user.id)
  req.board.restore(r.rows[0].data, req.params.versionId)
  res.json({ ok: true, objects: req.board.objects.size })
})

// ---- internal routes for the API / AI worker (shared secret, not routed publicly) ----
function internal (req, res, next) {
  if (req.get('X-Internal-Secret') !== (process.env.SYNC_INTERNAL_SECRET || 'change-me')) return res.status(403).json({ message: 'Forbidden' })
  next()
}
app.get('/internal/boards/:boardId/objects', internal, async (req, res) => {
  res.json({ objects: (await getBoard(req.params.boardId)).list() })
})
app.post('/internal/boards/:boardId/ai-apply', internal, async (req, res) => {
  const b = touch(await getBoard(req.params.boardId))
  const r = await q('select u.name from ai_jobs j join users u on u.id = j.user_id where j.id = $1', [req.body.job_id])
  res.json(b.applyAi(req.body.job_id, req.body.ops || [], r.rows[0]?.name || 'AI'))
})
app.post('/internal/boards/:boardId/ai-undo', internal, async (req, res) => {
  const b = touch(await getBoard(req.params.boardId))
  const r = await q('select result from ai_jobs where id = $1', [req.body.job_id])
  b.undoAi(req.body.job_id, r.rows[0]?.result)
  res.json({ ok: true })
})

app.use((err, _req, res, _next) => {
  console.error('[http]', err)
  res.status(500).json({ message: 'Server error' })
})

const server = http.createServer(app)
attachRealtime(server)
startJanitor()

const port = Number(process.env.PORT || 4000)
server.listen(port, () => console.log(`mirro-sync listening on :${port}`))

// Save everything on shutdown (deploys restart the process).
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await flushAll().catch(() => {})
    process.exit(0)
  })
}
