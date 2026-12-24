// The bill tools for AI assistants — a port of wabway-server's wabway_bills.py
// (split_bill, get_bills, update_bill), so a bill reads the same whichever
// connector made it, plus get_bill and hide_bill. Everything is keyed by the
// account's owner string (u:<Wabble user id>), like the site's History.
import { db, IMAGE_BUCKET, rememberSplit } from '../_shared/db.ts'

export class ToolError extends Error {}

export interface Ctx { owner: string; canWrite: boolean }

const SITE = 'https://receipts.wabble.ca'
export const linkFor = (id: string) => `${SITE}/?s=${id}`

// Same palette as the site (PERSON_COLORS in src/store/useSplitStore.ts).
const PERSON_COLORS = [
  '#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4', '#F97316',
  '#84CC16', '#6366F1', '#14B8A6', '#E11D48', '#A855F7', '#0EA5E9', '#D97706', '#64748B',
]
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'IDR', 'VND'])
const MAX_PEOPLE = 40
const MAX_PHOTO = 10 * 1024 * 1024
const IMAGE_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }
const MY_ALIASES = ['me', 'i', 'myself', 'you', 'self']

type Args = Record<string, unknown>
type Item = { id: number; name: string; name_en?: string; quantity: number; unit_price: number; total_price: number }
type Weights = Record<string, number>
type Split = {
  id: string; created_at: string; receipt: Record<string, any>; people: { id: number; name: string; color?: string }[]
  assignments: Record<string, Weights>; paid: Record<string, boolean>; history: any[]
}

// ── Small helpers (wabway_mcp.py) ───────────────────────────────────────────
export const fold = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const decimals = (c: string) => (ZERO_DECIMAL.has(c) ? 0 : 2)
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d

function num(v: unknown, field: string, allowZero = true): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (v === null || v === undefined || v === '' || Number.isNaN(n)) throw new ToolError(`${field} must be a number.`)
  if (n < 0 || (n === 0 && !allowZero)) throw new ToolError(allowZero ? `${field} can't be negative.` : `${field} must be more than 0.`)
  return n
}
function money(args: Args, key: string): number | null {
  const v = args[key]
  if (v === null || v === undefined || v === '') return null
  return round(num(v, key), 2)
}
function text(args: Args, key: string, max = 500, required = false): string | null {
  const v = args[key]
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) {
    if (required) throw new ToolError(`${key} is required.`)
    return null
  }
  if (!['string', 'number'].includes(typeof v)) throw new ToolError(`${key} must be text.`)
  const s = String(v).trim()
  if (s.length > max) throw new ToolError(`${key} is too long (max ${max} characters).`)
  return s
}
function currencyArg(args: Args): string | null {
  const v = text(args, 'currency', 3)
  if (v !== null && !/^[A-Za-z]{3}$/.test(v)) throw new ToolError('currency must be a 3-letter code like JPY.')
  return v ? v.toUpperCase() : null
}
function requireWrite(ctx: Ctx) {
  if (!ctx.canWrite) throw new ToolError('This connection is read-only. Reconnect and allow creating and changing bills.')
}

