// Optional sign-in with a Wabble account. Accounts live in WabWay's Supabase
// project (one login for WabWay and Receipts); receipts data stays in the
// Receipts project, whose functions check the account's token (x-wabble-token).
// Keep every auth call in this file, so a different provider only touches here.
import { createClient, type Session } from '@supabase/supabase-js'
import { create } from 'zustand'

const WABBLE_URL = 'https://vkrjwywagasubeoxeune.supabase.co'
const WABBLE_KEY = 'sb_publishable_iYhURPaczWppp8B_8TfIQQ_K6-J1-ip'

export const wabble = createClient(WABBLE_URL, WABBLE_KEY, {
  auth: {
    storageKey: 'wabble-auth',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce',
    // Passkeys are experimental in supabase-js; they're only offered when the
    // project has them turned on (see `providers`).
    experimental: { passkey: true },
  },
})

export interface Providers { email: boolean; google: boolean; microsoft: boolean; passkeys: boolean }

interface AuthState {
  session: Session | null
  ready: boolean
  providers: Providers
  /** Arrived from a "reset your password" email: ask for a new one. */
  recovering: boolean
}

export const useAuth = create<AuthState>(() => ({
  session: null,
  ready: false,
  providers: { email: true, google: false, microsoft: false, passkeys: false },
  recovering: false,
}))

/** The token Receipts' functions accept as "signed in", if any. */
export function accountToken(): string | null {
  return useAuth.getState().session?.access_token ?? null
}

type SignedInHook = () => Promise<void> | void
const onSignedIn: SignedInHook[] = []
/** Run after every sign-in (e.g. move this device's History to the account). */
export function whenSignedIn(fn: SignedInHook) { onSignedIn.push(fn) }

let markReady: () => void = () => {}
const ready = new Promise<void>(resolve => { markReady = resolve })
/** Settles once the saved session (if any) is loaded, so calls made at start-up
 *  go out as the account and not only as this browser. */
export const authReady = () => ready

export async function initAuth() {
  const { data } = await wabble.auth.getSession().catch(() => ({ data: { session: null } }))
  useAuth.setState({ session: data.session, ready: true })
  markReady()
  wabble.auth.onAuthStateChange((event, session) => {
    useAuth.setState({ session })
    if (event === 'PASSWORD_RECOVERY') useAuth.setState({ recovering: true })
    if (event === 'SIGNED_IN') for (const fn of onSignedIn) void fn()
  })
  // Which sign-in buttons to show: only what the project has turned on.
  try {
    const res = await fetch(`${WABBLE_URL}/auth/v1/settings`, { headers: { apikey: WABBLE_KEY } })
    const s = await res.json()
    useAuth.setState({
      providers: {
        email: !!s.external?.email,
        google: !!s.external?.google,
        microsoft: !!s.external?.azure,
        passkeys: !!s.passkeys_enabled,
      },
    })
  } catch { /* keep the defaults */ }
  if (data.session) for (const fn of onSignedIn) void fn()
}

const back = () => `${window.location.origin}${window.location.pathname}`

function check<T extends { error: { message: string } | null }>(res: T): T {
  if (res.error) throw new Error(res.error.message)
  return res
}

export const signIn = async (email: string, password: string) =>
  check(await wabble.auth.signInWithPassword({ email: email.trim(), password }))

/** Returns true when they have to confirm their email before signing in.
 *  `tagEmails`: "email me when someone tags me on a receipt" — kept on the account
 *  and turned on in Receipts the first time it signs in (receipt-api link_account). */
export async function signUp(email: string, password: string, displayName: string, tagEmails = false) {
  const res = check(await wabble.auth.signUp({
    email: email.trim(), password,
    options: {
      emailRedirectTo: back(),
      data: { display_name: displayName.trim() || undefined, ...(tagEmails ? { tag_emails: true } : {}) },
    },
  }))
  return !res.data.session
}

export const resetPassword = async (email: string) =>
  check(await wabble.auth.resetPasswordForEmail(email.trim(), { redirectTo: back() }))

export async function setNewPassword(password: string) {
  check(await wabble.auth.updateUser({ password }))
  useAuth.setState({ recovering: false })
}

export const signInWith = async (provider: 'google' | 'azure') =>
  check(await wabble.auth.signInWithOAuth({
    provider, options: { redirectTo: back(), ...(provider === 'azure' ? { scopes: 'email' } : {}) },
  }))

export const signInWithPasskey = async () => check(await wabble.auth.signInWithPasskey())

export const addPasskey = async () => check(await wabble.auth.registerPasskey())

export interface Passkey { id: string; friendly_name?: string; created_at: string; last_used_at?: string }
export const listPasskeys = async (): Promise<Passkey[]> => check(await wabble.auth.passkey.list()).data ?? []
export const removePasskey = async (passkeyId: string) => { check(await wabble.auth.passkey.delete({ passkeyId })) }

/** Sends a confirmation link to the new address; the change happens when it's opened. */
export const changeEmail = async (email: string) =>
  check(await wabble.auth.updateUser({ email: email.trim() }, { emailRedirectTo: back() }))

export const signOut = async () => { await wabble.auth.signOut() }

/** delete-account lives in WabWay's project, next to the accounts
 *  (supabase/wabble/delete-account). `check` asks without deleting. */
async function callDeleteAccount(body: { check?: boolean }) {
  const token = (await wabble.auth.getSession()).data.session?.access_token
  if (!token) throw new Error('Sign in again, then try once more.')
  const res = await fetch(`${WABBLE_URL}/functions/v1/delete-account`, {
    method: 'POST',
    headers: { apikey: WABBLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || data.message || 'Could not delete the account. Try again.')
}

/** Deletes the signed-in account. `beforeDelete` runs once the server has said
 *  yes, while the account can still sign requests (to tidy up Receipts data). */
export async function deleteAccount(beforeDelete: () => Promise<unknown>) {
  await callDeleteAccount({ check: true })
  await beforeDelete()
  await callDeleteAccount({})
  await wabble.auth.signOut({ scope: 'local' })
}
