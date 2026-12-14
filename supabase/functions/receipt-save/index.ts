// POST /functions/v1/receipt-save — create or update a split on receipts.wabble.ca.
// Port of wabway-server's POST /receipt/save (receipts_site.save_split), so the
// site keeps saving when that server (on the phone) is down. Same request and
// response: { receipt, people, assignments, approvals, paid, history, split_id? }
// → the saved receipt_splits row. Writes with the service-role key Supabase
// gives every function, because the anon key can only read receipt_splits.
import { cors, fail, json } from '../_shared/http.ts'

const LINK_DAYS = 5
const FIELDS = ['receipt', 'people', 'assignments', 'approvals', 'paid', 'history'] as const
const DEFAULTS: Record<string, unknown> = { approvals: {}, paid: {}, history: [] }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

  const now = new Date()
  const row: Record<string, unknown> = {
    expires_at: new Date(now.getTime() + LINK_DAYS * 864e5).toISOString(),
    updated_at: now.toISOString(),
  }
  for (const f of FIELDS) row[f] = body[f] ?? DEFAULTS[f]

  const base = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const url = splitId
    ? `${base}/rest/v1/receipt_splits?id=eq.${splitId}`
    : `${base}/rest/v1/receipt_splits`
  const res = await fetch(url, {
    method: splitId ? 'PATCH' : 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  })
  if (!res.ok) return fail(502, `Supabase error: ${(await res.text()).slice(0, 300)}`)
  const rows = await res.json()
  if (Array.isArray(rows) && !rows.length) return fail(404, "This split doesn't exist any more")
  return json(Array.isArray(rows) ? rows[0] : rows)
})
