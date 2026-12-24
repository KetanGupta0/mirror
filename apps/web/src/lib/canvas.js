// Konva renderer for the board. It never owns the data: it reads the Yjs map of objects,
// draws it, and turns user gestures (create, drag, resize, connect) into Yjs edits.
import Konva from 'konva'
import * as Y from 'yjs'

Konva.pixelRatio = Math.min(window.devicePixelRatio || 1, 2)

const DEFAULTS = {
  sticky: { w: 200, h: 180, color: '#fef08a' },
  rect: { w: 200, h: 110, color: '#bfdbfe' },
  ellipse: { w: 180, h: 120, color: '#bbf7d0' },
  text: { w: 260, h: 60, color: 'transparent' },
  frame: { w: 640, h: 420, color: '#f1f5f9' },
}
const MIN = 30

export class CanvasView {
  constructor (container, { doc, objects, awareness, readOnly, onSelect, onEditText, onView }) {
    this.doc = doc
    this.objects = objects
    this.awareness = awareness
    this.readOnly = readOnly
    this.onSelect = onSelect || (() => {})
    this.onEditText = onEditText || (() => {})
    this.onView = onView || (() => {})
    this.tool = 'select'
    this.selected = new Set()
    this.nodes = new Map() // id -> Konva node
    this.spaceDown = false

    this.stage = new Konva.Stage({ container, width: container.clientWidth, height: container.clientHeight })
    this.grid = new Konva.Layer({ listening: false })
    this.layer = new Konva.Layer()
    this.ui = new Konva.Layer()
    this.cursorLayer = new Konva.Layer({ listening: false })
    this.stage.add(this.grid, this.layer, this.ui, this.cursorLayer)

    this.tr = new Konva.Transformer({ rotateEnabled: false, ignoreStroke: true, keepRatio: false, borderStroke: '#4f46e5', anchorStroke: '#4f46e5', anchorSize: 9 })
    this.marquee = new Konva.Rect({ fill: 'rgba(79,70,229,0.08)', stroke: '#4f46e5', strokeWidth: 1, visible: false })
    this.preview = new Konva.Arrow({ stroke: '#4f46e5', fill: '#4f46e5', dash: [6, 4], visible: false, listening: false })
    this.ui.add(this.tr, this.marquee, this.preview)

    this.bindStage()
    this.resizeObserver = new ResizeObserver(() => this.fit(container))
    this.resizeObserver.observe(container)

    this.pending = false
    this.objects.observeDeep(() => this.schedule())
    this.awareness.on('change', () => this.drawCursors())
    this.drawGrid()
    this.schedule()
  }

  destroy () {
    this.resizeObserver.disconnect()
    this.stage.destroy()
  }

  fit (container) {
    this.stage.size({ width: container.clientWidth, height: container.clientHeight })
    this.drawGrid(); this.cull()
  }

  setTool (t) {
    this.tool = t
    this.stage.container().style.cursor = t === 'hand' ? 'grab' : t === 'select' ? 'default' : 'crosshair'
    this.syncDraggable()
  }

  setReadOnly (ro) { this.readOnly = ro; this.syncDraggable() }

  // ---------- coordinates ----------
  world (p = this.stage.getPointerPosition()) {
    const s = this.stage.scaleX()
    return { x: (p.x - this.stage.x()) / s, y: (p.y - this.stage.y()) / s }
  }

  viewportCenter () {
    return this.world({ x: this.stage.width() / 2, y: this.stage.height() / 2 })
  }

  viewRect () {
    const s = this.stage.scaleX()
    return { x: -this.stage.x() / s, y: -this.stage.y() / s, w: this.stage.width() / s, h: this.stage.height() / s }
  }

  zoomBy (factor, around = { x: this.stage.width() / 2, y: this.stage.height() / 2 }) {
    const old = this.stage.scaleX()
    const s = Math.min(4, Math.max(0.05, old * factor))
    const w = { x: (around.x - this.stage.x()) / old, y: (around.y - this.stage.y()) / old }
    this.stage.scale({ x: s, y: s })
    this.stage.position({ x: around.x - w.x * s, y: around.y - w.y * s })
    this.afterView()
  }

