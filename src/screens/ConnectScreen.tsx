// receipts.wabble.ca/connect/ — where an AI assistant (Claude, ChatGPT…) sends
// someone to sign in when they add a connector. Two kinds of connector use it:
//   • Receipts (default): supabase/functions/receipts-mcp. We check the request
//     with /oauth/describe, then /oauth/approve hands back a one-time code.
//   • WabWay (?for=wabway): the phone server's /mcp. We make a WabWay AI token for
//     the signed-in account and post it to the phone's own sign-in form, which
//     checks the request again and finishes the hand-off.
import { useEffect, useState } from 'react'
import { useAuth, wabble } from '../lib/auth'
import { SUPABASE_URL, SUPABASE_KEY } from '../lib/supabase'
import { SignedOut } from './AccountScreen'

/** Fixed, never taken from the link: a WabWay token only ever goes to the phone server. */
const WABWAY_AUTHORIZE = 'https://audio.wabble.ca/oauth/authorize'
const CONNECTOR = `${SUPABASE_URL}/functions/v1/receipts-mcp`
const OAUTH_KEYS = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge',
  'code_challenge_method', 'scope', 'resource', 'for', 'client_name'] as const
const SAVED = 'receipts_connect_request'

type Params = Record<string, string>

/** The link's sign-in request. Signing in with Google or an email link comes back to
 *  /connect/ without it, so it's kept for half an hour. */
function readParams(): Params {
  const q = new URLSearchParams(window.location.search)
  if (q.get('client_id')) {
    const p: Params = {}
    for (const k of OAUTH_KEYS) { const v = q.get(k); if (v) p[k] = v }
    localStorage.setItem(SAVED, JSON.stringify({ p, at: Date.now() }))
    return p
  }
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED) || 'null')
    if (saved && Date.now() - saved.at < 30 * 60_000) return saved.p
  } catch { /* nothing saved */ }
  return {}
}

const fnHeaders = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` }

function postToPhone(p: Params, token: string) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = WABWAY_AUTHORIZE
  const fields: Params = { ...p, token }
  delete fields.for; delete fields.client_name
  for (const [k, v] of Object.entries(fields)) {
    const i = document.createElement('input')
    i.type = 'hidden'; i.name = k; i.value = v
    form.appendChild(i)
  }
  document.body.appendChild(form)
  form.submit()
}

const box = 'rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-4 flex flex-col gap-3'
const primary = 'w-full rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-semibold py-2.5 text-sm active:scale-[.98] transition-all disabled:opacity-50'
const secondary = 'w-full rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 font-semibold py-2.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 active:scale-[.98] transition-all disabled:opacity-50'

export default function ConnectScreen() {
  const [params] = useState(readParams)
  const forWabway = params.for === 'wabway'
  const { session, ready } = useAuth()
  const [client, setClient] = useState<string | null>(forWabway ? (params.client_name || 'Your AI assistant') : null)
  const [problem, setProblem] = useState('')
  const [canWrite, setCanWrite] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!params.client_id) { setProblem('This page opens from an AI assistant when you add the Receipts connector. Start from there.'); return }
    if (forWabway) return  // the phone server checks its own requests
    const q = new URLSearchParams(params)
    fetch(`${CONNECTOR}/oauth/describe?${q}`, { headers: fnHeaders })
      .then(r => r.json())
      .then(d => d.ok ? setClient(d.client_name) : setProblem(d.error || 'This sign-in link is not valid.'))
      .catch(() => setProblem("Couldn't reach Receipts. Try again in a moment."))
  }, [params, forWabway])

  const finish = async (deny: boolean) => {
    setBusy(true); setError('')
    try {
      if (forWabway) {
        // The phone server checks redirect addresses, not this page: don't send anyone to an unchecked one.
        if (deny) { localStorage.removeItem(SAVED); setProblem('Cancelled. You can close this tab.'); return }
        const { data, error: err } = await wabble.rpc('create_ai_access_token', {
          p_name: (params.client_name || 'AI assistant').slice(0, 60), p_can_write: canWrite,
        })
        if (err) throw new Error(err.message.includes('too_many_tokens')
          ? 'You have 10 AI tokens already. Remove one in WabWay (Settings → AI access), then try again.'
          : err.message.includes('not_authenticated') ? 'Sign in again, then try once more.' : err.message)
        localStorage.removeItem(SAVED)
        postToPhone(params, data as string)
        return
      }
      const res = await fetch(`${CONNECTOR}/oauth/approve`, {
        method: 'POST',
        headers: { ...fnHeaders, 'Content-Type': 'application/json', 'x-wabble-token': session?.access_token ?? '' },
        body: JSON.stringify({ ...params, deny, can_write: canWrite }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || !d.redirect) throw new Error(d.error || 'Something went wrong. Try again.')
      localStorage.removeItem(SAVED)
      window.location.href = d.redirect
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  const what = forWabway ? 'your WabWay trips' : 'your Receipts bills'
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold tracking-tight">Connect an AI assistant</h1>
      {problem ? (
        <div className={box}><p className="text-sm">{problem}</p>
          <a href="/" className="text-sm text-emerald-600 font-semibold">Go to Receipts</a></div>
      ) : !ready || !client ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : !session ? (
        <>
          <p className="text-sm text-gray-600 dark:text-gray-300">
            <b>{client}</b> wants to use {what}. Sign in with your Wabble account to continue.
          </p>
          <SignedOut />
        </>
      ) : (
        <div className={box}>
          <p className="text-sm">
            <b>{client}</b> wants to use {what} as <b>{session.user.email}</b>.
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {forWabway
              ? 'It can read your trips, bookings, plans, documents and money.'
              : 'It can read your bills and who owes what.'}
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 accent-emerald-500" checked={canWrite}
              onChange={e => setCanWrite(e.target.checked)} />
            <span>{forWabway
              ? 'Also let it add and edit things (your whole crew sees them)'
              : 'Also let it split new bills and mark people as paid'}</span>
          </label>
          <button className={primary} disabled={busy} onClick={() => finish(false)}>Allow</button>
          <button className={secondary} disabled={busy} onClick={() => finish(true)}>Cancel</button>
          {error && <p className="text-xs text-rose-600">{error}</p>}
          <p className="text-[11px] text-gray-400">
            You can disconnect it any time {forWabway ? 'in WabWay (Settings → AI access)' : 'from your Receipts account page'}.
          </p>
        </div>
      )}
    </div>
  )
}
