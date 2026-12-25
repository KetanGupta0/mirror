// Export and templates. Export works from the Yjs data, so it includes objects that are
// off screen (the canvas only draws what is visible).

function bounds (objs) {
  const shapes = objs.filter(o => o.type !== 'connector')
  if (!shapes.length) return { x: 0, y: 0, w: 800, h: 600 }
  const x1 = Math.min(...shapes.map(o => o.x)) - 40
  const y1 = Math.min(...shapes.map(o => o.y)) - 60
  const x2 = Math.max(...shapes.map(o => o.x + o.w)) + 40
  const y2 = Math.max(...shapes.map(o => o.y + o.h)) + 40
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function wrap (text, width, size) {
  const max = Math.max(4, Math.floor(width / (size * 0.55)))
  const lines = []
  for (const para of String(text || '').split('\n')) {
    let line = ''
    for (const word of para.split(' ')) {
      if ((line + ' ' + word).trim().length > max) { lines.push(line); line = word } else line = (line + ' ' + word).trim()
    }
    lines.push(line)
  }
  return lines
}

export function toSvg (objects) {
  const objs = []
  objects.forEach((m, id) => objs.push({ id, ...m.toJSON() }))
  const b = bounds(objs)
  const byId = Object.fromEntries(objs.map(o => [o.id, o]))
  const order = o => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2)
  const parts = []
  for (const o of objs.sort((a, c) => order(a) - order(c))) {
    if (o.type === 'connector') {
      const a = byId[o.from]; const c = byId[o.to]
      if (!a || !c) continue
      parts.push(`<line x1="${a.x + a.w / 2}" y1="${a.y + a.h / 2}" x2="${c.x + c.w / 2}" y2="${c.y + c.h / 2}" stroke="#475569" stroke-width="2" marker-end="url(#arrow)"/>`)
      continue
    }
    const fill = o.color || { sticky: '#fef08a', rect: '#bfdbfe', ellipse: '#bbf7d0', frame: '#f1f5f9' }[o.type] || 'none'
    if (o.type === 'ellipse') parts.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${fill}" stroke="#334155" stroke-width="1.5"/>`)
    else if (o.type === 'frame') parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="10" fill="${fill}" fill-opacity="0.7" stroke="#94a3b8" stroke-dasharray="8 6"/><text x="${o.x}" y="${o.y - 8}" font-size="16" font-weight="bold">${esc(o.text || 'Frame')}</text>`)
    else if (o.type === 'text') { /* text only */ } else parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="${o.type === 'sticky' ? 4 : 8}" fill="${fill}"${o.type === 'rect' ? ' stroke="#334155" stroke-width="1.5"' : ''}/>`)
    if (o.type !== 'frame' && o.text) {
      const size = o.type === 'text' ? 22 : 17
      const lines = wrap(o.text, o.w - 24, size)
      const tspans = lines.map((l, i) => `<tspan x="${o.x + 12}" dy="${i ? size * 1.2 : size}">${esc(l)}</tspan>`).join('')
      parts.push(`<text x="${o.x + 12}" y="${o.y + 12}" font-size="${size}">${tspans}</text>`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" width="${b.w}" height="${b.h}" font-family="Inter, Arial, sans-serif">` +
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#475569"/></marker></defs>' +
    `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#ffffff"/>${parts.join('')}</svg>`
}

export function download (name, blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function exportSvg (objects, name) {
  download(`${name}.svg`, new Blob([toSvg(objects)], { type: 'image/svg+xml' }))
}

export async function exportPng (objects, name) {
  const svg = toSvg(objects)
  const img = new Image()
  img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  await img.decode()
  const scale = Math.min(2, 8000 / Math.max(img.width, img.height))
  const c = document.createElement('canvas')
  c.width = img.width * scale; c.height = img.height * scale
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  c.toBlob(b => download(`${name}.png`, b), 'image/png')
}

/** PDF through the browser's print dialog ("Save as PDF"), from the same SVG. */
export function exportPdf (objects, name) {
  const w = window.open('', '_blank')
  if (!w) return
  w.document.write(`<!doctype html><title>${esc(name)}</title><style>@page{size:landscape;margin:10mm}body{margin:0}svg{width:100%;height:auto}</style>${toSvg(objects)}<script>onload=()=>print()<\/script>`)
  w.document.close()
}

export const TEMPLATES = {
  retro: {
    label: 'Retrospective',
    frames: [
      { title: 'What went well', color: '#dcfce7', notes: ['Add a note'] },
      { title: 'What to improve', color: '#fee2e2', notes: ['Add a note'] },
      { title: 'Action items', color: '#e0e7ff', notes: ['Owner + action'] },
    ],
  },
  journey: {
    label: 'User journey',
    frames: [
      { title: 'Discover', color: '#f1f5f9', notes: ['Where do they hear about us?'] },
      { title: 'Sign up', color: '#f1f5f9', notes: ['What slows them down?'] },
      { title: 'First use', color: '#f1f5f9', notes: ['First win'] },
      { title: 'Habit', color: '#f1f5f9', notes: ['Why do they come back?'] },
    ],
  },
}

/** Insert a template as one transaction, so one Ctrl+Z removes it. */
export function insertTemplate (Y, doc, objects, key, at, userId) {
  const t = TEMPLATES[key]
  const add = f => {
    const m = new Y.Map()
    for (const [k, v] of Object.entries({ z: Date.now() % 1e9, createdBy: userId, ...f })) m.set(k, v)
    objects.set(crypto.randomUUID(), m)
  }
  doc.transact(() => {
    t.frames.forEach((f, i) => {
      const x = Math.round(at.x + i * 320); const y = Math.round(at.y)
      add({ type: 'frame', x, y, w: 300, h: 520, text: f.title, color: f.color })
      f.notes.forEach((n, k) => add({ type: 'sticky', x: x + 50, y: y + 40 + k * 210, w: 200, h: 180, text: n, color: '#fef08a' }))
    })
    if (key === 'journey') {
      // Arrows between the stages
      const frames = []
      objects.forEach((m, id) => { if (m.get('type') === 'frame' && t.frames.some(f => f.title === m.get('text')) && m.get('y') === Math.round(at.y)) frames.push({ id, x: m.get('x') }) })
      frames.sort((a, b) => a.x - b.x)
      for (let i = 1; i < frames.length; i++) add({ type: 'connector', from: frames[i - 1].id, to: frames[i].id, x: 0, y: 0, w: 0, h: 0, text: '' })
    }
  })
}