  zoomToFit () {
    const list = [...this.nodes.values()].filter(n => n.getAttr('objType') !== 'connector')
    if (!list.length) return
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    for (const n of list) {
      const o = n.getAttr('data')
      x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y); x2 = Math.max(x2, o.x + o.w); y2 = Math.max(y2, o.y + o.h)
    }
    const pad = 60
    const s = Math.min(2, Math.max(0.05, Math.min(this.stage.width() / (x2 - x1 + pad * 2), this.stage.height() / (y2 - y1 + pad * 2))))
    this.stage.scale({ x: s, y: s })
    this.stage.position({ x: -(x1 - pad) * s, y: -(y1 - pad) * s })
    this.afterView()
  }

  afterView () {
    this.drawGrid(); this.cull(); this.drawCursors()
    this.onView({ scale: this.stage.scaleX() })
  }

  // ---------- rendering ----------
  schedule () {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; this.render() })
  }

  render () {
    const seen = new Set()
    const items = []
    this.objects.forEach((m, id) => {
      const o = { id, ...m.toJSON() }
      seen.add(id)
      items.push(o)
    })
    for (const [id, node] of this.nodes) {
      if (!seen.has(id)) { node.destroy(); this.nodes.delete(id); this.selected.delete(id) }
    }
    // Frames at the back, then shapes by z, connectors on top of frames but under shapes' text.
    const rank = o => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2)
    items.sort((a, b) => rank(a) - rank(b) || (a.z || 0) - (b.z || 0) || (a.id < b.id ? -1 : 1))
    for (const o of items) {
      if (o.type === 'connector') continue
      let node = this.nodes.get(o.id)
      if (!node || node.getAttr('objType') !== o.type) {
        node?.destroy()
        node = this.makeNode(o)
        this.nodes.set(o.id, node)
        this.layer.add(node)
      }
      if (!node.isDragging()) this.updateNode(node, o)
    }
    for (const o of items) {
      if (o.type !== 'connector') continue
      let node = this.nodes.get(o.id)
      if (!node) { node = this.makeConnector(o); this.nodes.set(o.id, node); this.layer.add(node) }
      node.setAttr('data', o)
    }
    items.forEach((o, i) => this.nodes.get(o.id)?.zIndex(i))
    this.updateConnectors()
    this.refreshSelection()
    this.cull()
  }

  makeNode (o) {
    const g = new Konva.Group({ id: o.id, name: 'obj', objType: o.type })
    if (o.type === 'ellipse') g.add(new Konva.Ellipse({ name: 'shape', stroke: '#334155', strokeWidth: 1.5 }))
    else g.add(new Konva.Rect({ name: 'shape' }))
    g.add(new Konva.Text({ name: 'label', fontFamily: 'Inter, system-ui, sans-serif', fill: '#0f172a', listening: false, perfectDrawEnabled: false }))
    g.on('dblclick dbltap', () => { if (!this.readOnly) this.onEditText(o.id) })
    g.on('dragstart', () => this.dragStart(g))
    g.on('dragmove', () => this.dragMove(g))
    g.on('dragend', () => this.dragEnd(g))
    g.on('transformend', () => this.transformEnd(g))
    g.on('mousedown touchstart', e => this.nodeDown(e, g))
    g.on('mouseup touchend', e => this.nodeUp(e, g))
    g.draggable(this.canDrag())
    return g
  }

  updateNode (g, o) {
    const d = { ...DEFAULTS[o.type], ...o }
    g.setAttr('data', d)
    g.position({ x: d.x, y: d.y })
    g.scale({ x: 1, y: 1 })
    const shape = g.findOne('.shape')
    const label = g.findOne('.label')
    if (o.type === 'ellipse') {
      shape.setAttrs({ x: d.w / 2, y: d.h / 2, radiusX: d.w / 2, radiusY: d.h / 2, fill: d.color })
    } else if (o.type === 'frame') {
      shape.setAttrs({ width: d.w, height: d.h, fill: d.color, opacity: 0.7, stroke: '#94a3b8', strokeWidth: 1.5, dash: [8, 6], cornerRadius: 10 })
    } else if (o.type === 'sticky') {
      shape.setAttrs({ width: d.w, height: d.h, fill: d.color, cornerRadius: 4, shadowColor: '#000', shadowOpacity: 0.12, shadowBlur: 8, shadowOffsetY: 3, shadowForStrokeEnabled: false })
    } else if (o.type === 'text') {
      shape.setAttrs({ width: d.w, height: d.h, fill: 'rgba(0,0,0,0.001)' })
    } else {
      shape.setAttrs({ width: d.w, height: d.h, fill: d.color, stroke: '#334155', strokeWidth: 1.5, cornerRadius: 8 })
    }
    if (o.type === 'frame') {
      label.setAttrs({ text: d.text || 'Frame', x: 0, y: -26, width: d.w, height: 24, fontSize: 16, fontStyle: 'bold', align: 'left', verticalAlign: 'bottom', padding: 0 })
    } else {
      const center = o.type === 'rect' || o.type === 'ellipse'
      label.setAttrs({
        text: d.text || '', x: 0, y: 0, width: d.w, height: d.h, padding: 12,
        fontSize: d.fontSize || (o.type === 'text' ? 22 : 17), align: center ? 'center' : 'left',
        verticalAlign: center ? 'middle' : 'top', ellipsis: true, wrap: 'word', fontStyle: 'normal',
      })
    }
  }

  makeConnector (o) {
    const g = new Konva.Group({ id: o.id, name: 'obj', objType: 'connector' })
    g.add(new Konva.Arrow({ name: 'arrow', stroke: '#475569', fill: '#475569', strokeWidth: 2, pointerLength: 10, pointerWidth: 10, hitStrokeWidth: 14 }))
    g.add(new Konva.Text({ name: 'label', fontSize: 13, fill: '#334155', listening: false }))
    g.on('mousedown touchstart', e => this.nodeDown(e, g))
    g.setAttr('data', o)
    return g
  }

  /** Arrows run between the edges of the two objects they link, so they follow every move. */
  updateConnectors () {
    for (const node of this.nodes.values()) {
      if (node.getAttr('objType') !== 'connector') continue
      const o = node.getAttr('data')
      const a = this.boxOf(o.from); const b = this.boxOf(o.to)
      if (!a || !b) { node.visible(false); continue }
      const p1 = edgePoint(a, center(b)); const p2 = edgePoint(b, center(a))
      node.findOne('.arrow').points([p1.x, p1.y, p2.x, p2.y])
      node.findOne('.label').setAttrs({ text: o.text || '', x: (p1.x + p2.x) / 2 + 6, y: (p1.y + p2.y) / 2 - 18 })
      node.setAttr('ends', [a, b])
    }
  }

  boxOf (id) {
    const n = this.nodes.get(id)
    if (!n || n.getAttr('objType') === 'connector') return null
    const d = n.getAttr('data')
    return { x: n.x(), y: n.y(), w: d.w * n.scaleX(), h: d.h * n.scaleY() }
  }

  /** Only draw what is on screen: keeps 2,000+ objects smooth. */
  cull () {
    const v = this.viewRect()
    const m = 200 / this.stage.scaleX()
    const inView = b => b.x + b.w > v.x - m && b.x < v.x + v.w + m && b.y + b.h > v.y - m && b.y < v.y + v.h + m
    for (const n of this.nodes.values()) {
      if (n.getAttr('objType') === 'connector') {
        const ends = n.getAttr('ends')
        n.visible(!!ends && (inView(ends[0]) || inView(ends[1])))
      } else {
        n.visible(inView(this.boxOf(n.id())))
      }
    }
    this.layer.batchDraw()
  }

  drawGrid () {
    this.grid.destroyChildren()
    const s = this.stage.scaleX()
    if (s < 0.3) { this.grid.batchDraw(); return }
    const v = this.viewRect()
    const step = 40
    const x0 = Math.floor(v.x / step) * step; const y0 = Math.floor(v.y / step) * step
    const dots = new Konva.Shape({
      sceneFunc: (ctx) => {
        ctx.fillStyle = '#cbd5e1'
        const r = 1.2 / s
        for (let x = x0; x < v.x + v.w; x += step) for (let y = y0; y < v.y + v.h; y += step) ctx.fillRect(x - r, y - r, r * 2, r * 2)
      },
    })
    this.grid.add(dots) // the stage transform (pan/zoom) applies to this layer too
    this.grid.batchDraw()
  }

  drawCursors () {
    this.cursorLayer.destroyChildren()
    const me = this.awareness.clientID
    const s = this.stage.scaleX()
    this.awareness.getStates().forEach((st, id) => {
      if (id === me || !st.cursor || !st.user) return
      const g = new Konva.Group({ x: st.cursor.x, y: st.cursor.y, scale: { x: 1 / s, y: 1 / s } })
      g.add(new Konva.Line({ points: [0, 0, 0, 18, 5, 13, 12, 13], closed: true, fill: st.user.color, stroke: '#fff', strokeWidth: 1 }))
      const t = new Konva.Text({ text: st.user.name, x: 12, y: 16, fontSize: 12, fill: '#fff', padding: 4 })
      g.add(new Konva.Rect({ x: 12, y: 16, width: t.width(), height: t.height(), fill: st.user.color, cornerRadius: 4 }), t)
      this.cursorLayer.add(g)
    })
    this.cursorLayer.batchDraw()
  }

  // ---------- selection ----------
  select (ids) {
    this.selected = new Set(ids)
    this.refreshSelection()
    this.onSelect([...this.selected])
  }

  refreshSelection () {
    const nodes = [...this.selected].map(id => this.nodes.get(id)).filter(n => n && n.getAttr('objType') !== 'connector')
    this.tr.nodes(this.readOnly ? [] : nodes)
    for (const n of this.nodes.values()) {
      if (n.getAttr('objType') === 'connector') n.findOne('.arrow').stroke(this.selected.has(n.id()) ? '#4f46e5' : '#475569')
    }
    this.ui.batchDraw()
  }

  canDrag () { return !this.readOnly && this.tool === 'select' }

  syncDraggable () {
    for (const n of this.nodes.values()) if (n.getAttr('objType') !== 'connector') n.draggable(this.canDrag())
    this.stage.draggable(this.tool === 'hand' || this.spaceDown)
  }

  // ---------- gestures ----------
  nodeDown (e, g) {
    if (this.tool === 'connector' && !this.readOnly && g.getAttr('objType') !== 'connector') {
      e.cancelBubble = true
      this.connectFrom = g.id()
      return
    }
    if (this.tool !== 'select') return
    e.cancelBubble = true
    const id = g.id()
    if (e.evt.shiftKey) {
      const next = new Set(this.selected)
      next.has(id) ? next.delete(id) : next.add(id)
      this.select(next)
    } else if (!this.selected.has(id)) {
      this.select([id])
    }
  }

  nodeUp (e, g) {
    if (this.tool === 'connector' && this.connectFrom && g.id() !== this.connectFrom) {
      e.cancelBubble = true
      this.create({ type: 'connector', from: this.connectFrom, to: g.id(), x: 0, y: 0, w: 0, h: 0, text: '' })
    }
  }

  dragStart (g) {
    // Moving a frame carries the objects inside it; moving a selection moves all of it.
    const moving = new Set(this.selected.has(g.id()) ? this.selected : [g.id()])
    if (g.getAttr('objType') === 'frame') {
      const f = this.boxOf(g.id())
      for (const n of this.nodes.values()) {
        const b = this.boxOf(n.id())
        if (b && n !== g && b.x >= f.x && b.y >= f.y && b.x + b.w <= f.x + f.w && b.y + b.h <= f.y + f.h) moving.add(n.id())
      }
    }
    this.drag = { lead: g, start: { x: g.x(), y: g.y() }, others: [...moving].filter(id => id !== g.id()).map(id => this.nodes.get(id)).filter(Boolean).map(n => ({ n, x: n.x(), y: n.y() })), lastWrite: 0 }
  }

  dragMove (g) {
    if (!this.drag) return
    const dx = g.x() - this.drag.start.x; const dy = g.y() - this.drag.start.y
    for (const o of this.drag.others) o.n.position({ x: o.x + dx, y: o.y + dy })
    this.updateConnectors()
    // Write positions while dragging (throttled) so others see the move live.
    const now = performance.now()
    if (now - this.drag.lastWrite > 50) { this.drag.lastWrite = now; this.writePositions() }
  }

  dragEnd () { this.writePositions(); this.drag = null }

  writePositions () {
    if (!this.drag) return
    const list = [this.drag.lead, ...this.drag.others.map(o => o.n)]
    this.doc.transact(() => {
      for (const n of list) {
        const m = this.objects.get(n.id())
        if (m) { m.set('x', Math.round(n.x())); m.set('y', Math.round(n.y())) }
      }
    })
  }

  transformEnd () {
    this.doc.transact(() => {
      for (const n of this.tr.nodes()) {
        const m = this.objects.get(n.id())
        if (!m) continue
        const d = n.getAttr('data')
        m.set('x', Math.round(n.x())); m.set('y', Math.round(n.y()))
        m.set('w', Math.max(MIN, Math.round(d.w * n.scaleX()))); m.set('h', Math.max(MIN, Math.round(d.h * n.scaleY())))
      }
    })
  }

  create (fields) {
    const id = crypto.randomUUID()
    {
      const m = new Y.Map()
      const z = Date.now() % 1e9
      for (const [k, v] of Object.entries({ ...DEFAULTS[fields.type], z, createdBy: this.awareness.getLocalState()?.user?.id, ...fields })) m.set(k, v)
      this.objects.set(id, m)
      this.connectFrom = null
      this.setTool('select')
      this.onToolReset?.()
      requestAnimationFrame(() => {
        this.select([id])
        if (['sticky', 'text', 'rect', 'ellipse', 'frame'].includes(fields.type)) this.onEditText(id)
      })
    }
    return id
  }

  bindStage () {
    const st = this.stage
    st.on('wheel', e => {
      e.evt.preventDefault()
      if (e.evt.ctrlKey || e.evt.metaKey) {
        this.zoomBy(Math.exp(-e.evt.deltaY * 0.01), st.getPointerPosition())
      } else {
        st.position({ x: st.x() - e.evt.deltaX, y: st.y() - e.evt.deltaY })
        this.afterView()
      }
    })
    st.on('dragmove', e => { if (e.target === st) this.afterView() })

    st.on('mousedown touchstart', e => {
      if (this.readOnly) return
      const p = this.world()
      if (['sticky', 'rect', 'ellipse', 'text', 'frame'].includes(this.tool)) {
        const d = DEFAULTS[this.tool]
        this.create({ type: this.tool, x: Math.round(p.x - d.w / 2), y: Math.round(p.y - d.h / 2), text: '' })
        return
      }
      if (this.tool === 'select' && e.target === st) {
        if (!e.evt.shiftKey) this.select([])
        this.marqueeStart = p
        this.marquee.setAttrs({ x: p.x, y: p.y, width: 0, height: 0, visible: true })
      }
    })

    st.on('mousemove touchmove', () => {
      const p = this.world()
      this.awareness.setLocalStateField('cursor', { x: Math.round(p.x), y: Math.round(p.y) })
      if (this.marqueeStart) {
        const a = this.marqueeStart
        this.marquee.setAttrs({ x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), width: Math.abs(p.x - a.x), height: Math.abs(p.y - a.y) })
        this.ui.batchDraw()
      }
      if (this.connectFrom) {
        const a = this.boxOf(this.connectFrom)
        if (a) { const c = center(a); this.preview.setAttrs({ points: [c.x, c.y, p.x, p.y], visible: true }); this.ui.batchDraw() }
      }
    })

    st.on('mouseup touchend', () => {
      if (this.marqueeStart) {
        const box = { x: this.marquee.x(), y: this.marquee.y(), w: this.marquee.width(), h: this.marquee.height() }
        if (box.w > 3 || box.h > 3) {
          const hits = new Set(this.selected)
          for (const n of this.nodes.values()) {
            const b = this.boxOf(n.id())
            if (b && b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h) hits.add(n.id())
          }
          this.select(hits)
        }
        this.marqueeStart = null
        this.marquee.visible(false); this.ui.batchDraw()
      }
      if (this.connectFrom) { this.preview.visible(false); this.ui.batchDraw(); setTimeout(() => { this.connectFrom = null }, 0) }
    })

    st.container().addEventListener('mouseleave', () => this.awareness.setLocalStateField('cursor', null))
    window.addEventListener('keydown', this.onKeyDown = e => {
      if (e.code === 'Space' && !isTyping(e) && !this.spaceDown) { this.spaceDown = true; this.syncDraggable(); st.container().style.cursor = 'grab' }
    })
    window.addEventListener('keyup', this.onKeyUp = e => {
      if (e.code === 'Space') { this.spaceDown = false; this.syncDraggable(); this.setTool(this.tool) }
    })
  }

  /** Screen rectangle of an object, for placing the text editor over it. */
  screenBox (id) {
    const b = this.boxOf(id)
    if (!b) return null
    const s = this.stage.scaleX()
    const r = this.stage.container().getBoundingClientRect()
    return { left: r.left + this.stage.x() + b.x * s, top: r.top + this.stage.y() + b.y * s, width: b.w * s, height: b.h * s, scale: s }
  }
}

function center (b) { return { x: b.x + b.w / 2, y: b.y + b.h / 2 } }
function edgePoint (b, toward) {
  const c = center(b)
  const dx = toward.x - c.x; const dy = toward.y - c.y
  if (!dx && !dy) return c
  const sx = (b.w / 2) / Math.abs(dx || 1e-9); const sy = (b.h / 2) / Math.abs(dy || 1e-9)
  const t = Math.min(sx, sy)
  return { x: c.x + dx * t, y: c.y + dy * t }
}
function isTyping (e) { return ['INPUT', 'TEXTAREA'].includes(e.target?.tagName) }