/** personTotals from receipt_items.dart: items by portions, extras in proportion. */
function itemShares(items: Item[], assignments: Record<string, Weights>, tax: number, tip: number,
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

type Who = (name: unknown, field: string) => string

/** An item's had_by (names, or {name, portions}) → {person id: portions}. */
function hadByWeights(hadBy: unknown[], qty: number, who: Who, field: string): Weights {
  const w: Weights = {}
  hadBy.forEach((h, j) => {
    const [name, portions] = h && typeof h === 'object' ? [(h as any).name, (h as any).portions] : [h, undefined]
    const id = who(name, `${field}[${j}]`)
    w[id] = (w[id] ?? 0) + (portions !== undefined && portions !== null ? num(portions, `${field}[${j}].portions`, false) : 0)
  })
  const ids = Object.keys(w)
  if (ids.length) {
    const given = Object.values(w).reduce((a, b) => a + b, 0)
    const even = ids.filter(m => w[m] === 0)
    if (even.length) {
      const each = given < qty ? Math.max(qty - given, 0) / even.length : 1
      for (const m of even) w[m] = each > 0 ? each : 1
    }
  }
  return w
}

interface Bill {
  items: Item[]; assignments: Record<string, Weights>; tax: number; tip: number; discount: number
  total: number; contributions: Record<string, number>; paidBy: string; shares: Record<string, number>
}

/** The items / payers / split arguments (wabway_mcp._parse_bill). */
function parseBill(args: Args, dec: number, who: Who, everyone: () => string[]): Bill {
  const rawItems = (args.items ?? []) as unknown[]
  if (!Array.isArray(rawItems) || rawItems.length > 200) throw new ToolError('items must be a list (at most 200).')
  const tax = money(args, 'tax') ?? 0, tip = money(args, 'tip') ?? 0, discount = money(args, 'discount') ?? 0
  const items: Item[] = [], assignments: Record<string, Weights> = {}
  rawItems.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new ToolError('Each item must be an object with name, quantity and total_price.')
    const it = raw as Args
    const qty = num(it.quantity ?? 1, `items[${i}].quantity`, false)
    const price = num(it.total_price ?? 0, `items[${i}].total_price`)
    const name = text(it, 'name', 200, true)!
    const row: Item = { id: i, name, quantity: qty, unit_price: round(price / qty, 2), total_price: price }
    const en = text(it, 'name_en', 200)
    if (en && en !== name) row.name_en = en
    items.push(row)
    const w = hadByWeights((it.had_by ?? []) as unknown[], qty, who, `items[${i}].had_by`)
    if (Object.keys(w).length) assignments[String(i)] = w
  })
  const itemsTotal = items.reduce((a, i) => a + i.total_price, 0)
  let total: number | null = items.length ? itemsTotal + tax + tip - discount : null
  const amount = money(args, 'amount')
  if (total !== null && amount !== null && Math.abs(amount - total) > Math.max(1, 10 ** -dec)) {
    throw new ToolError(`The items + tax + tip − discount come to ${total.toFixed(dec)} but amount is ${amount.toFixed(dec)} — check for a missed or misread line.`)
  }
  total = round(total ?? amount ?? 0, 2)
  if (total <= 0) throw new ToolError('amount (or items) is required.')

  let contributions: Record<string, number> = {}
  let paidBy: string
  const rawPayers = args.payers
  if (rawPayers) {
    if (!Array.isArray(rawPayers)) throw new ToolError('payers must be a list like [{"name": "Ber", "amount": 10000}].')
    rawPayers.forEach((p, j) => {
      if (!p || typeof p !== 'object') throw new ToolError('Each payer must be an object with name and amount.')
      const id = who((p as Args).name, `payers[${j}]`)
      contributions[id] = (contributions[id] ?? 0) + num((p as Args).amount, `payers[${j}].amount`)
    })
    const handed = Object.values(contributions).reduce((a, b) => a + b, 0)
    const change = round(handed - total, 2)
    if (change > 0.005) {
      if (!args.change_to) throw new ToolError(`The payers handed over ${handed.toFixed(dec)} for a ${total.toFixed(dec)} bill, so ${change.toFixed(dec)} came back as change. Ask who got the change and pass change_to (or give each person's net amount).`)
      const ch = who(args.change_to, 'change_to')
      if ((contributions[ch] ?? 0) < change - 0.005) throw new ToolError('change_to put in less than the change — check the amounts.')
      contributions[ch] -= change
    } else if (change < -0.005) {
      throw new ToolError(`The payers only add up to ${handed.toFixed(dec)}, but the bill is ${total.toFixed(dec)}. Who covered the other ${(-change).toFixed(dec)}?`)
    }
    contributions = Object.fromEntries(Object.entries(contributions).filter(([, v]) => v > 0.005).map(([k, v]) => [k, round(v, 2)]))
    paidBy = Object.entries(contributions).sort((a, b) => b[1] - a[1])[0][0]
  } else {
    paidBy = who(args.paid_by || 'me', 'paid_by')
  }

  let shares: Record<string, number> = {}
  const rawShares = args.shares
  if (Object.keys(assignments).length) {
    shares = itemShares(items, assignments, tax, tip, discount, everyone())
  } else if (Array.isArray(rawShares) && rawShares.length) {
    rawShares.forEach((s, j) => {
      const id = who((s as Args)?.name, `shares[${j}]`)
      shares[id] = (shares[id] ?? 0) + num((s as Args)?.amount, `shares[${j}].amount`)
    })
  } else {
    const list = Array.isArray(args.split_with) ? args.split_with : []
    const ids = [...new Set(list.length ? list.map(n => who(n, 'split_with')) : everyone())]
    for (const m of ids) shares[m] = total / ids.length
  }
  shares = Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, round(v, dec)]).filter(([, v]) => (v as number) > 0))
  const covered = Object.values(shares).reduce((a, b) => a + b, 0)
  if (covered - total > Math.max(1, 10 ** -dec) * Object.keys(shares).length) {
    throw new ToolError(`The shares add up to ${covered.toFixed(dec)}, more than the ${total.toFixed(dec)} bill.`)
  }
  return { items, assignments, tax, tip, discount, total, contributions, paidBy, shares }
}

