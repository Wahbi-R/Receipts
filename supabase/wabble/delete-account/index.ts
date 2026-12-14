// Deployed to WabWay's Supabase project (vkrjwywagasubeoxeune), where Wabble
// accounts live — not to the Receipts project like ../../functions.
//
// POST /functions/v1/delete-account   Authorization: Bearer <the user's access token>
//   { check: true }  → { ok: true } or 409 { error, reason: 'wabway' }; deletes nothing
//   { }              → deletes the signed-in account
//
// Accounts that are part of a WabWay trip are refused: deleting them would
// remove their messages and memberships from trips other people share, and
// several WabWay tables don't allow it. Those are deleted by hand on request.
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
})

const IN_WABWAY = 'This account is also your WabWay account and is part of a trip there, so it can’t be deleted here. Email wahbi182+receipts@gmail.com and it will be handled by hand.'

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { error: 'POST only' })

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: { user }, error } = await admin.auth.getUser(token)
  if (error || !user) return json(401, { error: 'Sign in again, then try once more.' })

  const body = await req.json().catch(() => ({}))
  const { count } = await admin.from('trip_members').select('user_id', { count: 'exact', head: true }).eq('user_id', user.id)
  if (count) return json(409, { error: IN_WABWAY, reason: 'wabway' })
  if (body?.check) return json(200, { ok: true })

  const { error: delError } = await admin.auth.admin.deleteUser(user.id)
  if (delError) {
    // A WabWay table still points at this account (e.g. a trip they made and left).
    console.error('delete-account', user.id, delError.message)
    return json(409, { error: IN_WABWAY, reason: 'wabway' })
  }
  return json(200, { deleted: true })
})
