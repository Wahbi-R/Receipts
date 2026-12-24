// Who owes what on a split: each person's items by their portions, then tax, tip
// and discount spread in proportion. Same maths as the site's Summary.
export type ShareItem = { id: number; quantity: number; total_price: number }
export type Weights = Record<string, number>

export function itemShares(items: ShareItem[], assignments: Record<string, Weights>, tax: number, tip: number,
  discount: number, memberIds: string[]): Record<string, number> {
  const sub: Record<string, number> = Object.fromEntries(memberIds.map(m => [m, 0]))
  const itemsTotal = items.reduce((a, i) => a + Number(i.total_price || 0), 0)
  for (const it of items) {
    const w = assignments[String(it.id)] ?? {}
    const claimed = Object.values(w).reduce((a, b) => a + Number(b), 0)
    if (claimed <= 0) continue
    const qty = it.quantity > 0 ? it.quantity : claimed
    const divisor = claimed > qty ? claimed : qty
    for (const [m, weight] of Object.entries(w)) if (m in sub) sub[m] += Number(weight) / divisor * Number(it.total_price)
  }
  const grand = itemsTotal > 0 ? itemsTotal : Object.values(sub).reduce((a, b) => a + b, 0)
  const extras = tax + tip - discount, n = Object.keys(sub).length
  return Object.fromEntries(Object.entries(sub).map(([m, s]) =>
    [m, s + extras * (grand > 0 ? s / grand : (n ? 1 / n : 0))]))
}