// ── Who "me" is ──────────────────────────────────────────────────────────────
async function ownerName(ctx: Ctx): Promise<string> {
  const { data } = await db.from('accounts').select('display_name, username').eq('user_id', ctx.owner.slice(2)).maybeSingle()
  return (data?.display_name || '').trim() || 'Me'
}

class People {
  names: string[] = []
  private owner: string | null = null
  constructor(private ctx: Ctx) {}
  async init(listed: string[]) {
    for (const n of listed) this.add(await this.expand(n))
    return this
  }
  async expand(raw: string) {
    if (MY_ALIASES.includes(fold(raw))) {
      if (this.owner === null) this.owner = await ownerName(this.ctx)
      return this.owner
    }
    return raw
  }
  add(name: string): number {
    const i = this.names.findIndex(n => fold(n) === fold(name))
    if (i >= 0) return i
    if (this.names.length >= MAX_PEOPLE) throw new ToolError(`At most ${MAX_PEOPLE} people on one bill.`)
    this.names.push(name)
    return this.names.length - 1
  }
  /** Sync lookup once init() has run (the owner's name is known by then). */
  who: Who = (name, field) => {
    const raw = String(name ?? '').trim()
    if (!raw) throw new ToolError(`${field}: a name is required.`)
    if (MY_ALIASES.includes(fold(raw))) return String(this.add(this.owner ?? 'Me'))
    const exact = this.names.findIndex(n => fold(n) === fold(raw))
    if (exact >= 0) return String(exact)
    const first = this.names.map((n, i) => [n, i] as const).filter(([n]) => fold(n).split(' ')[0] === fold(raw))
    if (first.length === 1) return String(first[0][1])
    throw new ToolError(`${field}: "${raw}" isn't in people (${this.names.join(', ')}). Add them to people, or use the name as listed.`)
  }
  get me(): number | null {
    if (this.owner === null) return null
    const i = this.names.findIndex(n => fold(n) === fold(this.owner))
    return i >= 0 ? i : null
  }
  everyone = () => this.names.map((_, i) => String(i))
}

// ── Photos ───────────────────────────────────────────────────────────────────
function sniff(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg'
  if (b[0] === 0x89 && b[1] === 0x50) return 'png'
  if (b[0] === 0x47 && b[1] === 0x49) return 'gif'
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  return null
}
async function photoArg(args: Args): Promise<{ data: Uint8Array; ext: string } | null> {
  const b64 = args.photo_base64, url = args.photo_url
  if (!b64 && !url) return null
  let data: Uint8Array
  if (b64) {
    try {
      const s = atob(String(b64).split(',').pop()!.replace(/\s/g, ''))
      data = Uint8Array.from(s, c => c.charCodeAt(0))
    } catch { throw new ToolError("photo_base64 isn't valid base64.") }
  } else {
    if (!String(url).startsWith('https://')) throw new ToolError('photo_url must be an https:// link.')
    const res = await fetch(String(url)).catch(e => { throw new ToolError(`Couldn't download photo_url: ${e}`) })
    if (!res.ok) throw new ToolError(`Couldn't download photo_url (${res.status}).`)
    data = new Uint8Array(await res.arrayBuffer())
  }
  if (data.length > MAX_PHOTO) throw new ToolError('The photo is over 10 MB.')
  const ext = sniff(data)
  if (!ext) throw new ToolError('The receipt photo must be a JPEG, PNG, WebP or GIF.')
  return { data, ext }
}
async function uploadPhoto(splitId: string, data: Uint8Array, ext: string): Promise<string | null> {
  const { data: existing } = await db.storage.from(IMAGE_BUCKET).list(splitId)
  // Never below the time now, so a removed photo's name (maybe still cached) isn't reused.
  const next = (existing ?? []).map(f => parseInt(f.name, 10)).filter(n => !isNaN(n)).reduce((a, b) => Math.max(a, b + 1), Date.now())
  const { error } = await db.storage.from(IMAGE_BUCKET).upload(`${splitId}/${next}.${ext}`, data, { contentType: IMAGE_TYPES[ext] })
  return error ? error.message : null
}

