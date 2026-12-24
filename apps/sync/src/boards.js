// One live Y.Doc per open board. All edits (browsers, REST test hooks, AI worker, restores)
// go through this document, so the CRDT is the single source of truth.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { randomUUID } from 'node:crypto'
import { loadBoardState, appendUpdate, compact, q } from './db.js'

export const OBJECT_TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']
const COMPACT_EVERY = Number(process.env.COMPACT_EVERY || 300)
const FIELDS = ['type', 'x', 'y', 'w', 'h', 'text', 'color', 'from', 'to', 'z', 'rotation', 'fontSize', 'createdBy', 'aiJob']

/** Origins tell us who made a transaction: needed for per-user and AI undo. */
export class RestOrigin { constructor (userId) { this.userId = userId } }
export class AiOrigin { constructor (jobId) { this.jobId = jobId } }
export class RestoreOrigin { constructor (versionId) { this.versionId = versionId } }

const boards = new Map() // boardId -> Promise<Board>

class Board {
  constructor (id) {
    this.id = id
    this.doc = new Y.Doc({ gc: true })
    this.awareness = new Awareness(this.doc)
    this.awareness.setLocalState(null) // the server itself has no cursor
    this.conns = new Map() // ws -> { user, role, readOnly, clientIds:Set }
    this.saveChain = Promise.resolve()
    this.lastSeq = 0
    this.sinceCompact = 0
    this.aiUndo = new Map() // jobId -> Y.UndoManager (kept for the life of the process)
  }

  get objects () { return this.doc.getMap('objects') }
  get aiLog () { return this.doc.getArray('aiLog') }

  async load () {
    const { snapshot, updates } = await loadBoardState(this.id)
    if (snapshot) Y.applyUpdate(this.doc, snapshot, 'load')
    for (const u of updates) Y.applyUpdate(this.doc, u.data, 'load')
    this.lastSeq = updates.length ? Number(updates.at(-1).seq) : 0
    this.sinceCompact = updates.length
    // Every later change is appended to board_updates, in order.
    this.doc.on('update', (update, origin) => {
      if (origin === 'load') return
      this.saveChain = this.saveChain.then(async () => {
        this.lastSeq = await appendUpdate(this.id, update)
        if (++this.sinceCompact >= COMPACT_EVERY) await this.compact()
      }).catch(err => console.error('[persist]', this.id, err.message))
    })
    return this
  }

  /** Snapshot compaction: write the whole state once, delete the small updates it covers. */
  async compact () {
    if (!this.lastSeq) return
    await compact(this.id, Y.encodeStateAsUpdate(this.doc), this.lastSeq)
    this.sinceCompact = 0
  }

  list () {
    const out = []
    this.objects.forEach((m, id) => { out.push({ id, ...m.toJSON() }) })
    return out
  }

  create (fields, origin) {
    const id = randomUUID()
    this.doc.transact(() => { this.objects.set(id, toYMap(fields)) }, origin)
    return id
  }

  update (id, fields, origin) {
    const m = this.objects.get(id)
    if (!m) return false
    this.doc.transact(() => { for (const [k, v] of Object.entries(clean(fields))) if (k !== 'type') m.set(k, v) }, origin)
    return true
  }

  /**
   * Apply an AI result as ONE transaction with an AiOrigin. A dedicated UndoManager
   * that only tracks this origin can later reverse exactly these changes, while
   * edits other people made afterwards are kept.
   */
  applyAi (jobId, ops, by) {
    const origin = new AiOrigin(jobId)
    const um = new Y.UndoManager(this.objects, { trackedOrigins: new Set([origin]), captureTimeout: 0 })
    const refs = {}
    const created = []
    const previous = {}
    this.doc.transact(() => {
      for (const op of ops) {
        if (op.op === 'create') {
          const o = { ...op.object, aiJob: jobId }
          if (o.type === 'connector') { o.from = refs[o.fromRef] ?? o.from; o.to = refs[o.toRef] ?? o.to }
          delete o.fromRef; delete o.toRef
          if (!OBJECT_TYPES.includes(o.type)) continue
          const id = randomUUID()
          this.objects.set(id, toYMap(o))
          if (op.ref) refs[op.ref] = id
          created.push(id)
        } else if (op.op === 'update') {
          const m = this.objects.get(op.id)
          if (!m) continue
          previous[op.id] = Object.fromEntries(Object.keys(op.fields).map(k => [k, m.get(k)]))
          for (const [k, v] of Object.entries(clean(op.fields))) m.set(k, v)
        }
      }
    }, origin)
    um.stopCapturing()
    this.aiUndo.set(jobId, um)
    // The AI log lives in the document too, so every browser sees the "Undo AI edit" toast.
    this.doc.transact(() => {
      this.aiLog.push([{ jobId, by, at: Date.now(), created: created.length, updated: Object.keys(previous).length, undone: false }])
    }, 'ai-log')
    return { created, previous }
  }

