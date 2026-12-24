<template>
  <div class="page">
    <header class="row">
      <h2>Mirro</h2>
      <span class="muted" style="margin-left:auto">{{ auth.user?.name }}</span>
      <button @click="logout">Log out</button>
    </header>
    <p v-if="error" class="error">{{ error }}</p>
    <section v-for="ws in workspaces" :key="ws.id" class="card stack">
      <div class="row">
        <h3>{{ ws.name }}</h3>
        <span class="muted">{{ ws.role }}</span>
      </div>
      <div class="grid">
        <router-link v-for="b in ws.boards" :key="b.id" :to="`/b/${b.id}`" class="board">{{ b.name }}</router-link>
      </div>
      <form v-if="ws.role === 'owner' || ws.role === 'editor'" class="row" @submit.prevent="createBoard(ws)">
        <input v-model="newName[ws.id]" placeholder="New board name, e.g. Sprint 42 retro" required />
        <button class="primary">Create board</button>
      </form>
      <form v-if="ws.role === 'owner'" class="row" @submit.prevent="invite(ws)">
        <input v-model="inviteEmail[ws.id]" type="email" placeholder="Add a member by email" required />
        <select v-model="inviteRole[ws.id]" style="width:140px"><option>editor</option><option>commenter</option><option>viewer</option><option>owner</option></select>
        <button>Add</button>
      </form>
    </section>
    <section v-if="shared.length" class="card stack">
      <h3>Shared with you</h3>
      <div class="grid">
        <router-link v-for="b in shared" :key="b.id" :to="`/b/${b.id}`" class="board">{{ b.name }} <span class="muted">({{ b.role }})</span></router-link>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { api, auth } from '../lib/api.js'

const router = useRouter()
const workspaces = ref([]); const shared = ref([]); const error = ref('')
const newName = reactive({}); const inviteEmail = reactive({}); const inviteRole = reactive({})

async function load () {
  const r = await api('/workspaces')
  workspaces.value = r.workspaces; shared.value = r.shared_boards
}
async function createBoard (ws) {
  try {
    const b = await api(`/workspaces/${ws.id}/boards`, { method: 'POST', body: { name: newName[ws.id] } })
    router.push(`/b/${b.id}`)
  } catch (e) { error.value = e.message }
}
async function invite (ws) {
  try {
    await api(`/workspaces/${ws.id}/members`, { method: 'POST', body: { email: inviteEmail[ws.id], role: inviteRole[ws.id] || 'editor' } })
    inviteEmail[ws.id] = ''
  } catch (e) { error.value = e.message }
}
async function logout () {
  await api('/auth/logout', { method: 'POST' }).catch(() => {})
  auth.clear(); router.replace('/login')
}
onMounted(() => load().catch(e => { error.value = e.message }))
</script>

<style scoped>
.page { max-width: 900px; margin: 0 auto; padding: 16px; }
.page > * + * { margin-top: 16px; }
h2 { color: var(--accent); margin: 0; } h3 { margin: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; }
.board { display: block; padding: 18px 12px; border: 1px solid var(--line); border-radius: 10px; text-decoration: none; color: var(--ink); background: #fbfbff; }
.board:hover { border-color: var(--accent); }
</style>
