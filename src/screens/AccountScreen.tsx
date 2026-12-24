import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import QRCode from 'qrcode'
import { useSplitStore } from '../store/useSplitStore'
import {
  useAuth, signIn, signUp, resetPassword, setNewPassword, signInWith,
  signInWithPasskey, addPasskey, signOut, deleteAccount, listPasskeys, removePasskey, changeEmail,
  type Passkey,
} from '../lib/auth'
import { callApi, type Profile } from '../lib/receiptsApi'
import { deviceLinkUrl } from '../lib/identity'
import { useTheme, setTheme, type ThemeMode } from '../lib/theme'

const input = 'w-full rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500'
const primary = 'w-full rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-semibold py-2.5 text-sm active:scale-[.98] transition-all disabled:opacity-50'
const secondary = 'w-full rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 font-semibold py-2.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 active:scale-[.98] transition-all disabled:opacity-50'

function Card({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className="rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-4 flex flex-col gap-3">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {note && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{note}</p>}
      </div>
      {children}
    </section>
  )
}

/** Runs an auth action, showing its error (or a success note) under the form. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setMsg(null)
    try {
      const ok = await fn()
      if (typeof ok === 'string') setMsg({ text: ok, error: false })
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }
  const note = msg && <p className={`text-xs ${msg.error ? 'text-rose-600' : 'text-emerald-600'}`}>{msg.text}</p>
  return { busy, run, note }
}

export default function AccountScreen() {
  const setScreen = useSplitStore(s => s.setScreen)
  const { session, ready, recovering } = useAuth()
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">{session ? 'Your account' : 'Sign in'}</h1>
        <button onClick={() => setScreen('upload')}
          className="text-sm text-emerald-500 font-semibold hover:text-emerald-600 transition-colors">← Back</button>
      </div>
      {!ready ? null : recovering ? <NewPassword /> : session ? <SignedIn /> : <SignedOut />}
      {ready && !recovering && <AiAssistants signedIn={!!session} />}
      <Appearance />
      <LinkDevice />
      <a href="/privacy/" className="self-center text-xs text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300">Privacy</a>
    </div>
  )
}

export function SignedOut() {
  const providers = useAuth(s => s.providers)
  const [mode, setMode] = useState<'in' | 'up' | 'forgot'>('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [tagEmails, setTagEmails] = useState(false)
  const { busy, run, note } = useAction()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      if (mode === 'in') { await signIn(email, password); return }
      if (mode === 'forgot') { await resetPassword(email); return 'Check your email for a link to set a new password.' }
      const needsConfirm = await signUp(email, password, name, tagEmails)
      return needsConfirm ? `Almost done: we sent a confirmation link to ${email.trim()}.` : undefined
    })
  }

  return (
    <Card title={mode === 'up' ? 'Create a Wabble account' : mode === 'forgot' ? 'Reset your password' : 'Sign in with your Wabble account'}
      note="Optional. Keeps your splits and who owes you across devices. Any email works.">
      <form onSubmit={submit} className="flex flex-col gap-2">
        {mode === 'up' && <input className={input} placeholder="Your name (what friends call you)" value={name}
          onChange={e => setName(e.target.value)} autoComplete="name" />}
        <input className={input} type="email" required placeholder="Email" value={email}
          onChange={e => setEmail(e.target.value)} autoComplete="email" />
        {mode !== 'forgot' && <input className={input} type="password" required minLength={8} placeholder="Password"
          value={password} onChange={e => setPassword(e.target.value)}
          autoComplete={mode === 'up' ? 'new-password' : 'current-password'} />}
        {mode === 'up' && (
          <label className="flex items-start gap-2 text-sm py-1">
            <input type="checkbox" className="mt-1 accent-emerald-500" checked={tagEmails}
              onChange={e => setTagEmails(e.target.checked)} />
            <span>Email me when a friend tags me on a new receipt
              <span className="block text-xs text-gray-400">Optional. They may land in junk or Promotions, so check there if you don't see them.</span></span>
          </label>
        )}
        <button className={primary} disabled={busy}>
          {mode === 'up' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : 'Sign in'}
        </button>
        {note}
      </form>
      <div className="flex justify-between text-xs">
        <button onClick={() => setMode(mode === 'up' ? 'in' : 'up')} className="text-emerald-600 font-semibold">
          {mode === 'up' ? 'I have an account' : 'Create an account'}
        </button>
        {mode !== 'forgot' && <button onClick={() => setMode('forgot')} className="text-gray-400">Forgot password?</button>}
      </div>
      {(providers.google || providers.microsoft || providers.passkeys) && (
        <div className="flex flex-col gap-2 pt-1">
          <p className="text-center text-[11px] text-gray-400">or</p>
          {providers.passkeys && <button className={secondary} disabled={busy} onClick={() => run(signInWithPasskey)}>🔑 Sign in with a passkey</button>}
          {providers.google && <button className={secondary} disabled={busy} onClick={() => run(() => signInWith('google'))}>Continue with Google</button>}
          {providers.microsoft && <button className={secondary} disabled={busy} onClick={() => run(() => signInWith('azure'))}>Continue with Microsoft / Outlook</button>}
        </div>
      )}
    </Card>
  )
}

function NewPassword() {
  const [password, setPassword] = useState('')
  const { busy, run, note } = useAction()
  return (
    <Card title="Set a new password">
      <form className="flex flex-col gap-2" onSubmit={e => {
        e.preventDefault()
        void run(async () => { await setNewPassword(password); return 'Password updated.' })
      }}>
        <input className={input} type="password" required minLength={8} placeholder="New password" value={password}
          onChange={e => setPassword(e.target.value)} autoComplete="new-password" />
        <button className={primary} disabled={busy}>Save password</button>
        {note}
      </form>
    </Card>
  )
}

function SignedIn() {
  const user = useAuth(s => s.session!.user)
  const passkeys = useAuth(s => s.providers.passkeys)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const { busy, run, note } = useAction()

  useEffect(() => {
    callApi<Profile>('profile').then(p => {
      setProfile(p); setName(p.display_name ?? ''); setUsername(p.username ?? '')
    }).catch(() => {})
  }, [user.id])

  const save = (patch: Partial<Profile>) => run(async () => {
    const p = await callApi<Profile>('profile', patch)
    setProfile(p); setName(p.display_name ?? ''); setUsername(p.username ?? '')
    return 'Saved'
  })

  return (
    <>
      <Card title={profile?.display_name || user.email || 'Your account'} note={`Signed in as ${user.email}`}>
        <form className="flex flex-col gap-2" onSubmit={e => {
          e.preventDefault()
          void save({ display_name: name, username: username.trim() ? username : null })
        }}>
          <label className="text-xs text-gray-500">Name friends see
            <input className={`${input} mt-1`} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Wab" />
          </label>
          <label className="text-xs text-gray-500">Username
            <div className="flex items-center mt-1">
              <span className="text-gray-400 mr-1">@</span>
              <input className={input} value={username} placeholder="pick one (optional)"
                onChange={e => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''))} maxLength={24} />
            </div>
          </label>
          <label className="flex items-start gap-2 text-sm py-1">
            <input type="checkbox" className="mt-1 accent-emerald-500" checked={!!profile?.discoverable}
              disabled={busy || !profile} onChange={e => void save({ discoverable: e.target.checked })} />
            <span>Let friends find me by my exact @username
              <span className="block text-xs text-gray-400">They can then link you on a split. Your email is never shown.</span></span>
          </label>
          <button className={primary} disabled={busy}>Save</button>
          {note}
        </form>
      </Card>

      <Card title="Emails" note={`Sent to ${user.email ?? 'your email'} from wabbler@wabble.ca. They may land in junk or Promotions: add that address to your contacts to keep them in your inbox.`}>
        <label className="flex items-start gap-2 text-sm py-1">
          <input type="checkbox" className="mt-1 accent-emerald-500" checked={!!profile?.notify_tagged}
            disabled={busy || !profile} onChange={e => void save({ notify_tagged: e.target.checked })} />
          <span>Email me when a friend tags me on a new receipt
            <span className="block text-xs text-gray-400">When a friend links you to someone on their bill, you get an email with the link.</span></span>
        </label>
      </Card>

      {passkeys && <Passkeys />}

      <ChangeEmail current={user.email ?? ''} />
      <ChangePassword />
      <button className={secondary} onClick={() => void signOut()}>Sign out</button>
      <DeleteAccount />
    </>
  )
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Passkeys() {
  const [keys, setKeys] = useState<Passkey[] | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const { busy, run, note } = useAction()
  const reload = () => listPasskeys().then(setKeys).catch(() => setKeys([]))
  useEffect(() => { void reload() }, [])

  return (
    <Card title="Passkeys" note="Sign in with your fingerprint, face or phone instead of a password.">
      {keys && keys.length > 0 && (
        <ul className="flex flex-col divide-y divide-gray-100 dark:divide-gray-700">
          {keys.map((k, i) => (
            <li key={k.id} className="flex items-center gap-3 py-2">
              <span aria-hidden="true">🔑</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{k.friendly_name || `Passkey ${i + 1}`}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Added {shortDate(k.created_at)}{k.last_used_at ? ` · last used ${shortDate(k.last_used_at)}` : ''}
                </p>
              </div>
              {removing === k.id ? (
                <span className="flex gap-1">
                  <button className="text-xs font-semibold px-2 py-1.5 rounded-lg text-gray-500" disabled={busy}
                    onClick={() => setRemoving(null)}>Keep</button>
                  <button className="text-xs font-semibold px-2 py-1.5 rounded-lg bg-red-600 text-white disabled:opacity-50" disabled={busy}
                    onClick={() => run(async () => {
                      await removePasskey(k.id); setRemoving(null); await reload()
                      return 'Passkey removed. Also delete it from your phone or password manager if you like.'
                    })}>Remove</button>
                </span>
              ) : (
                <button className="text-xs font-semibold px-2 py-1.5 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                  aria-label={`Remove ${k.friendly_name || `passkey ${i + 1}`}`} onClick={() => setRemoving(k.id)}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      <button className={secondary} disabled={busy}
        onClick={() => run(async () => { await addPasskey(); await reload(); return 'Passkey added' })}>🔑 Add a passkey</button>
      {note}
    </Card>
  )
}

function ChangeEmail({ current }: { current: string }) {
  const [email, setEmail] = useState('')
  const { busy, run, note } = useAction()
  return (
    <Card title="Change email" note={`Now: ${current}`}>
      <form className="flex flex-col gap-2" onSubmit={e => {
        e.preventDefault()
        void run(async () => {
          if (email.trim().toLowerCase() === current.toLowerCase()) throw new Error("That's already your email.")
          await changeEmail(email)
          const sent = email.trim(); setEmail('')
          return `Check ${sent} for a link to confirm. If your current email gets one too, open both. Until then you keep signing in with ${current}.`
        })
      }}>
        <input className={input} type="email" required placeholder="New email" value={email}
          onChange={e => setEmail(e.target.value)} autoComplete="email" />
        <button className={primary} disabled={busy}>Change email</button>
        {note}
      </form>
    </Card>
  )
}

function ChangePassword() {
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const { busy, run, note } = useAction()
  return (
    <Card title="Change password" note="Signed in with Google, Microsoft or a passkey? This adds a password as another way in.">
      <form className="flex flex-col gap-2" onSubmit={e => {
        e.preventDefault()
        void run(async () => {
          if (password !== again) throw new Error("The two passwords don't match.")
          await setNewPassword(password)
          setPassword(''); setAgain('')
          return 'Password changed.'
        })
      }}>
        <input className={input} type="password" required minLength={8} placeholder="New password (8+ characters)"
          value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" />
        <input className={input} type="password" required minLength={8} placeholder="Type it again"
          value={again} onChange={e => setAgain(e.target.value)} autoComplete="new-password" />
        <button className={primary} disabled={busy}>Change password</button>
        {note}
      </form>
    </Card>
  )
}

function DeleteAccount() {
  const [sure, setSure] = useState(false)
  const { busy, run, note } = useAction()
  const danger = 'w-full rounded-xl font-semibold py-2.5 text-sm active:scale-[.98] transition-all disabled:opacity-50'
  return (
    <section className="rounded-2xl border border-red-200 dark:border-red-900/60 px-4 py-4 flex flex-col gap-3">
      <div>
        <h2 className="font-semibold text-red-700 dark:text-red-400">Delete account</h2>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
          Removes your Wabble account, name and @username. Your splits stay on this browser and stay shared with your
          friends; they just won't be linked to you. This is also your WabWay login, so it can't be undone.
        </p>
      </div>
      {!sure ? (
        <button className={`${danger} border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40`}
          onClick={() => setSure(true)}>Delete my account…</button>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button className={secondary} disabled={busy} onClick={() => setSure(false)}>Cancel</button>
          <button className={`${danger} bg-red-600 hover:bg-red-700 text-white`} disabled={busy}
            onClick={() => run(async () => {
              await deleteAccount(() => callApi('forget_account'))
              return 'Account deleted.'
            })}>{busy ? 'Deleting…' : 'Yes, delete it'}</button>
        </div>
      )}
      {note}
    </section>
  )
}

/** Shows a QR code that makes another browser "this one" (same History and
 *  claims), with or without an account. */