// ── split_bill ───────────────────────────────────────────────────────────────
async function splitBill(ctx: Ctx, args: Args) {
  requireWrite(ctx)
  const title = text(args, 'title', 200, true)!
  const currency = currencyArg(args)
  const dec = decimals(currency || 'USD')
  const listed = args.people
  if (!Array.isArray(listed) || !listed.every(n => typeof n === 'string' && n.trim())) {
    throw new ToolError('people must be a list of names, like ["me", "Sam", "Alex"].')
  }
  const people = await new People(ctx).init(listed.map(n => (n as string).trim().slice(0, 60)))
  // A "me" used later (paid_by: "me") needs the name loaded up front.
  await people.expand('me')
  const photo = await photoArg(args)
  const bill = parseBill(args, dec, people.who, people.everyone)
  if (!people.names.length) throw new ToolError("Who's splitting it? Pass people.")

  // The site splits by items. Without any: an equal split is one line the
  // people share; exact shares become a line each.
  let { items, tax, tip, discount } = bill
  const assignments: Record<string, Weights> = JSON.parse(JSON.stringify(bill.assignments))
  if (!items.length) {
    tax = tip = discount = 0
    if (!Array.isArray(args.shares) || !args.shares.length) {
      items.push({ id: 0, name: title, quantity: 1, unit_price: bill.total, total_price: bill.total })
      assignments['0'] = Object.fromEntries(Object.keys(bill.shares).map(p => [p, 1]))
    } else {
      for (const [pid, amount] of Object.entries(bill.shares)) {
        const idx = items.length
        items.push({ id: idx, name: `${title} — ${people.names[+pid]}`, quantity: 1, unit_price: amount, total_price: amount })
        assignments[String(idx)] = { [pid]: 1 }
      }
      const leftover = round(bill.total - Object.values(bill.shares).reduce((a, b) => a + b, 0), dec)
      if (leftover > 0) items.push({ id: items.length, name: `${title} — not split yet`, quantity: 1, unit_price: leftover, total_price: leftover })
    }
  }
  const itemsTotal = round(items.reduce((a, i) => a + i.total_price, 0), 2)
  const several = Object.keys(bill.contributions).length >= 2
  const putIn = several ? bill.contributions : { [bill.paidBy]: bill.total }
  const receipt = {
    title, ...(currency ? { currency } : {}), payers: putIn, items,
    subtotal: itemsTotal, discount, tax, tip, total: bill.total,
  }
  const paid: Record<string, boolean> = {}
  for (const [pid, gave] of Object.entries(putIn)) {
    if (pid === bill.paidBy || Math.abs((bill.shares[pid] ?? 0) - gave) < 0.005) paid[pid] = true
  }
  const now = new Date().toISOString()
  const { data: row, error } = await db.from('receipt_splits').insert({
    receipt,
    people: people.names.map((n, i) => ({ id: i, name: n, color: PERSON_COLORS[i % 16] })),
    assignments, approvals: {}, paid,
    history: [{ ts: now, msg: 'Split created through the API', by: people.me !== null ? people.names[people.me] : null, by_account: true }],
    created_by: ctx.owner, updated_at: now,
  }).select('id').single()
  if (error) throw new Error(error.message)
  const splitId = row.id as string
  await rememberSplit(ctx.owner, splitId, 'creator')
  if (people.me !== null) {
    await db.from('split_claims').insert({ split_id: splitId, person_id: people.me, owner: ctx.owner, claimed_by: ctx.owner })
  }
  const photoNote = photo ? await uploadPhoto(splitId, photo.data, photo.ext) : null

  const mainPayer = people.names[+bill.paidBy]
  const rows = people.everyone().map(pid => {
    const share = bill.shares[pid] ?? 0, gave = putIn[pid] ?? 0
    const r: Record<string, unknown> = { name: people.names[+pid], share: round(share, dec) }
    if (several && gave) r.put_in = round(gave, dec)
    const owes = share - gave
    if (pid !== bill.paidBy && owes > 0.005) r.owes = `${round(owes, dec)} to ${mainPayer}`
    else if (several && owes < -0.005) r.gets_back = round(-owes, dec)
    return r
  })
  const unclaimed = items.filter(i => !assignments[String(i.id)]).map(i => i.name_en || i.name)
  const out: Record<string, unknown> = {
    link: linkFor(splitId), title, total: bill.total, currency: currency || 'dollars',
    paid_by: several ? Object.fromEntries(Object.entries(putIn).map(([p, v]) => [people.names[+p], round(v, dec)])) : mainPayer,
    people: rows,
    note: 'Give the user this link on its own line, in a code block, so they can copy it and send it to the group. On the link they can check their share, claim items and mark themselves paid.',
  }
  if (unclaimed.length) {
    out.unclaimed_items = unclaimed
    out.note += " Some items aren't claimed by anyone yet, so the shares above don't cover the whole bill; people can claim them on the link."
  }
  if (photoNote) out.photo = `The split is saved but the photo didn't upload (${photoNote}).`
  else if (!photo) out.photo = 'No receipt photo is attached. If the user shared one, add it now with update_bill (photo_base64 or photo_url), one call per photo.'
  return out
}

