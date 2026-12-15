// Turns this device's unsaved edits into History lines, so every change to a
// shared bill shows up there: items, prices, people, tax and tip, and who had
// what ("Sprite moved from Anojan to Marco"). Compares against the last saved
// (or last received) version of the bill, so edits made quickly in a row, like
// taking Anojan off an item and putting Marco on it, become one line.
// Payer, photos, approvals and "paid" are logged where they happen.
import type { Assignments, Item, Person, Receipt } from '../types'
import type { SyncSnapshot } from '../store/useSplitStore'
import { fixLegacyEqualSplit } from '../store/useSplitStore'
import { formatMoney } from './money'

type Weights = Record<string, number>

function parse<T>(json: string | undefined, fallback: T): T {
  try { return (JSON.parse(json ?? 'null') as T) ?? fallback } catch { return fallback }
}

function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

const itemName = (i: Item) => i.name_en || i.name
const same = (a: number, b: number) => Math.abs((a ?? 0) - (b ?? 0)) < 1e-6

export function describeChanges(
  synced: SyncSnapshot | null,
  state: { receipt: Receipt; people: Person[]; assignments: Assignments },
): string[] {
  if (!synced) return []
  const money = (n: number) => formatMoney(n, state.receipt.currency)
  const lines: string[] = []

  // People
  const oldPeople = parse<Person[]>(synced.people, [])
  const oldById = new Map(oldPeople.map(p => [p.id, p]))
  const newById = new Map(state.people.map(p => [p.id, p]))
  state.people.forEach(p => {
    const o = oldById.get(p.id)
    if (!o) lines.push(`Added ${p.name} to the bill`)
    else if (o.name !== p.name) lines.push(`${o.name} renamed to ${p.name}`)
  })
  oldPeople.forEach(p => { if (!newById.has(p.id)) lines.push(`Removed ${p.name} from the bill`) })

  // Receipt: title, items, amounts
  const oldR = parse<Receipt | null>(synced.receipt, null)
  if (oldR) {
    const r = state.receipt
    if ((oldR.title ?? '') !== (r.title ?? '')) lines.push(r.title ? `Renamed the bill to "${r.title}"` : 'Cleared the bill name')
    const oldItems = new Map((oldR.items ?? []).map(i => [i.id, i]))
    const newIds = new Set(r.items.map(i => i.id))
    r.items.forEach(i => {
      const o = oldItems.get(i.id)
      if (!o) { lines.push(`Added ${itemName(i)} (${money(i.total_price)})`); return }
      if (o.name !== i.name) lines.push(`${itemName(o)} renamed to ${itemName(i)}`)
      if (!same(o.quantity, i.quantity)) lines.push(`${itemName(i)}: quantity ${o.quantity} → ${i.quantity}`)
      if (!same(o.total_price, i.total_price)) lines.push(`${itemName(i)}: price ${money(o.total_price)} → ${money(i.total_price)}`)
    })
    ;(oldR.items ?? []).forEach(o => { if (!newIds.has(o.id)) lines.push(`Removed ${itemName(o)}`) })
    const metas: [keyof Receipt, string][] = [['subtotal', 'Subtotal'], ['discount', 'Discount'], ['tax', 'Tax'], ['tip', 'Tip']]
    metas.forEach(([k, label]) => {
      const a = Number(oldR[k] ?? 0), b = Number(r[k] ?? 0)
      if (!same(a, b)) lines.push(`${label} ${money(a)} → ${money(b)}`)
    })
  }

  // Who had what
  const oldA = parse<Record<string, Weights>>(synced.assignments, {})
  const nameOf = new Map(state.people.map(p => [String(p.id), p.name]))
  const moves: string[] = []
  state.receipt.items.forEach(item => {
    if (oldR && !(oldR.items ?? []).some(o => o.id === item.id) && !Object.keys(state.assignments[item.id] ?? {}).length) return
    const before = fixLegacyEqualSplit(item.quantity, (oldA[String(item.id)] ?? {}) as unknown as Record<number, number>) as unknown as Weights
    const after = (state.assignments[item.id] ?? {}) as unknown as Weights
    const ids = new Set([...Object.keys(before), ...Object.keys(after)].filter(id => nameOf.has(id)))
    const removed: string[] = [], added: string[] = []
    let portions = false
    ids.forEach(id => {
      const b = before[id], a = after[id]
      if (b !== undefined && a === undefined) removed.push(nameOf.get(id)!)
      else if (b === undefined && a !== undefined) added.push(nameOf.get(id)!)
      else if (b !== undefined && a !== undefined && !same(a, b)) portions = true
    })
    const name = itemName(item)
    if (removed.length && added.length) moves.push(`${name} moved from ${list(removed)} to ${list(added)}`)
    else if (added.length) moves.push(`${list(added)} added to ${name}`)
    else if (removed.length) moves.push(`${list(removed)} taken off ${name}`)
    else if (portions) moves.push(`${name}: changed how it's split`)
  })
  if (moves.length > 4) lines.push(`Changed who had what on ${moves.length} items`)
  else lines.push(...moves)

  return lines
}
