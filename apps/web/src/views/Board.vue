<template>
  <div class="board">
    <header class="top">
      <router-link to="/" class="logo">Mirro</router-link>
      <strong class="name">{{ info?.board?.name || 'Board' }}</strong>
      <span class="badge">{{ role }}</span>
      <span class="status" :class="status">{{ statusText }}</span>
      <div class="people">
        <span v-for="p in present" :key="p.client" class="avatar" :style="{ background: p.color }" :title="p.name">{{ p.name[0] }}</span>
      </div>
      <button v-if="role === 'owner'" @click="panel = 'share'">Share</button>
      <select class="menu" @change="exportAs($event)"><option value="">Export</option><option value="png">PNG</option><option value="svg">SVG</option><option value="pdf">PDF</option></select>
      <select v-if="canEdit" class="menu" @change="addTemplate($event)"><option value="">Templates</option><option value="retro">Retrospective</option><option value="journey">User journey</option></select>
      <button @click="panel = 'history'">History</button>
      <button class="bell" @click="openNotifications">🔔<span v-if="unread" class="dot">{{ unread }}</span></button>
    </header>

    <div class="tools" v-if="canEdit">
      <button v-for="t in tools" :key="t.id" :class="{ on: tool === t.id }" :title="t.title" @click="setTool(t.id)">{{ t.label }}</button>
      <hr />
      <button title="Undo your last change (Ctrl+Z)" :disabled="!canUndo" @click="board.undo()">↶</button>
      <button title="Redo (Ctrl+Shift+Z)" :disabled="!canRedo" @click="board.redo()">↷</button>
    </div>
    <div class="tools" v-else>
      <button :class="{ on: tool === 'select' }" @click="setTool('select')">Select</button>
      <button :class="{ on: tool === 'hand' }" @click="setTool('hand')">Pan</button>
    </div>

    <div ref="stageEl" class="stage"></div>

    <div class="zoom">
      <button @click="view.zoomBy(1 / 1.2)">−</button>
      <span>{{ Math.round(scale * 100) }}%</span>
      <button @click="view.zoomBy(1.2)">+</button>
      <button @click="view.zoomToFit()">Fit</button>
    </div>

    <textarea v-if="editing" ref="editorEl" class="editor" :style="editing.style" v-model="editing.text"
      @blur="commitText" @keydown.esc.prevent="commitText" @keydown.enter.ctrl.prevent="commitText" @keydown.enter.meta.prevent="commitText"></textarea>

    <aside class="side">
      <nav class="tabs">
        <button :class="{ on: panel === 'ai' }" @click="panel = 'ai'">AI facilitator</button>
        <button :class="{ on: panel === 'comments' }" @click="panel = 'comments'">Comments</button>
      </nav>

      <section v-if="panel === 'ai'" class="stack">
        <p class="muted" v-if="!canEdit">Only editors and owners can run the AI facilitator.</p>
        <div class="card stack">
          <strong>Cluster sticky notes</strong>
          <p class="muted">Select sticky notes on the board, then group them into labelled themes.</p>
          <button class="primary" :disabled="!canEdit || selectedStickies < 2 || aiBusy" @click="runAi('cluster')">Cluster {{ selectedStickies }} notes</button>
        </div>
        <div class="card stack">
          <strong>Text to diagram</strong>
          <textarea v-model="diagramPrompt" rows="3" placeholder="Draw the architecture of a URL shortener"></textarea>
          <button class="primary" :disabled="!canEdit || !diagramPrompt.trim() || aiBusy" @click="runAi('diagram')">Draw diagram</button>
        </div>
        <div class="card stack">
          <strong>Board summary</strong>
          <p class="muted">Adds a summary and action items as a frame on the board.</p>
          <button class="primary" :disabled="!canEdit || aiBusy" @click="runAi('summary')">Summarise board</button>
        </div>
        <div v-if="aiJob" class="card stack">
          <div class="row"><strong>{{ aiJob.type }}</strong><span class="muted">{{ aiJob.message }}</span></div>
          <div class="bar"><div :style="{ width: aiJob.progress + '%' }"></div></div>
          <p v-if="aiJob.status === 'failed'" class="error">{{ aiJob.message }}</p>
        </div>
        <p v-if="aiError" class="error">{{ aiError }}</p>
      </section>

      <section v-if="panel === 'comments'" class="stack">
        <p v-if="!selectedId" class="muted">Select one object to see and add comments.</p>
        <template v-else>
          <div v-for="c in comments" :key="c.id" class="card comment" :class="{ resolved: c.resolved_at }">
            <div class="row"><strong>{{ c.user.name }}</strong><span class="muted">{{ when(c.created_at) }}</span>
              <button v-if="canComment" class="link" @click="resolve(c)">{{ c.resolved_at ? 'Reopen' : 'Resolve' }}</button></div>
            <p>{{ c.body }}</p>
            <div v-for="r in c.replies" :key="r.id" class="reply"><strong>{{ r.user.name }}</strong> {{ r.body }}</div>
            <form v-if="canComment" class="row" @submit.prevent="addComment(c.id)">
              <input v-model="replyText[c.id]" placeholder="Reply" />
            </form>
          </div>
          <form v-if="canComment" class="stack" @submit.prevent="addComment(null)">
            <textarea v-model="commentText" rows="3" placeholder="Add a comment. Type @ to mention someone." @input="mentionSearch"></textarea>
            <div v-if="mentionList.length" class="mentions">
              <button type="button" v-for="p in mentionList" :key="p.id" @click="pickMention(p)">@{{ p.name }}</button>
            </div>
            <button class="primary" :disabled="!commentText.trim()">Comment</button>
          </form>
          <p v-else class="muted">Viewers can read comments but not add them.</p>
        </template>
      </section>

      <section v-if="panel === 'history'" class="stack">
        <div class="row"><strong>Version history</strong><button class="link" @click="panel = 'ai'">Close</button></div>
        <form v-if="canEdit" class="row" @submit.prevent="saveVersion">
          <input v-model="versionLabel" placeholder="Name this version" />
          <button>Save</button>
        </form>
        <div v-for="v in versions" :key="v.id" class="card row">
          <div><strong>{{ v.label || 'Version ' + v.id }}</strong><div class="muted">{{ when(v.created_at) }} · {{ v.object_count }} objects · {{ v.created_by }}</div></div>
          <button v-if="canEdit" style="margin-left:auto" @click="restore(v)">Restore</button>
        </div>
        <p v-if="!versions.length" class="muted">No saved versions yet.</p>
      </section>

      <section v-if="panel === 'share'" class="stack">
        <div class="row"><strong>Share links</strong><button class="link" @click="panel = 'ai'">Close</button></div>
        <div class="row">
          <select v-model="shareRole"><option>editor</option><option>commenter</option><option>viewer</option></select>
          <button class="primary" @click="createLink">Create link</button>
        </div>
        <div v-for="l in links" :key="l.id" class="card stack">
          <div class="row"><span class="badge">{{ l.role }}</span><button class="link" @click="revoke(l)">Revoke</button></div>
          <input readonly :value="linkUrl(l)" @focus="$event.target.select()" />
        </div>
      </section>

      <section v-if="panel === 'notifications'" class="stack">
        <div class="row"><strong>Notifications</strong><button class="link" @click="panel = 'ai'">Close</button></div>
        <div v-for="n in notifications" :key="n.id" class="card">
          <strong>{{ n.data.by }}</strong> mentioned you on <em>{{ n.data.board_name }}</em>
          <p class="muted">{{ n.data.excerpt }}</p>
          <router-link :to="`/b/${n.data.board_id}`">Open board</router-link>
        </div>
        <p v-if="!notifications.length" class="muted">Nothing yet.</p>
      </section>
    </aside>

    <div class="toasts">
      <div v-for="e in recentAi" :key="e.id" class="toast">
        AI {{ e.type }}: {{ e.created }} added, {{ e.updated }} moved
        <button v-if="canEdit" @click="undoAi(e)">Undo</button>
      </div>
      <div v-if="toast" class="toast">{{ toast }}</div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { api, auth, request } from '../lib/api.js'
