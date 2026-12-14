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
  const iClaimedSomeone = claims.some(c => c.mine)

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
          title={claim.account ? 'Linked to a wabble.ca account' : 'Claimed on their device'}>
          ✓ {claim.account_name ?? 'Claimed'}
        </span>
        {isCreator && (
          <button disabled={busy} onClick={() => { if (confirm('Undo their "This is me"?')) void run('unclaim') }}
            className={`${link} text-gray-400`}>Undo</button>
        )}
      </span>
    )
  }
  if (iClaimedSomeone) return null
  return (
    <button disabled={busy} onClick={() => run('claim')}
      className="text-[11px] font-semibold px-2 py-0.5 rounded-full border border-violet-400 text-violet-600 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/30 active:scale-[.97] transition-all disabled:opacity-50">
      This is me
    </button>
  )
}
