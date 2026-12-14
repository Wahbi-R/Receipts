// Linking people on the People step, before the split has a link: "that's me"
// and friends picked from suggestions / @username. They're sent to the server
// right after the split is first saved (only its creator can link friends).
import { create } from 'zustand'
import { callApi, type ClaimInfo } from './receiptsApi'
import { useClaims } from '../store/useClaims'
import { useSplitStore } from '../store/useSplitStore'

export type LinkTarget = { kind: 'me' } | { kind: 'friend'; id: string; name: string }

interface PendingLinks {
  links: Record<number, LinkTarget>   // person id -> who they are
  set(personId: number, target: LinkTarget | null): void
}

export const usePendingLinks = create<PendingLinks>(set => ({
  links: {},
  set: (personId, target) => set(s => {
    const links = { ...s.links }
    if (target?.kind === 'me') for (const [k, v] of Object.entries(links)) if (v.kind === 'me') delete links[Number(k)]
    if (target) links[personId] = target
    else delete links[personId]
    return { links }
  }),
}))

/** Send the queued links for a split that now exists. */
export async function flushLinks(splitId: string) {
  const { links } = usePendingLinks.getState()
  const people = new Set(useSplitStore.getState().people.map(p => p.id))
  let claims: ClaimInfo[] | null = null
  for (const [pid, target] of Object.entries(links)) {
    const personId = Number(pid)
    if (!people.has(personId)) continue
    try {
      const res = target.kind === 'me'
        ? await callApi<{ claims: ClaimInfo[] }>('claim', { id: splitId, person_id: personId })
        : await callApi<{ claims: ClaimInfo[] }>('link_friend', { id: splitId, person_id: personId, friend: target.id })
      claims = res.claims
    } catch (err) {
      console.warn('link failed', target, err)
    }
  }
  usePendingLinks.setState({ links: {} })
  if (claims) useClaims.getState().set(splitId, claims, true)
}