import { BoardStore } from '../lib/crdt.js'
import { CanvasView, newId } from '../lib/canvas.js'
import { exportPng, exportSvg, exportPdf, insertTemplate } from '../lib/export.js'

const props = defineProps({ id: String })
const stageEl = ref(null); const editorEl = ref(null)
const info = ref(null); const role = ref('')
const tool = ref('select'); const scale = ref(1)
const status = ref('connecting'); const present = ref([])
const selected = ref([]); const editing = ref(null)
const panel = ref('ai'); const toast = ref('')
const canUndo = ref(false); const canRedo = ref(false)
let board = null; let view = null

const canEdit = computed(() => role.value === 'owner' || role.value === 'editor')
const canComment = computed(() => canEdit.value || role.value === 'commenter')
const statusText = computed(() => ({ connected: 'Live', connecting: 'Connecting…', offline: 'Offline: changes saved locally', denied: 'No access' }[status.value]))
const tools = [
  { id: 'select', label: '➤', title: 'Select and move (V)' },
  { id: 'hand', label: '✋', title: 'Pan (H, or hold Space)' },
  { id: 'sticky', label: '🗒', title: 'Sticky note (S)' },
  { id: 'rect', label: '▭', title: 'Rectangle (R)' },
  { id: 'ellipse', label: '◯', title: 'Ellipse (O)' },
  { id: 'text', label: 'T', title: 'Text (T)' },
  { id: 'connector', label: '↗', title: 'Connector: drag from one shape to another (C)' },
  { id: 'frame', label: '▢', title: 'Frame (F)' },
]
function setTool (t) { tool.value = t; view?.setTool(t) }
function flash (msg) { toast.value = msg; setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000) }
const when = d => new Date(d).toLocaleString()

