// The board's CRDT, in the browser (and in Node for tests).
//
// State is a map of objects; each object is a map of fields; each field keeps the timestamp of
// the write that set it. A write wins if its timestamp is later (last writer wins per field), and
// the client id inside the timestamp breaks exact ties, so every browser and the server pick the
// same winner no matter the order writes arrive in. Deleting sets the field "_del".
//
// Sync is HTTP polling (the host runs PHP only): every ~0.5 s the browser sends its pending writes
// and asks for everything after the last sequence number it has. Pending writes are kept in local
// storage, so edits made offline are sent, and merged, when the connection comes back.

const pad = (n, w) => String(n).padStart(w, '0')
const parseTs = ts => { const [ms, c] = ts.split('-'); return [Number(ms), Number(c)] }

export function randomId (n = 12) {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)]
  return s
}

export class BoardStore {
  constructor ({ boardId, request, storage = null, client = randomId(), interval = 500, user = null }) {
    this.boardId = boardId
    this.request = request // (method, path, body) => Promise<json>
    this.storage = storage
    this.client = client
    this.interval = interval
    this.user = user
    this.objects = new Map() // id -> { data, clocks }
    this.since = 0
    this.outbox = []
    this.hlc = null
    this.peers = []
    this.ai = []
    this.status = 'connecting'
    this.listeners = {}
    this.undoStack = []; this.redoStack = []
    this.group = null; this.mode = 'normal'; this.lastGroupAt = 0
    this.cursor = null; this.cursorDirty = false
    this.stopped = false
  }

