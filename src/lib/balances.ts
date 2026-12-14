// Who owes whom on one split, from the caller's side ("you"), for the History
// dashboard. Uses the same per-person totals as the Summary screen.
import { calcPersonTotals } from '../store/useSplitStore'
import { receiptCurrency } from './money'
import type { HistorySplit } from './receiptsApi'
import type { Assignments } from '../types'

export interface Debt {
  /** The other side: who owes you, or who you owe. */
  name: string
  color: string
  amount: number
  currency: string
}

export type SplitStatus =
  | { kind: 'unclaimed' }   // you haven't said which person you are
  | { kind: 'no-payer' }    // nobody's set as the one who paid
  | { kind: 'settled' }
  | { kind: 'open'; owedToYou: Debt[]; youOwe: Debt[] }

const CENT = 0.005

export function splitStatus(s: HistorySplit): SplitStatus {
  const me = new Set(s.claims.filter(c => c.mine).map(c => c.person_id))
  if (!me.size) return { kind: 'unclaimed' }
  const payers = Object.entries(s.receipt.payers ?? {})
    .map(([id, amount]) => ({ id: Number(id), amount }))
    .filter(p => p.amount > 0)
  if (!payers.length) return { kind: 'no-payer' }

  const currency = receiptCurrency(s.receipt.currency)
  const paid = s.paid ?? {}
  const totals = calcPersonTotals(s.receipt, s.people, s.assignments as Assignments)
  const owedToYou: Debt[] = []
  const youOwe: Debt[] = []
  const debt = (p: { name: string; color: string }, amount: number): Debt =>
    ({ name: p.name, color: p.color, amount, currency })

  if (payers.length === 1) {
    const payer = s.people.find(p => p.id === payers[0].id)
    if (!payer) return { kind: 'no-payer' }
    for (const t of totals) {
      if (t.person.id === payer.id || paid[t.person.id] || t.total < CENT) continue
      if (me.has(payer.id) && !me.has(t.person.id)) owedToYou.push(debt(t.person, t.total))
      else if (me.has(t.person.id) && !me.has(payer.id)) youOwe.push(debt(payer, t.total))
    }
  } else {
    // Several payers: each person's balance is what they put in minus their share;
    // you settle with "the group" rather than one person.
    const group = { name: 'the group', color: '#9ca3af' }
    const gave = (id: number) => payers.find(p => p.id === id)?.amount ?? 0
    const net = totals.filter(t => me.has(t.person.id) && !paid[t.person.id])
      .reduce((sum, t) => sum + gave(t.person.id) - t.total, 0)
    if (net > CENT) owedToYou.push(debt(group, net))
    if (net < -CENT) youOwe.push(debt(group, -net))
  }
  return owedToYou.length || youOwe.length ? { kind: 'open', owedToYou, youOwe } : { kind: 'settled' }
}

/** Adds debts up per person (by name, case-insensitive) and currency. */
export function sumDebts(debts: Debt[]): Debt[] {
  const by = new Map<string, Debt>()
  for (const d of debts) {
    const key = `${d.name.trim().toLowerCase()}|${d.currency}`
    const cur = by.get(key)
    by.set(key, cur ? { ...cur, amount: cur.amount + d.amount } : { ...d })
  }
  return [...by.values()].sort((a, b) => b.amount - a.amount)
}
