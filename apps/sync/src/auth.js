// Token and role checks. Tokens are Laravel Sanctum personal access tokens ("<id>|<secret>"),
// so the sync server verifies them against the same table the API uses.
import { createHash } from 'node:crypto'
import { q } from './db.js'

const RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
export const atLeast = (role, needed) => !!role && RANK[role] >= RANK[needed]

const cache = new Map() // token -> { user, at }
const TTL = 30_000

export async function userFromToken (token) {
  if (!token || !token.includes('|')) return null
  const hit = cache.get(token)
  if (hit && Date.now() - hit.at < TTL) return hit.user
  const [id, secret] = token.split('|', 2)
  if (!/^\d+$/.test(id)) return null
  const hash = createHash('sha256').update(secret).digest('hex')
  const r = await q(
    `select u.id, u.name from personal_access_tokens t join users u on u.id = t.tokenable_id
     where t.id = $1 and t.token = $2 and (t.expires_at is null or t.expires_at > now())`, [id, hash])
  const user = r.rows[0] ? { id: Number(r.rows[0].id), name: r.rows[0].name } : null
  cache.set(token, { user, at: Date.now() })
  return user
}

/** Same rule as Board::roleFor in the API: a board role wins, otherwise the workspace role. */
export async function roleFor (userId, boardId) {
  const r = await q(
    `select coalesce(
        (select role from board_members where board_id = $2 and user_id = $1),
        (select wm.role from workspace_members wm join boards b on b.workspace_id = wm.workspace_id
          where b.id = $2 and wm.user_id = $1)) as role`, [userId, boardId])
  return r.rows[0]?.role ?? null
}

export function bearer (req) {
  const h = req.headers.authorization || ''
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null
}