// ── Reading bills ────────────────────────────────────────────────────────────
async function mySplits(ctx: Ctx): Promise<[Split[], Map<string, Set<number>>]> {
  const { data: access } = await db.from('split_access').select('split_id, hidden').eq('owner', ctx.owner)
  const { data: claims } = await db.from('split_claims').select('split_id, person_id').eq('owner', ctx.owner)
  const hidden = new Set((access ?? []).filter(a => a.hidden).map(a => a.split_id))
  const ids = [...new Set([...(access ?? []).map(a => a.split_id), ...(claims ?? []).map(c => c.split_id)])].filter(i => !hidden.has(i))
  const mine = new Map<string, Set<number>>()
  for (const c of claims ?? []) {
    if (!mine.has(c.split_id)) mine.set(c.split_id, new Set())
    mine.get(c.split_id)!.add(Number(c.person_id))
  }
  if (!ids.length) return [[], mine]
  const { data: rows } = await db.from('receipt_splits')
    .select('id, created_at, receipt, people, assignments, paid, history')
    .in('id', ids.slice(0, 300)).order('created_at', { ascending: false })
  return [(rows ?? []) as Split[], mine]
}

function shares(split: Split): Record<number, number> {
  const r = split.receipt ?? {}
  const people = (split.people ?? []).map(p => String(p.id))
  const items = (r.items ?? []) as Item[]
  const a = split.assignments ?? {}
  if (!items.some(i => a[String(i.id)] && Object.keys(a[String(i.id)]).length)) return {}
  const s = itemShares(items, a, Number(r.tax || 0), Number(r.tip || 0), Number(r.discount || 0), people)
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [Number(k), v]))
}

function summary(split: Split, me: Set<number>) {
  const r = split.receipt ?? {}
  const people = new Map((split.people ?? []).map(p => [Number(p.id), p.name]))
  const paid = new Set(Object.entries(split.paid ?? {}).filter(([, v]) => v).map(([k]) => Number(k)))
  const payers = new Map(Object.entries(r.payers ?? {}).filter(([, v]) => Number(v || 0) > 0).map(([k, v]) => [Number(k), Number(v)]))
  const sh = shares(split)
  const currency = (r.currency as string) || ''
  const dec = decimals(currency || 'USD')
  const out: Record<string, any> = {
    link: linkFor(split.id),
    title: r.title || [...people.values()].join(', '),
    date: (split.created_at || '').slice(0, 10),
    total: r.total, currency: currency || null,
    people: [...people].map(([i, n]) => ({
      name: n, share: round(sh[i] ?? 0, dec), ...(paid.has(i) ? { paid: true } : {}), ...(me.has(i) ? { you: true } : {}),
    })),
  }
  const owed: { name: string; amount: number }[] = [], owe: { name: string; amount: number }[] = []
  if (!me.size) out.status = "you haven't said which person you are (This is me)"
  else if (!payers.size) out.status = 'nobody is set as the one who paid'
  else if (payers.size === 1) {
    const payer = [...payers.keys()][0]
    out.paid_by = people.get(payer)
    for (const [pid, share] of Object.entries(sh).map(([k, v]) => [Number(k), v] as const)) {
      if (pid === payer || paid.has(pid) || share < 0.005) continue
      if (me.has(payer) && !me.has(pid)) owed.push({ name: people.get(pid)!, amount: round(share, dec) })
      else if (me.has(pid) && !me.has(payer)) owe.push({ name: people.get(payer)!, amount: round(share, dec) })
    }
  } else {
    out.paid_by = Object.fromEntries([...payers].map(([p, v]) => [people.get(p), v]))
    const net = [...me].filter(p => !paid.has(p)).reduce((a, p) => a + (payers.get(p) ?? 0) - (sh[p] ?? 0), 0)
    if (net > 0.005) owed.push({ name: 'the group', amount: round(net, dec) })
    else if (net < -0.005) owe.push({ name: 'the group', amount: round(-net, dec) })
  }
  if (owed.length) out.owed_to_you = owed
  if (owe.length) out.you_owe = owe
  out.status ??= owed.length || owe.length ? 'open' : 'settled'
  return out
}