  // ---------- events ----------
  on (ev, fn) { (this.listeners[ev] ||= new Set()).add(fn); return () => this.listeners[ev].delete(fn) }
  emit (ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg) }

  // ---------- reading ----------
  get (id) {
    const o = this.objects.get(id)
    return o && !o.data._del ? o.data : undefined
  }

  has (id) { return this.get(id) !== undefined }

  forEach (fn) { for (const [id, o] of this.objects) if (!o.data._del) fn(o.data, id) }

  get size () { let n = 0; this.forEach(() => n++); return n }

  // ---------- clock ----------
  nextTs (after) {
    const now = Date.now()
    let base = this.hlc
    if (after && (!base || after > base)) base = after
    let ms = now; let c = 0
    if (base) { const [bms, bc] = parseTs(base); if (bms >= now) { ms = bms; c = bc + 1 } }
    this.hlc = `${pad(ms, 15)}-${pad(c, 5)}-${this.client}`
    return this.hlc
  }

  seen (ts) { if (!this.hlc || ts > this.hlc) this.hlc = ts.replace(/-[^-]+$/, `-${this.client}`) }

  // ---------- writing ----------
  /** Group several writes into one undo step (and one change event). */
  transact (fn) {
    if (this.group) return fn()
    this.group = { entries: [], changed: new Set() }
    try { fn() } finally {
      const g = this.group
      this.group = null
      if (g.entries.length) this.recordUndo(g.entries)
      if (g.changed.size) { this.emit('change', g.changed); this.persistSoon(); this.kick() }
    }
  }

  set (id, fields) {
    this.transact(() => {
      const cur = this.objects.get(id)
      if (!cur || cur.data._del) this.write(id, '_del', false, true)
      for (const [f, v] of Object.entries(fields)) if (v !== undefined && f !== '_del') this.write(id, f, v)
    })
  }

  delete (id) { if (this.has(id)) this.transact(() => this.write(id, '_del', true)) }

  write (id, f, v, prevDefault) {
    let o = this.objects.get(id)
    if (!o) { o = { data: {}, clocks: {} }; this.objects.set(id, o) }
    if (o.data[f] === v && o.clocks[f]) return
    const had = f in o.data
    const prev = had ? o.data[f] : prevDefault
    const t = this.nextTs(o.clocks[f])
    o.data[f] = v; o.clocks[f] = t
    this.outbox.push({ o: id, f, v, t })
    this.group.changed.add(id)
    if (had || prevDefault !== undefined) this.group.entries.push({ o: id, f, prev })
  }

  // ---------- per-user undo: only this browser's own writes ----------
  recordUndo (entries) {
    if (this.mode === 'undo') { this.redoStack.push(entries); return }
    if (this.mode === 'redo') { this.undoStack.push(entries); return }
    const now = Date.now()
    // Writes close together (a drag, typing) become one step.
    if (this.undoStack.length && now - this.lastGroupAt < 400) this.undoStack[this.undoStack.length - 1].push(...entries)
    else this.undoStack.push(entries)
    this.lastGroupAt = now
    this.redoStack = []
    this.emit('undo')
  }

  undo () { this.replay(this.undoStack, 'undo') }
  redo () { this.replay(this.redoStack, 'redo') }

  replay (stack, mode) {
    const entries = stack.pop()
    if (!entries) return
    this.mode = mode
    try {
      this.transact(() => {
        for (const e of [...entries].reverse()) this.write(e.o, e.f, e.prev)
      })
    } finally { this.mode = 'normal'; this.lastGroupAt = 0; this.emit('undo') }
  }

  // ---------- merging writes from others ----------
  merge (ops) {
    const changed = new Set()
    for (const op of ops) {
      let o = this.objects.get(op.o)
      if (!o) { o = { data: {}, clocks: {} }; this.objects.set(op.o, o) }
      const cur = o.clocks[op.f]
      if (!cur || op.t > cur) { o.data[op.f] = op.v; o.clocks[op.f] = op.t; changed.add(op.o) }
      this.seen(op.t)
    }
    if (changed.size) { this.emit('change', changed); this.persistSoon() }
  }

  loadState (state) {
    for (const row of state.objects) {
      const ops = Object.keys(row.clocks).map(f => ({ o: row.id, f, v: row.data[f], t: row.clocks[f] }))
      this.merge(ops)
    }
    this.since = Math.max(this.since, state.seq)
  }

  // ---------- network ----------
  async start () {
    this.restore()
    if (this.objects.size) this.emit('change', new Set(this.objects.keys()))
    while (!this.stopped) {
      try {
        if (!this.since) this.loadState(await this.request('GET', `/boards/${this.boardId}/state`))
        await this.tick()
        this.setStatus('connected')
        this.backoff = 0
      } catch (e) {
        if (e.status === 403 || e.status === 404) { this.setStatus('denied'); this.emit('error', e); return }
        this.setStatus('offline')
        this.backoff = Math.min(5000, (this.backoff || 500) * 2)
        await this.sleep(this.backoff)
        continue
      }
      await this.sleep(this.outbox.length ? 50 : this.hidden ? 3000 : this.interval)
    }
  }

  async tick () {
    const sending = this.outbox.slice(0, 1000)
    const body = { client: this.client, since: this.since, ops: sending }
    if (this.cursorDirty) { body.cursor = this.cursor; this.cursorDirty = false } else body.cursor = this.cursor
    const r = await this.request('POST', `/boards/${this.boardId}/sync`, body)
    this.outbox.splice(0, sending.length)
    if (r.reset) { this.since = 0; return }
    this.merge(r.ops)
    this.since = r.seq
    this.peers = r.presence || []
    this.emit('presence', this.peers)
    if (JSON.stringify(r.ai) !== JSON.stringify(this.ai)) { this.ai = r.ai || []; this.emit('ai', this.ai) }
    if (sending.length) this.persistSoon()
    if (r.more) return this.tick()
  }

  setCursor (p) { this.cursor = p; this.cursorDirty = true }
  setStatus (s) { if (s !== this.status) { this.status = s; this.emit('status', s) } }
  kick () { if (this.wake) this.wake() }
  sleep (ms) { return new Promise(res => { const t = setTimeout(() => { this.wake = null; res() }, ms); this.wake = () => { clearTimeout(t); this.wake = null; res() } }) }
  stop () { this.stopped = true; this.kick(); this.persistNow() }

  // ---------- local copy (offline) ----------
  key () { return `mirro:${this.boardId}:${this.user?.id ?? 'anon'}` }

  restore () {
    if (!this.storage) return
    try {
      const s = JSON.parse(this.storage.getItem(this.key()) || 'null')
      if (!s) return
      for (const [id, o] of s.objects) this.objects.set(id, o)
      this.outbox = s.outbox || []
      this.since = s.since || 0
      this.hlc = s.hlc || null
    } catch { /* ignore a broken cache */ }
  }

  persistSoon () {
    if (!this.storage || this.persistTimer) return
    this.persistTimer = setTimeout(() => { this.persistTimer = null; this.persistNow() }, 800)
  }

  persistNow () {
    if (!this.storage) return
    try {
      this.storage.setItem(this.key(), JSON.stringify({ objects: [...this.objects], outbox: this.outbox, since: this.since, hlc: this.hlc }))
    } catch { /* storage full: keep working in memory */ }
  }
}