onMounted(async () => {
  try {
    info.value = await api(`/boards/${props.id}`)
    role.value = info.value.role
  } catch (e) { flash(e.message); return }

  board = new BoardStore({ boardId: props.id, request, storage: window.localStorage, user: auth.user })
  board.on('status', s => { status.value = s })
  board.on('presence', peers => {
    present.value = [{ client: 'me', name: auth.user.name, color: '#4f46e5' }, ...peers]
  })
  board.on('ai', list => { aiList.value = list })
  document.addEventListener('visibilitychange', onVisibility)

  view = new CanvasView(stageEl.value, {
    store: board, readOnly: !canEdit.value,
    onSelect: ids => { selected.value = ids },
    onEditText: startEdit,
    onView: v => { scale.value = v.scale },
  })
  view.onToolReset = () => { tool.value = 'select' }
  board.on('undo', () => { canUndo.value = board.undoStack.length > 0; canRedo.value = board.redoStack.length > 0 })
  let fitted = false
  board.on('change', () => { if (!fitted && board.size) { fitted = true; setTimeout(() => view.zoomToFit(), 50) } })
  board.start()
  window.addEventListener('keydown', onKey)
  loadNotifications(); notifTimer = setInterval(loadNotifications, 20000)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.removeEventListener('visibilitychange', onVisibility)
  clearInterval(notifTimer); clearInterval(aiTimer)
  view?.destroy(); board?.stop()
})

function onVisibility () { if (board) { board.hidden = document.hidden; if (!document.hidden) board.kick() } }

function onKey (e) {
  if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return
  const k = e.key.toLowerCase()
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? board.redo() : board.undo(); return }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); board.redo(); return }
  if (!canEdit.value && !['v', 'h'].includes(k)) return
  if ((k === 'delete' || k === 'backspace') && selected.value.length) {
    board.transact(() => {
      for (const id of selected.value) {
        board.delete(id)
        // Remove connectors that pointed at a deleted shape
        board.forEach((d, cid) => { if (d.type === 'connector' && (d.from === id || d.to === id)) board.delete(cid) })
      }
    })
    view.select([])
    return
  }
  const map = { v: 'select', h: 'hand', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', c: 'connector', f: 'frame' }
  if (map[k] && !e.ctrlKey && !e.metaKey) setTool(map[k])
}

// ---------- text editing ----------
async function startEdit (id) {
  const box = view.screenBox(id)
  const m = board.get(id)
  if (!box || !m) return
  const isFrame = m.type === 'frame'
  editing.value = {
    id, text: m.text || '',
    style: {
      left: box.left + 'px', top: (isFrame ? box.top - 30 * box.scale : box.top) + 'px',
      width: box.width + 'px', height: (isFrame ? 30 * box.scale : box.height) + 'px',
      fontSize: Math.max(12, 17 * box.scale) + 'px',
    },
  }
  await nextTick(); editorEl.value?.focus(); editorEl.value?.select()
}
function commitText () {
  if (!editing.value) return
  const { id, text } = editing.value
  const m = board.get(id)
  if (m && m.text !== text) board.set(id, { text })
  editing.value = null
}

