export interface Item {
  id: number
  /** As printed on the receipt. */
  name: string
  /** English translation when [name] isn't English (scan / WabWay). */
  name_en?: string
  quantity: number
  unit_price: number
  total_price: number
}

export interface Receipt {
  title?: string
  /** ISO code (e.g. "JPY"); absent means dollars. Set by WabWay. */
  currency?: string
  /** The payer's home currency (e.g. "CAD") and the rate actually used —
   *  WabWay's home amount ÷ amount, so it includes their override and any
   *  card fee. Lets the split show "¥8,570 ≈ C$76.18". */
  home_currency?: string
  home_rate?: number
  /** Several people paid (set by WabWay): person id → what they put in. */
  payers?: Record<string, number>
  items: Item[]
  subtotal: number
  discount: number
  tax: number
  tip: number
  total: number
}

export interface Person {
  id: number
  name: string
  color: string
}

/** itemId → { personId: weight }  weight=portions (e.g. 2 means twice as much) */
export type Assignments = Record<number, Record<number, number>>

export type Screen = 'upload' | 'items' | 'people' | 'assign' | 'summary' | 'history' | 'account'

export interface HistoryEntry {
  ts: string
  msg: string
  /** Who made the change, stamped by the server: the person they claimed on this
   *  split, or their account name; null when they hadn't said who they are. */
  by?: string | null
  by_account?: boolean
}

export interface SupabaseSplit {
  id: string
  created_at: string
  expires_at: string
  receipt: Receipt
  people: Person[]
  assignments: Record<string, Record<string, number>>
  approvals?: Record<string, boolean>
  paid?: Record<string, boolean>
  history?: HistoryEntry[]
}