async function getBills(ctx: Ctx, args: Args) {
  const status = String(args.status || 'open').toLowerCase()
  if (!['open', 'settled', 'all'].includes(status)) throw new ToolError('status is open, settled or all.')
  const q = fold(args.search || '')
  const limit = Math.max(1, Math.min(Number(args.limit) || 20, 100))
  const [rows, mine] = await mySplits(ctx)
  let bills = rows.map(r => summary(r, mine.get(r.id) ?? new Set()))
  if (q) bills = bills.filter(b => fold(b.title + ' ' + b.people.map((p: any) => p.name).join(' ')).includes(q))
  const totals = new Map<string, number>()
  for (const b of bills) for (const side of ['owed_to_you', 'you_owe']) {
    for (const d of b[side] ?? []) {
      const k = JSON.stringify([side, d.name, b.currency || ''])
      totals.set(k, (totals.get(k) ?? 0) + d.amount)
    }
  }
  if (status !== 'all') bills = bills.filter(b => (b.status === 'settled') === (status === 'settled'))
  const pick = (side: string) => [...totals].map(([k, a]) => [JSON.parse(k), a] as const)
    .filter(([[s]]) => s === side).map(([[, n, c], a]) => ({ name: n, amount: round(a, 2), currency: c || null }))
  return {
    owed_to_you: pick('owed_to_you'), you_owe: pick('you_owe'),
    bills: bills.slice(0, limit), ...(bills.length > limit ? { more: bills.length - limit } : {}),
  }
}

async function findBill(ctx: Ctx, ref: unknown): Promise<[Split, Set<number>]> {
  const s = String(ref ?? '').trim()
  if (!s) throw new ToolError('bill is required: its link, id or title.')
  const [rows, mine] = await mySplits(ctx)
  const sid = s.includes('s=') ? s.split('s=').pop()!.split('&')[0] : s
  let hit = rows.filter(r => r.id === sid)
  if (!hit.length) hit = rows.filter(r => fold(r.receipt?.title).includes(fold(s)))
  if (!hit.length) throw new ToolError(`No bill of yours matches "${s}". get_bills lists them.`)
  if (hit.length > 1) {
    throw new ToolError('Several bills match: ' + hit.slice(0, 5).map(r =>
      `${r.receipt?.title} (${r.created_at.slice(0, 10)}, ${linkFor(r.id)})`).join('; ') + '. Pass the link.')
  }
  return [hit[0], mine.get(hit[0].id) ?? new Set()]
}

async function getBill(ctx: Ctx, args: Args) {
  const [split, me] = await findBill(ctx, args.bill)
  const r = split.receipt ?? {}
  const people = new Map((split.people ?? []).map(p => [String(p.id), p.name]))
  const { data: photos } = await db.storage.from(IMAGE_BUCKET).list(split.id)
  return {
    ...summary(split, me),
    items: ((r.items ?? []) as Item[]).map(i => {
      const w = split.assignments?.[String(i.id)] ?? {}
      return {
        name: i.name, ...(i.name_en ? { name_en: i.name_en } : {}), quantity: i.quantity, total_price: i.total_price,
        had_by: Object.keys(w).length ? Object.fromEntries(Object.entries(w).map(([p, v]) => [people.get(p) ?? p, v])) : 'nobody yet (claimable on the link)',
      }
    }),
    tax: r.tax || 0, tip: r.tip || 0, discount: r.discount || 0,
    photos: (photos ?? []).length,
    history: (split.history ?? []).slice(-15).map((h: any) => ({ when: h.ts, what: h.msg, ...(h.by ? { by: h.by } : {}) })),
  }
}