// ---------- AI facilitator ----------
const diagramPrompt = ref(''); const aiJob = ref(null); const aiError = ref(''); const aiList = ref([])
let aiTimer = null
const aiBusy = computed(() => aiJob.value && ['queued', 'running'].includes(aiJob.value.status))
const selectedStickies = computed(() => selected.value.filter(id => board?.get(id)?.type === 'sticky').length)
// Recent AI edits come with every sync, so everyone on the board sees them and can undo them.
const recentAi = computed(() => aiList.value.filter(e => e.status === 'done').slice(0, 2))
async function runAi (type) {
  aiError.value = ''
  const c = view.viewportCenter()
  const body = { type, x: Math.round(c.x - 300), y: Math.round(c.y - 200) }
  if (type === 'cluster') body.object_ids = selected.value
  if (type === 'diagram') body.prompt = diagramPrompt.value
  try {
    aiJob.value = await api(`/boards/${props.id}/ai`, { method: 'POST', body })
    clearInterval(aiTimer)
    aiTimer = setInterval(async () => {
      aiJob.value = await api(`/ai-jobs/${aiJob.value.id}`)
      if (!['queued', 'running'].includes(aiJob.value.status)) clearInterval(aiTimer)
    }, 800)
  } catch (e) { aiError.value = e.message }
}
async function undoAi (entry) {
  try { await api(`/ai-jobs/${entry.id}/undo`, { method: 'POST' }); flash('AI edit undone for everyone') } catch (e) { flash(e.message) }
}

// ---------- comments + mentions ----------
const comments = ref([]); const commentText = ref(''); const replyText = reactive({})
const mentionList = ref([]); const mentionIds = new Set()
const selectedId = computed(() => selected.value.length === 1 ? selected.value[0] : null)
watch(selectedId, id => { if (id) { loadComments(); if (panel.value !== 'comments' && commentsOpenOnSelect) panel.value = 'comments' } })
const commentsOpenOnSelect = false
async function loadComments () {
  if (!selectedId.value) return
  comments.value = await api(`/boards/${props.id}/comments?object_id=${selectedId.value}`)
}
function mentionSearch () {
  const m = commentText.value.match(/@([\w ]{0,20})$/)
  mentionList.value = m ? (info.value.people || []).filter(p => p.name.toLowerCase().startsWith(m[1].toLowerCase())).slice(0, 5) : []
}
function pickMention (p) {
  commentText.value = commentText.value.replace(/@([\w ]{0,20})$/, '@' + p.name + ' ')
  mentionIds.add(p.id); mentionList.value = []
}
async function addComment (parentId) {
  const body = parentId ? replyText[parentId] : commentText.value
  if (!body?.trim()) return
  await api(`/boards/${props.id}/comments`, { method: 'POST', body: { object_id: selectedId.value, body, parent_id: parentId, mention_ids: [...mentionIds] } })
  if (parentId) replyText[parentId] = ''; else { commentText.value = ''; mentionIds.clear() }
  loadComments()
}
async function resolve (c) { await api(`/comments/${c.id}/resolve`, { method: 'POST' }); loadComments() }

// ---------- notifications ----------
const notifications = ref([]); let notifTimer = null
const unread = computed(() => notifications.value.filter(n => !n.read_at).length)
async function loadNotifications () {
  notifications.value = (await api('/notifications').catch(() => [])).map(n => ({ ...n, data: typeof n.data === 'string' ? JSON.parse(n.data) : n.data }))
}
async function openNotifications () { panel.value = 'notifications'; await api('/notifications/read', { method: 'POST' }); loadNotifications() }

// ---------- history ----------
const versions = ref([]); const versionLabel = ref('')
watch(panel, p => { if (p === 'history') loadVersions(); if (p === 'share') loadLinks(); if (p === 'comments') loadComments() })
async function loadVersions () { versions.value = (await api(`/boards/${props.id}/versions`)).versions }
async function saveVersion () { await api(`/boards/${props.id}/versions`, { method: 'POST', body: { label: versionLabel.value } }); versionLabel.value = ''; loadVersions() }
async function restore (v) {
  if (!confirm(`Restore "${v.label || 'Version ' + v.id}"? The current board is saved as a version first.`)) return
  await api(`/boards/${props.id}/versions/${v.id}/restore`, { method: 'POST' }); flash('Version restored for everyone'); loadVersions()
}