function LinkDevice() {
  const [qr, setQr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const url = deviceLinkUrl()
  const show = async () => setQr(qr ? null : await QRCode.toDataURL(url, { margin: 1, width: 220 }))
  return (
    <Card title="Use on another device"
      note="Scan with your other phone or laptop to share this browser's splits without an account. Only show it to yourself: whoever scans it can act as you here.">
      <button className={secondary} onClick={show}>{qr ? 'Hide QR code' : 'Show QR code'}</button>
      {qr && (
        <div className="flex flex-col items-center gap-2">
          <img src={qr} alt="Link this device" className="w-48 h-48 rounded-lg bg-white p-1" />
          <button className="text-xs text-emerald-600 font-semibold" onClick={async () => {
            await navigator.clipboard.writeText(url); setCopied(true)
          }}>{copied ? 'Copied' : 'Copy link instead'}</button>
        </div>
      )}
    </Card>
  )
}

const THEMES: { mode: ThemeMode; label: string }[] = [
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
  { mode: 'auto', label: 'Auto' },
]

/** Light / Dark / Auto, saved on this device (lib/theme.ts). */
const CONNECTOR_URL = 'https://receipts.wabble.ca/mcp'
interface Connector { id: string; client_name: string; can_write: boolean; created_at: string; last_used_at: string | null }

/** Claude, ChatGPT & co. can split bills for you: add Receipts as a connector. */
function AiAssistants({ signedIn }: { signedIn: boolean }) {
  const [list, setList] = useState<Connector[] | null>(null)
  const [copied, setCopied] = useState(false)
  const { busy, run, note } = useAction()
  const reload = () => callApi<{ connectors: Connector[] }>('connectors').then(r => setList(r.connectors)).catch(() => setList([]))
  useEffect(() => { if (signedIn) void reload(); else setList(null) }, [signedIn])

  const copy = () => navigator.clipboard?.writeText(CONNECTOR_URL).then(() => {
    setCopied(true); setTimeout(() => setCopied(false), 1500)
  })

  return (
    <Card title="Connect an AI assistant"
      note="Send Claude (or another assistant) a photo of a bill and say who had what. It splits it here and gives you the link.">
      <div className="flex gap-2">
        <code className="flex-1 truncate rounded-xl bg-gray-100 dark:bg-gray-900 px-3 py-2 text-xs">{CONNECTOR_URL}</code>
        <button onClick={copy} className="rounded-xl border border-gray-200 dark:border-gray-600 px-3 text-xs font-semibold">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <ol className="text-xs text-gray-500 dark:text-gray-400 list-decimal pl-4 flex flex-col gap-0.5">
        <li>In Claude: Settings → Connectors → Add custom connector.</li>
        <li>Paste the address above and add it.</li>
        <li>Press Connect, then sign in here with your Wabble account and allow it.</li>
      </ol>
      {!signedIn && <p className="text-xs text-gray-400">You'll need a Wabble account (sign in above), so your bills stay yours.</p>}
      {list && list.length > 0 && (
        <ul className="flex flex-col gap-2 pt-1">
          {list.map(c => (
            <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{c.client_name}</span>
                <span className="block text-[11px] text-gray-400">
                  {c.can_write ? 'Can split and edit bills' : 'Read only'} · added {shortDate(c.created_at)}
                  {c.last_used_at ? ` · used ${shortDate(c.last_used_at)}` : ''}
                </span>
              </span>
              <button disabled={busy} className="text-xs text-rose-600 font-semibold shrink-0"
                onClick={() => run(async () => { await callApi('revoke_connector', { id: c.id }); await reload(); return 'Disconnected' })}>
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
      {note}
    </Card>
  )
}

function Appearance() {
  const mode = useTheme(s => s.mode)
  return (
    <Card title="Appearance" note="Auto matches your phone or computer. Saved on this device.">
      <div role="radiogroup" aria-label="Appearance" className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-900">
        {THEMES.map(t => (
          <button key={t.mode} role="radio" aria-checked={mode === t.mode} onClick={() => setTheme(t.mode)}
            className={`min-h-[40px] rounded-lg text-sm font-semibold transition-colors ${
              mode === t.mode
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'}`}>
            {t.label}
          </button>
        ))}
      </div>
    </Card>
  )
}