async function updateBill(ctx: Ctx, args: Args) {
  requireWrite(ctx)
  const [split, me] = await findBill(ctx, args.bill)
  const receipt = { ...(split.receipt ?? {}) }
  const people = new Map((split.people ?? []).map(p => [Number(p.id), p.name]))
  const paid: Record<string, boolean> = Object.fromEntries(Object.entries(split.paid ?? {}).map(([k, v]) => [k, !!v]))
  const assignments: Record<string, Weights> = { ...(split.assignments ?? {}) }
  const actor = me.size ? people.get(Math.min(...me)) : await ownerName(ctx)
  const list = () => [...people.values()].join(', ')
  const who: Who = (name, field) => {
    const raw = String(name ?? '').trim(), key = fold(raw)
    if (MY_ALIASES.includes(key)) {
      if (!me.size) throw new ToolError(`${field}: you haven't said which person you are on this bill — use your name as listed (${list()}).`)
      return String(Math.min(...me))
    }
    const exact = [...people].filter(([, n]) => fold(n) === key).map(([i]) => i)
    const first = [...people].filter(([, n]) => fold(n).split(' ')[0] === key).map(([i]) => i)
    const found = exact.length ? exact : first.length === 1 ? first : []
    if (!found.length) throw new ToolError(`${field}: "${raw}" isn't on this bill (${list()}).`)
    return String(found[0])
  }

  const log: string[] = []
  for (const [field, value] of [['mark_paid', true], ['mark_unpaid', false]] as const) {
    ;((args[field] ?? []) as unknown[]).forEach((n, j) => {
      const pid = who(n, `${field}[${j}]`)
      if ((paid[pid] ?? false) !== value) {
        paid[pid] = value
        log.push(`${people.get(+pid)} marked as ${value ? 'paid' : 'not paid'}`)
      }
    })
  }
  if (args.paid_by) {
    const pid = who(args.paid_by, 'paid_by')
    receipt.payers = { [pid]: receipt.total }
    log.push(`${people.get(+pid)} set as the one who paid the restaurant`)
  }
  if (args.title) {
    receipt.title = text(args, 'title', 200)
    log.push(`Renamed to "${receipt.title}"`)
  }
  const items = ((receipt.items ?? []) as Item[]).map(i => ({ ...i }))
  ;((args.items ?? []) as unknown[]).forEach((edit, j) => {
    if (!edit || typeof edit !== 'object') throw new ToolError('items: each is {item, had_by}.')
    const q = fold((edit as Args).item)
    let match = items.filter(i => q && (fold(i.name) + ' ' + fold(i.name_en)).includes(q))
    const exact = match.filter(i => q === fold(i.name) || q === fold(i.name_en))
    match = exact.length ? exact : match
    if (match.length !== 1) {
      const names = (match.length ? match : items).slice(0, 20).map(i => i.name_en || i.name).join(', ')
      throw new ToolError(`items[${j}].item: "${(edit as Args).item}" matches ${match.length ? 'several items' : 'no item'} (${names}).`)
    }
    const it = match[0]
    const w = hadByWeights(((edit as Args).had_by ?? []) as unknown[], Number(it.quantity || 1), who, `items[${j}].had_by`)
    if (Object.keys(w).length) assignments[String(it.id)] = w
    else delete assignments[String(it.id)]
    const label = it.name_en || it.name
    log.push(Object.keys(w).length ? `${label} now split by ${Object.keys(w).map(m => people.get(+m)).join(', ')}` : `${label} unassigned`)
  })
  let photoNote: string | null = null
  const photo = await photoArg(args)
  if (photo) {
    photoNote = await uploadPhoto(split.id, photo.data, photo.ext)
    if (!photoNote) log.push('Added a receipt photo')
  }
  if (!log.length) throw new ToolError('Nothing to change: pass mark_paid, mark_unpaid, paid_by, title, items or a photo.')

  const now = new Date().toISOString()
  const history = [...(split.history ?? []), ...log.map(m => ({ ts: now, msg: `${m} (through the API)`, by: actor, by_account: true }))]
  const { error } = await db.from('receipt_splits').update({ receipt, paid, assignments, history, updated_at: now }).eq('id', split.id)
  if (error) throw new Error(error.message)
  return {
    changed: log, bill: summary({ ...split, receipt, paid, assignments }, me),
    ...(photoNote ? { photo: `The photo didn't upload (${photoNote}).` } : {}),
  }
}

async function hideBill(ctx: Ctx, args: Args) {
  const [split] = await findBill(ctx, args.bill)
  await rememberSplit(ctx.owner, split.id, 'viewer')
  await db.from('split_access').update({ hidden: true }).eq('owner', ctx.owner).eq('split_id', split.id)
  return { hidden: split.receipt?.title ?? split.id, note: "It's off the user's list; the link still works for everyone." }
}

// ── Tool specs ───────────────────────────────────────────────────────────────
const PERSON = { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, portions: { type: 'number' } } }] }
const NAMED_AMOUNTS = { type: 'array', items: { type: 'object', required: ['name', 'amount'], properties: { name: { type: 'string' }, amount: { type: 'number' } } } }
const BILL_REF = { type: 'string', description: 'Its link, id, or a unique part of its title' }
const PHOTO = {
  photo_base64: { type: 'string', description: 'The receipt photo (JPEG/PNG/WebP/GIF, up to 10 MB), base64. Always pass it when the user shared a photo or screenshot of the receipt. One photo per call; add any others with update_bill.' },
  photo_url: { type: 'string', description: 'Or an https link to the photo.' },
}

type Tool = { fn: (ctx: Ctx, args: Args) => Promise<unknown>; write: boolean; spec: Record<string, unknown> }