// ---------- export + templates ----------
function exportAs (e) {
  const kind = e.target.value; e.target.value = ''
  const name = (info.value?.board?.name || 'mirro-board').replace(/[^\w-]+/g, '-')
  if (kind === 'png') exportPng(board, name)
  if (kind === 'svg') exportSvg(board, name)
  if (kind === 'pdf') exportPdf(board, name)
}
function addTemplate (e) {
  const key = e.target.value; e.target.value = ''
  if (!key) return
  const c = view.viewportCenter()
  insertTemplate(board, key, { x: c.x - 480, y: c.y - 260 }, auth.user.id, newId)
  flash('Template added')
}

// ---------- share links ----------
const links = ref([]); const shareRole = ref('editor')
async function loadLinks () { links.value = await api(`/boards/${props.id}/share-links`) }
async function createLink () { await api(`/boards/${props.id}/share-links`, { method: 'POST', body: { role: shareRole.value } }); loadLinks() }
async function revoke (l) { await api(`/boards/${props.id}/share-links/${l.id}`, { method: 'DELETE' }); loadLinks() }
const linkUrl = l => `${location.origin}/join/${l.token}`
</script>

<style scoped>
.board { position: fixed; inset: 0; display: grid; grid-template-columns: 56px 1fr 320px; grid-template-rows: 52px 1fr; }
.top { grid-column: 1 / 4; display: flex; align-items: center; gap: 10px; padding: 0 12px; background: #fff; border-bottom: 1px solid var(--line); }
.logo { font-weight: 700; color: var(--accent); text-decoration: none; }
.name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 30vw; }
.badge { font-size: 12px; padding: 2px 8px; border-radius: 99px; background: #eef2ff; color: var(--accent); }
.status { font-size: 12px; color: var(--muted); }
.status.connected { color: #16a34a; } .status.disconnected { color: #d97706; }
.people { display: flex; margin-left: auto; }
.avatar { width: 28px; height: 28px; border-radius: 50%; color: #fff; display: grid; place-items: center; font-size: 13px; margin-left: -6px; border: 2px solid #fff; }
.menu { width: auto; padding: 6px 8px; }
.bell { position: relative; } .dot { position: absolute; top: -4px; right: -4px; background: var(--danger); color: #fff; font-size: 10px; border-radius: 99px; padding: 0 5px; }
.tools { display: flex; flex-direction: column; gap: 6px; padding: 8px; background: #fff; border-right: 1px solid var(--line); }
.tools button { width: 40px; height: 40px; padding: 0; font-size: 18px; }
.tools hr { width: 100%; border: 0; border-top: 1px solid var(--line); }
.stage { position: relative; overflow: hidden; background: #f8fafc; touch-action: none; }
.side { background: #fff; border-left: 1px solid var(--line); overflow: auto; padding: 12px; }
.tabs { display: flex; gap: 6px; margin-bottom: 12px; }
.tabs button { flex: 1; }
.zoom { position: fixed; left: 70px; bottom: 14px; display: flex; gap: 6px; align-items: center; background: #fff; border: 1px solid var(--line); border-radius: 10px; padding: 4px 8px; font-size: 13px; }
.editor { position: fixed; z-index: 10; border: 2px solid var(--accent); border-radius: 6px; padding: 12px; background: rgba(255,255,255,.95); resize: none; font-family: Inter, system-ui, sans-serif; }
.bar { height: 6px; background: var(--line); border-radius: 99px; overflow: hidden; } .bar div { height: 100%; background: var(--accent); transition: width .3s; }
.comment p { margin: 6px 0; } .comment.resolved { opacity: .55; }
.reply { font-size: 13px; padding: 4px 0 4px 10px; border-left: 2px solid var(--line); }
.link { border: 0; background: none; color: var(--accent); padding: 0; margin-left: auto; }
.mentions { display: flex; flex-wrap: wrap; gap: 4px; }
.toasts { position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 6px; z-index: 20; }
.toast { background: var(--ink); color: #fff; padding: 8px 12px; border-radius: 10px; font-size: 13px; display: flex; gap: 10px; align-items: center; }
.toast button { background: #fff; color: var(--ink); padding: 2px 8px; }
@media (max-width: 800px) { .board { grid-template-columns: 52px 1fr; } .side { display: none; } }
</style>
