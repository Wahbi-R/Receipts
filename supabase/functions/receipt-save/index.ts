// POST /functions/v1/receipt-save — create or update a split on receipts.wabble.ca.
// Port of wabway-server's POST /receipt/save, so the site keeps saving when that
// server (on the phone) is down. Same request and response:
// { receipt, people, assignments, approvals, paid, history, split_id? } → the row.
//
// With x-device-token / x-wabble-token (see _shared/identity.ts) it also records
// who made the split (it joins their History) and stamps each new history entry
// with who made the change: { ts, msg, by, by_account }.
import { cors, fail, json } from '../_shared/http.ts'
import { identify } from '../_shared/identity.ts'
import { actorName, db, rememberSplit, UUID } from '../_shared/db.ts'

const FIELDS = ['receipt', 'people', 'assignments', 'approvals', 'paid', 'history'] as const
const DEFAULTS: Record<string, unknown> = { approvals: {}, paid: {}, history: [] }

type Entry = { ts: string; msg: string; by?: string | null; by_account?: boolean }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail(405, 'POST only')

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail(422, 'Body must be JSON')
  }
  for (const f of ['receipt', 'people', 'assignments']) {
    if (body[f] == null) return fail(422, `${f} is required`)
  }
  const splitId = body.split_id as string | null | undefined
  if (splitId && !UUID.test(splitId)) return fail(422, 'split_id is not a valid id')
  const who = await identify(req)

  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const f of FIELDS) row[f] = body[f] ?? DEFAULTS[f]
  const people = (row.people as { id: number; name: string }[]) ?? []
  const history = Array.isArray(row.history) ? [...(row.history as Entry[])] : []

  let before = 0
  if (splitId) {
    const { data: old } = await db.from('receipt_splits').select('history').eq('id', splitId).maybeSingle()
    if (!old) return fail(404, "This split doesn't exist any more")
    before = Array.isArray(old.history) ? old.history.length : 0
  }
  // Stamp the entries this save adds (the client appends; it can't set `by` itself).
  if (history.length > before) {
    const name = splitId ? await actorName(who.owner, splitId, people) : null
    for (let i = before; i < history.length; i++) {
      history[i] = { ts: history[i].ts, msg: history[i].msg, by: name, by_account: !!who.userId }
    }
  }
  row.history = history

  const q = splitId
    ? db.from('receipt_splits').update(row).eq('id', splitId).select().single()
    : db.from('receipt_splits').insert({ ...row, created_by: who.owner }).select().single()
  const { data, error } = await q
  if (error) return fail(502, `Supabase error: ${error.message}`)
  if (!splitId && who.owner) await rememberSplit(who.owner, data.id, 'creator')
  return json(data)
})