export const TOOLS: Record<string, Tool> = {
  split_bill: {
    fn: splitBill, write: true, spec: {
      description:
        'Split a bill with friends — any meal or night out — and get a receipts.wabble.ca link to send them. On the link each person ' +
        'sees their share, can claim items and mark themselves paid. List everyone in people ("me" is the user). From a photo: read ' +
        'every line into items (name as printed, name_en in English when it isn\'t English), with tax/tip/discount, and mark who had what ' +
        'with had_by. Whenever the user shared a receipt photo or screenshot, always attach it: pass it as photo_base64 or photo_url so it ' +
        'shows on the link, and if they shared more than one, add each of the others with update_bill right after. Items nobody had can be left without had_by ' +
        'for people to claim on the link. Without items, split_with splits the amount equally (default: everyone) or shares gives exact ' +
        'amounts. One payer: paid_by (default me). Several people paid: payers with what each handed over, and change_to if they got ' +
        'change back. Ask the user rather than guess who had what. Always give the user the link on its own line, in a code block, so they can copy it and send it to their friends.',
      inputSchema: {
        type: 'object', required: ['title', 'people'], properties: {
          title: { type: 'string', description: "e.g. 'Dinner at Miku'" },
          people: { type: 'array', items: { type: 'string' }, description: 'Everyone on the bill, e.g. ["me", "Sam", "Alex"].' },
          amount: { type: 'number', description: 'Total paid; worked out from items when given.' },
          currency: { type: 'string', description: '3-letter code; omitted shows dollars' },
          items: {
            type: 'array', items: {
              type: 'object', required: ['name', 'total_price'], properties: {
                name: { type: 'string', description: 'As printed' },
                name_en: { type: 'string', description: "English, when the name isn't" },
                quantity: { type: 'number', description: 'Defaults to 1' },
                total_price: { type: 'number', description: 'The line total as printed' },
                had_by: { type: 'array', items: PERSON, description: 'Who had it: names (shared equally), or {name, portions} — units of the quantity, e.g. 3 of 9 drinks. Leave out to let people claim it on the link.' },
              },
            },
          },
          tax: { type: 'number' }, tip: { type: 'number', description: 'Tip or service charge' }, discount: { type: 'number' },
          split_with: { type: 'array', items: { type: 'string' }, description: 'Equal split between these people (no items). Default everyone.' },
          shares: { ...NAMED_AMOUNTS, description: 'Exact amount each person owes (no items).' },
          paid_by: { type: 'string', description: "Who paid: a name or 'me'. Default me." },
          payers: { ...NAMED_AMOUNTS, description: 'Several payers: what each handed over.' },
          change_to: { type: 'string', description: 'Who got the change back, when payers handed over more than the bill.' },
          ...PHOTO,
        },
      },
    },
  },
  get_bills: {
    fn: getBills, write: false, spec: {
      description:
        "The user's bills on receipts.wabble.ca (made with split_bill, or that they opened or claimed on the site): totals of what " +
        "friends owe them and what they owe, per person and currency, and each bill with its link, shares, who paid and who's marked " +
        "paid. Use for 'who still owes me', 'did I pay Sam back for sushi'.",
      inputSchema: {
        type: 'object', properties: {
          status: { type: 'string', enum: ['open', 'settled', 'all'], description: 'open (default): someone still owes; settled; or all' },
          search: { type: 'string', description: "Words in the title or a person's name" },
          limit: { type: 'integer', description: 'Bills to list (default 20, max 100)' },
        },
      },
    },
  },
  get_bill: {
    fn: getBill, write: false, spec: {
      description: 'One bill in full: every item and who had it, tax/tip, shares, who paid, who is marked paid and the recent change log.',
      inputSchema: { type: 'object', required: ['bill'], properties: { bill: BILL_REF } },
    },
  },
  update_bill: {
    fn: updateBill, write: true, spec: {
      description:
        "Change one of the user's bills (find it with get_bills): mark people paid or not paid, set who paid, rename it, change who " +
        'had an item, or add a receipt photo (one per call; call again for each extra photo, e.g. a second page or the tip slip). Everyone with the link sees the change, logged in the bill history as made by the user through the API. ' +
        'Names are as listed on the bill; "me" is whoever the user is on it.',
      inputSchema: {
        type: 'object', required: ['bill'], properties: {
          bill: BILL_REF,
          mark_paid: { type: 'array', items: { type: 'string' }, description: 'People who have paid their share' },
          mark_unpaid: { type: 'array', items: { type: 'string' } },
          paid_by: { type: 'string', description: 'The one person who paid the whole bill' },
          title: { type: 'string' },
          items: {
            type: 'array', description: 'Reassign items: who had each one', items: {
              type: 'object', required: ['item', 'had_by'], properties: {
                item: { type: 'string', description: "The item's name (or part of it)" },
                had_by: { type: 'array', items: PERSON, description: 'Names (shared equally) or {name, portions}; empty to unassign' },
              },
            },
          },
          ...PHOTO,
        },
      },
    },
  },
  hide_bill: {
    fn: hideBill, write: true, spec: {
      description: "Take a bill off the user's list (like × on the site). The link keeps working for everyone else; nothing is deleted.",
      inputSchema: { type: 'object', required: ['bill'], properties: { bill: BILL_REF } },
    },
  },
}
