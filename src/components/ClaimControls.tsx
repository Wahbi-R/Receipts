import { useState } from 'react'
import { useClaims, claimFor } from '../store/useClaims'
import { useSplitStore } from '../store/useSplitStore'
import { callApi, type ClaimInfo } from '../lib/receiptsApi'

/**
 * "This is me" on a person of a shared split. Claiming ties that spot to this
 * browser (or your account), so the split shows up in your History and your
 * share counts toward what you owe / are owed. One person per split.
 */
export default function ClaimControls({ personId }: { personId: number }) {
  const splitId = useSplitStore(s => s.splitId)
  const { claims, isCreator, splitId: claimsFor } = useClaims()
  const [busy, setBusy] = useState(false)
  if (!splitId || claimsFor !== splitId) return null

  const claim = claimFor(claims, personId)

  const run = async (action: 'claim' | 'unclaim') => {
    setBusy(true)
    try {
      const res = await callApi<{ claims: ClaimInfo[] }>(action, { id: splitId, person_id: personId })
      useClaims.getState().set(splitId, res.claims)
    } catch (e) {
      useSplitStore.getState().showToast((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pill = 'text-[10px] font-semibold px-1.5 py-0.5 rounded-full'
  const link = 'text-[11px] font-semibold underline-offset-2 hover:underline disabled:opacity-50'

  if (claim?.mine) {
    return (
      <span className="flex items-center gap-1.5">
        <span className={`${pill} text-violet-700 dark:text-violet-300 bg-violet-100 dark:bg-violet-900/40`}>✓ You</span>
        <button disabled={busy} onClick={() => run('unclaim')} className={`${link} text-gray-400`}>Not me</button>
      </span>
    )
  }
  if (claim) {
    return (
      <span className="flex items-center gap-1.5">
        <span className={`${pill} text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700`}
          title={claim.account ? 'Linked to a Wabble account' : 'Claimed on their device'}>
          ✓ {claim.account_name ?? 'Claimed'}
        </span>
        {isCreator && (
          <button disabled={busy} onClick={() => { if (confirm('Undo their "This is me"?')) void run('unclaim') }}
            className={`${link} text-gray-400`}>Undo</button>
        )}
      </span>
    )
  }
  // Unclaimed: picking yourself happens in the "Which one are you?" card.
  return null
}

/**
 * The claimed account's @username, small and grey under the person's name, so
 * others can find them by it later. Only findable accounts send one (receipt-api).
 */
export function ClaimHandle({ personId, name }: { personId: number; name: string }) {
  const splitId = useSplitStore(s => s.splitId)
  const { claims, splitId: claimsFor } = useClaims()
  if (!splitId || claimsFor !== splitId) return null
  const username = claimFor(claims, personId)?.username
  if (!username || name.trim().toLowerCase() === `@${username}`) return null
  return <span className="text-[11px] font-normal text-gray-400">@{username}</span>
}

/**
 * "Which one are you?" at the top of a shared split's summary, for a viewer who
 * hasn't picked themselves yet: one big tap on their name ties that person to
 * them, so the bill lands in their History and counts toward what they owe.
 */
export function WhoAreYou({ people }: { people: { id: number; name: string; color: string }[] }) {
  const splitId = useSplitStore(s => s.splitId)
  const { claims, splitId: claimsFor } = useClaims()
  const [busy, setBusy] = useState<number | null>(null)
  if (!splitId || claimsFor !== splitId || claims.some(c => c.mine)) return null
  const open = people.filter(p => !claimFor(claims, p.id))
  if (!open.length) return null

  const pick = async (person: { id: number; name: string }) => {
    setBusy(person.id)
    try {
      const res = await callApi<{ claims: ClaimInfo[] }>('claim', { id: splitId, person_id: person.id })
      useClaims.getState().set(splitId, res.claims)
      useSplitStore.getState().showToast(`Got it, you're ${person.name}`)
    } catch (e) {
      useSplitStore.getState().showToast((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rounded-2xl border-2 border-violet-400/70 bg-violet-50 dark:bg-violet-950/30 px-4 py-3">
      <p className="text-sm font-bold text-violet-700 dark:text-violet-300">Which one are you?</p>
      <p className="text-xs text-violet-700/80 dark:text-violet-300/80 mb-2.5">
        Tap your name to save this bill to your History and keep track of what you owe.
      </p>
      <div className="flex flex-wrap gap-2">
        {open.map(p => (
          <button key={p.id} disabled={busy !== null} onClick={() => void pick(p)}
            className="flex items-center gap-1.5 pl-2 pr-3 py-1.5 rounded-full text-sm font-semibold bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm hover:border-violet-400 active:scale-[.97] transition-all disabled:opacity-50">
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: p.color }} />
            {busy === p.id ? 'Saving…' : p.name}
          </button>
        ))}
      </div>
    </div>
  )
}