  undoAi (jobId, fallback) {
    const um = this.aiUndo.get(jobId)
    if (um && um.undoStack.length) {
      um.undo()
    } else if (fallback) {
      // After a server restart the UndoManager is gone: reverse from the stored result instead.
      this.doc.transact(() => {
        for (const id of fallback.created || []) this.objects.delete(id)
        for (const [id, f] of Object.entries(fallback.previous || {})) {
          const m = this.objects.get(id)
          if (m) for (const [k, v] of Object.entries(f)) m.set(k, v)
        }
      }, new AiOrigin(jobId))
    }
    this.doc.transact(() => {
      const arr = this.aiLog.toArray()
      const i = arr.findIndex(e => e.jobId === jobId)
      if (i >= 0) { this.aiLog.delete(i, 1); this.aiLog.insert(i, [{ ...arr[i], undone: true }]) }
    }, 'ai-log')
  }

  /** Restoring a version is a normal edit: it is synced to everyone and can itself be undone. */
  restore (versionState, versionId) {
    const old = new Y.Doc()
    Y.applyUpdate(old, versionState)
    const target = old.getMap('objects')
    this.doc.transact(() => {
      for (const id of [...this.objects.keys()]) if (!target.has(id)) this.objects.delete(id)
      target.forEach((m, id) => {
        const want = m.toJSON()
        const cur = this.objects.get(id)
        if (!cur) { this.objects.set(id, toYMap(want)); return }
        for (const [k, v] of Object.entries(want)) if (cur.get(k) !== v) cur.set(k, v)
        for (const k of [...cur.keys()]) if (!(k in want)) cur.delete(k)
      })
    }, new RestoreOrigin(versionId))
  }

  async saveVersion (label, userId) {
    const state = Y.encodeStateAsUpdate(this.doc)
    const r = await q(
      'insert into board_versions (board_id, label, data, object_count, created_by) values ($1, $2, $3, $4, $5) returning id, label, object_count, created_at',
      [this.id, label, Buffer.from(state), this.objects.size, userId])
    return r.rows[0]
  }
}

export function clean (fields) {
  const out = {}
  for (const [k, v] of Object.entries(fields || {})) {
    if (!FIELDS.includes(k) || v === undefined) continue
    if (['x', 'y', 'w', 'h', 'z', 'rotation', 'fontSize'].includes(k)) {
      const n = Number(v)
      if (Number.isFinite(n)) out[k] = n
    } else if (k === 'text') out[k] = String(v ?? '').slice(0, 5000)
    else out[k] = v
  }
  return out
}

function toYMap (fields) {
  const m = new Y.Map()
  const c = clean(fields)
  for (const k of ['x', 'y', 'w', 'h']) if (c[k] === undefined) c[k] = 0
  if (c.text === undefined) c.text = ''
  for (const [k, v] of Object.entries(c)) m.set(k, v)
  return m
}

export async function getBoard (id) {
  if (!boards.has(id)) {
    const p = new Board(id).load()
    boards.set(id, p)
    p.catch(() => boards.delete(id))
  }
  return boards.get(id)
}

/** Free memory for boards nobody has open, after saving a compacted snapshot. */
export function startJanitor () {
  setInterval(async () => {
    for (const [id, p] of boards) {
      const b = await p
      if (b.conns.size === 0 && Date.now() - (b.lastTouched || 0) > 5 * 60_000) {
        await b.saveChain
        if (b.sinceCompact > 0) await b.compact().catch(() => {})
        boards.delete(id)
      }
    }
  }, 60_000).unref()
}

/** On shutdown: wait for pending writes and compact every open board. */
export async function flushAll () {
  for (const p of boards.values()) {
    const b = await p
    await b.saveChain
    if (b.sinceCompact > 0) await b.compact()
  }
}

export function touch (b) { b.lastTouched = Date.now(); return b }
