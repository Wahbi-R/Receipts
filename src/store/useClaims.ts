import { create } from 'zustand'
import type { ClaimInfo } from '../lib/receiptsApi'

/** "This is me" state of the split being viewed (from receipt-api). */
interface ClaimsState {
  splitId: string | null
  claims: ClaimInfo[]
  isCreator: boolean
  set(splitId: string | null, claims: ClaimInfo[], isCreator?: boolean): void
}

export const useClaims = create<ClaimsState>(set => ({
  splitId: null,
  claims: [],
  isCreator: false,
  set: (splitId, claims, isCreator) => set(s => ({
    splitId, claims, isCreator: isCreator ?? (s.splitId === splitId ? s.isCreator : false),
  })),
}))

export const claimFor = (claims: ClaimInfo[], personId: number) => claims.find(c => c.person_id === personId)
export const myPersonIds = (claims: ClaimInfo[]) => claims.filter(c => c.mine).map(c => c.person_id)
