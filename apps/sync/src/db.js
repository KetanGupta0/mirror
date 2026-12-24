// Postgres access for the sync server. The tables are created by the Laravel migrations.
import pg from 'pg'

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://mirro:mirro@127.0.0.1:5432/mirro',
  max: Number(process.env.DB_POOL || 10),
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
})

export const q = (text, params) => pool.query(text, params)

/** Snapshot (compacted state) plus every update stored after it. */
export async function loadBoardState (boardId) {
  const snap = await q('select data, last_seq from board_snapshots where board_id = $1', [boardId])
  const lastSeq = snap.rows[0]?.last_seq ?? 0
  const updates = await q('select seq, data from board_updates where board_id = $1 and seq > $2 order by seq', [boardId, lastSeq])
  return { snapshot: snap.rows[0]?.data ?? null, updates: updates.rows }
}

export async function appendUpdate (boardId, update) {
  const r = await q('insert into board_updates (board_id, data) values ($1, $2) returning seq', [boardId, Buffer.from(update)])
  return Number(r.rows[0].seq)
}

/** Replace the snapshot with the full current state and drop the updates it now covers. */
export async function compact (boardId, state, lastSeq) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(
      `insert into board_snapshots (board_id, data, last_seq, updated_at) values ($1, $2, $3, now())
       on conflict (board_id) do update set data = excluded.data, last_seq = excluded.last_seq, updated_at = now()`,
      [boardId, Buffer.from(state), lastSeq])
    await client.query('delete from board_updates where board_id = $1 and seq <= $2', [boardId, lastSeq])
    await client.query('commit')
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

export async function boardExists (boardId) {
  if (!/^[0-9a-f-]{36}$/i.test(boardId)) return false
  const r = await q('select 1 from boards where id = $1', [boardId])
  return r.rowCount > 0
}
