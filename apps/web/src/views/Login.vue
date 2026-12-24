<template>
  <div class="wrap">
    <form class="card stack" @submit.prevent="submit">
      <h1>Mirro</h1>
      <p class="muted">A realtime whiteboard with an AI facilitator.</p>
      <input v-if="mode === 'register'" v-model="name" placeholder="Your name" required />
      <input v-model="email" type="email" placeholder="Email" required />
      <input v-model="password" type="password" placeholder="Password (8+ characters)" required minlength="8" />
      <p v-if="error" class="error">{{ error }}</p>
      <button class="primary" :disabled="busy">{{ mode === 'login' ? 'Log in' : 'Create account' }}</button>
      <p class="muted">
        <a href="#" @click.prevent="mode = mode === 'login' ? 'register' : 'login'">
          {{ mode === 'login' ? 'New here? Create an account' : 'Have an account? Log in' }}
        </a>
      </p>
    </form>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { api, auth } from '../lib/api.js'

const router = useRouter()
const route = useRoute()
const mode = ref('login')
const name = ref(''); const email = ref(''); const password = ref('')
const error = ref(''); const busy = ref(false)

async function submit () {
  error.value = ''; busy.value = true
  try {
    const body = { email: email.value, password: password.value, ...(mode.value === 'register' ? { name: name.value } : {}) }
    const r = await api(`/auth/${mode.value}`, { method: 'POST', body })
    auth.set(r.token, r.user)
    router.replace(route.query.next || '/')
  } catch (e) { error.value = e.message } finally { busy.value = false }
}
</script>

<style scoped>
.wrap { min-height: 100vh; display: grid; place-items: center; padding: 16px; }
form { width: 100%; max-width: 360px; }
h1 { margin: 0; color: var(--accent); }
</style>
