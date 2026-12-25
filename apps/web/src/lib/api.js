// Small fetch wrapper. The token is a Laravel Sanctum token; the sync server accepts the same one.
import { reactive } from 'vue'

export const auth = reactive({
  token: localStorage.getItem('mirro_token'),
  user: JSON.parse(localStorage.getItem('mirro_user') || 'null'),
  set (token, user) {
    this.token = token; this.user = user
    localStorage.setItem('mirro_token', token)
    localStorage.setItem('mirro_user', JSON.stringify(user))
  },
  clear () {
    this.token = null; this.user = null
    localStorage.removeItem('mirro_token'); localStorage.removeItem('mirro_user')
  },
})

export async function api (path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) { auth.clear(); location.href = '/login' }
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    const msg = data?.errors ? Object.values(data.errors).flat()[0] : data?.message
    throw new Error(msg || `Request failed (${res.status})`)
  }
  return data
}

/** For the board store: throws errors that carry the HTTP status. */
export async function request (method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e }
  return res.json()
}
