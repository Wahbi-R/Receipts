// POST /functions/v1/receipt-api — everything on receipts.wabble.ca that needs to
// know who's asking. Body: { action, ...args }. Who: x-device-token (this browser)
// and, when signed in, x-wabble-token (a wabble.ca account; _shared/identity.ts).
//
//   get          { id }                  a split by its link id + claims + photo names; adds it to History
//   claim        { id, person_id }       "This is me"
//   unclaim      { id, person_id }       undo — your own claim, or any claim on a split you made
//   link_friend  { id, person_id, friend } creator ties a person to a friend's account (past split-mate or findable @username);
//                                        emails the friend if they turned on tag emails (once per bill)
//   remove_image { id, name }            take a receipt photo off the split, for everyone: whoever made it,
//                                        or a signed-in account that's one of the people on it
//   history      { }                     every split you made, opened or claimed, newest first
//   import       { ids }                 splits this browser made before History lived on the server
//   hide         { id }                  take a split off your History
//   link_account { }                    after signing in: move this browser's claims/History to the account
//   profile      { display_name?, username?, discoverable?, notify_tagged? }  read or update your account
//                                        profile; notify_tagged = email me when someone tags me on a bill
//   unsubscribe  { token }               the "turn these emails off" link in a tag email (no sign-in needed)
//   find_user    { username }            exact @username lookup (only people who chose to be findable)
//   friends      { }                     accounts you've been on a split with (for suggestions)
//   forget_account { }                  before deleting the account: give its splits back to this
//                                        browser and remove its name, @username and links
//   connectors { }                      AI assistants connected to this account (receipts-mcp)
//   revoke_connector { id }             disconnect one
import { cors, fail, json } from '../_shared/http.ts'
import { identify, type Who } from '../_shared/identity.ts'
import { actorName, db, IMAGE_BUCKET, rememberSplit, UUID } from '../_shared/db.ts'
import { escapeHtml, sendEmail } from '../_shared/email.ts'
import { itemShares, type ShareItem, type Weights } from '../_shared/shares.ts'

const SITE = 'https://receipts.wabble.ca'

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}
const need = (cond: unknown, status: number, msg: string) => { if (!cond) throw new ApiError(status, msg) }

type Args = Record<string, unknown>
type Claim = { split_id: string; person_id: number; owner: string }

function splitId(args: Args): string {
  const id = String(args.id ?? '')
  need(UUID.test(id), 422, 'id is not a valid split id')
  return id
}

function requireOwner(who: Who): string {
  need(who.owner, 401, 'Send x-device-token (or sign in) first')
  return who.owner!
}

async function loadSplit(id: string) {
  const { data } = await db.from('receipt_splits').select('*').eq('id', id).maybeSingle()
  need(data, 404, "This split doesn't exist")
  return data!
}

/** Claims as the caller may see them: whose they are only as "mine", "an account" or
 *  "someone", plus the account's display name — never the owner string itself. */
async function describeClaims(claims: Claim[], owner: string | null) {
  const userIds = [...new Set(claims.filter(c => c.owner.startsWith('u:')).map(c => c.owner.slice(2)))]
  const names = new Map<string, { name: string | null; username: string | null }>()
  if (userIds.length) {
    const { data } = await db.from('accounts').select('user_id, display_name, username, discoverable').in('user_id', userIds)
    for (const a of data ?? []) {
      // The @username is only shown for people who chose to be findable by it.
      const username = a.discoverable && a.username ? a.username : null
      names.set(a.user_id, { name: a.display_name ?? (username ? `@${username}` : null), username })
    }
  }
  return claims.map(c => {
    const acct = c.owner.startsWith('u:') ? names.get(c.owner.slice(2)) : undefined
    return {
      person_id: c.person_id,
      mine: !!owner && c.owner === owner,
      account: c.owner.startsWith('u:'),
      account_name: acct?.name ?? null,
      username: acct?.username ?? null,
    }
  })
}

async function claimsFor(ids: string[]): Promise<Claim[]> {
  if (!ids.length) return []
  const { data } = await db.from('split_claims').select('split_id, person_id, owner').in('split_id', ids)
  return (data ?? []) as Claim[]
}

async function imageNames(id: string): Promise<string[]> {
  const { data } = await db.storage.from(IMAGE_BUCKET).list(id)
  return (data ?? []).map(f => f.name).filter(n => !isNaN(parseInt(n, 10)))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
}

/** Accounts that have been claimed on a split alongside one of yours. */
async function friendOwners(owner: string): Promise<string[]> {
  const { data: mine } = await db.from('split_claims').select('split_id').eq('owner', owner)
  const { data: made } = await db.from('split_access').select('split_id').eq('owner', owner).eq('role', 'creator')
  const ids = [...new Set([...(mine ?? []), ...(made ?? [])].map(r => r.split_id))]
  const others = (await claimsFor(ids)).map(c => c.owner).filter(o => o !== owner && o.startsWith('u:'))
  return [...new Set(others)]
}

const actions: Record<string, (who: Who, args: Args) => Promise<unknown>> = {
  async get(who, args) {
    const id = splitId(args)
    const split = await loadSplit(id)
    if (who.owner) await rememberSplit(who.owner, id, split.created_by === who.owner ? 'creator' : 'viewer')
    return {
      split,
      claims: await describeClaims(await claimsFor([id]), who.owner),
      images: await imageNames(id),
      is_creator: !!who.owner && split.created_by === who.owner,
    }
  },

  async claim(who, args) {
    const owner = requireOwner(who)
    const id = splitId(args)
    const personId = Number(args.person_id)
    const split = await loadSplit(id)
    need((split.people as { id: number }[]).some(p => p.id === personId), 404, 'No such person on this split')
    const claims = await claimsFor([id])
    const taken = claims.find(c => c.person_id === personId)
    need(!taken || taken.owner === owner, 409, 'Someone else already said this is them')
    need(!claims.some(c => c.owner === owner && c.person_id !== personId), 409,
      "You're already someone else on this split — undo that first")
    if (!taken) await db.from('split_claims').insert({ split_id: id, person_id: personId, owner, claimed_by: owner })
    await rememberSplit(owner, id, split.created_by === owner ? 'creator' : 'viewer')
    return { claims: await describeClaims(await claimsFor([id]), owner) }
  },

  async unclaim(who, args) {
    const owner = requireOwner(who)
    const id = splitId(args)
    const personId = Number(args.person_id)
    const split = await loadSplit(id)
    const claim = (await claimsFor([id])).find(c => c.person_id === personId)
    need(claim, 404, 'Nobody has claimed this person')
    need(claim!.owner === owner || split.created_by === owner, 403, 'Only they, or whoever made the split, can undo this')
    await db.from('split_claims').delete().eq('split_id', id).eq('person_id', personId)
    return { claims: await describeClaims(await claimsFor([id]), owner) }
  },

  async link_friend(who, args) {
    const owner = requireOwner(who)
    const id = splitId(args)
    const personId = Number(args.person_id)
    const friend = String(args.friend ?? '')
    const split = await loadSplit(id)
    need(split.created_by === owner, 403, 'Only whoever made the split can link people')
    need((split.people as { id: number }[]).some(p => p.id === personId), 404, 'No such person on this split')
    // Someone you've split with before, or who chose to be findable by @username.
    const friendly = (await friendOwners(owner)).includes(`u:${friend}`) ||
      !!(await db.from('accounts').select('user_id').eq('user_id', friend).eq('discoverable', true).maybeSingle()).data
    need(UUID.test(friend) && friendly, 403, "You can only link people you've split with before, or find by @username")
    const claims = await claimsFor([id])
    need(!claims.some(c => c.person_id === personId), 409, 'This person is already claimed')
    need(!claims.some(c => c.owner === `u:${friend}`), 409, "They're already someone else on this split")
    await db.from('split_claims').insert({ split_id: id, person_id: personId, owner: `u:${friend}`, claimed_by: owner })
    await rememberSplit(`u:${friend}`, id, 'viewer')
    if (`u:${friend}` !== owner) await emailTagged(friend, personId, split, owner)
    return { claims: await describeClaims(await claimsFor([id]), owner) }
  },

  async remove_image(who, args) {
    const owner = requireOwner(who)
    const id = splitId(args)
    const name = String(args.name ?? '')
    need(/^\d+\.[a-z0-9]{2,5}$/i.test(name), 422, 'name is not a photo of this split')
    const split = await loadSplit(id)
    const onBill = owner.startsWith('u:') && (await claimsFor([id])).some(c => c.owner === owner)
    need(split.created_by === owner || onBill, 403,
      'Only whoever made the bill, or someone signed in who has said which person they are on it, can remove photos')
    need((await imageNames(id)).includes(name), 404, 'That photo is already gone')
    const { error } = await db.storage.from(IMAGE_BUCKET).remove([`${id}/${name}`])
    need(!error, 502, error?.message ?? '')
    return { images: await imageNames(id) }
  },

  async history(who) {
    const owner = requireOwner(who)
    const { data: access } = await db.from('split_access').select('split_id, role, hidden').eq('owner', owner)
    const { data: mine } = await db.from('split_claims').select('split_id').eq('owner', owner)
    const hidden = new Set((access ?? []).filter(a => a.hidden).map(a => a.split_id))
    const roles = new Map((access ?? []).map(a => [a.split_id, a.role]))
    const ids = [...new Set([...(access ?? []).map(a => a.split_id), ...(mine ?? []).map(c => c.split_id)])]
      .filter(id => !hidden.has(id))
    if (!ids.length) return { splits: [] }
    const { data: splits } = await db.from('receipt_splits')
      .select('id, created_at, updated_at, receipt, people, assignments, paid, created_by')
      .in('id', ids).order('created_at', { ascending: false }).limit(300)
    const claims = await claimsFor(ids)
    const described = await describeClaims(claims, owner)
    return {
      splits: (splits ?? []).map(({ created_by, ...s }) => ({
        ...s,
        role: created_by === owner ? 'creator' : roles.get(s.id) ?? 'viewer',
        claims: described.filter((_, i) => claims[i].split_id === s.id),
      })),
    }
  },

  async import(who, args) {
    const owner = requireOwner(who)
    const ids = (Array.isArray(args.ids) ? args.ids : []).map(String).filter(id => UUID.test(id)).slice(0, 100)
    if (!ids.length) return { imported: 0 }
    const { data: splits } = await db.from('receipt_splits').select('id, created_by').in('id', ids)
    for (const s of splits ?? []) {
      // This browser made these before History lived on the server.
      if (!s.created_by) await db.from('receipt_splits').update({ created_by: owner }).eq('id', s.id)
      await rememberSplit(owner, s.id, !s.created_by || s.created_by === owner ? 'creator' : 'viewer')
    }
    return { imported: (splits ?? []).length }
  },

  async hide(who, args) {
    const owner = requireOwner(who)
    const id = splitId(args)
    await rememberSplit(owner, id, 'viewer')
    await db.from('split_access').update({ hidden: true }).eq('owner', owner).eq('split_id', id)
    return { hidden: true }
  },

  async link_account(who) {
    need(who.userId && who.device, 401, 'Sign in first')
    const user = `u:${who.userId}`, device = who.device!
    // Claims: a person the account already claimed on the same split wins.
    const { data: dev } = await db.from('split_claims').select('split_id, person_id').eq('owner', device)
    const { data: acc } = await db.from('split_claims').select('split_id').eq('owner', user)
    const accSplits = new Set((acc ?? []).map(c => c.split_id))
    for (const c of dev ?? []) {
      if (accSplits.has(c.split_id)) {
        await db.from('split_claims').delete().eq('split_id', c.split_id).eq('person_id', c.person_id)
      } else {
        await db.from('split_claims').update({ owner: user }).eq('split_id', c.split_id).eq('person_id', c.person_id)
      }
    }
    const { data: access } = await db.from('split_access').select('split_id, role').eq('owner', device)
    for (const a of access ?? []) await rememberSplit(user, a.split_id, a.role)
    await db.from('split_access').delete().eq('owner', device)
    await db.from('receipt_splits').update({ created_by: user }).eq('created_by', device)
    await ensureAccount(who)
    await syncTagEmails(who)
    return { linked: true, splits: (access ?? []).length }
  },

  async forget_account(who) {
    need(who.userId && who.device, 401, 'Sign in first')
    const user = `u:${who.userId}`, device = who.device!
    // The reverse of link_account: this browser keeps the splits, the account goes.
    const { data: dev } = await db.from('split_claims').select('split_id').eq('owner', device)
    const devSplits = new Set((dev ?? []).map(c => c.split_id))
    const { data: acc } = await db.from('split_claims').select('split_id, person_id').eq('owner', user)
    for (const c of acc ?? []) {
      const q = db.from('split_claims')
      if (devSplits.has(c.split_id)) await q.delete().eq('split_id', c.split_id).eq('person_id', c.person_id)
      else await q.update({ owner: device }).eq('split_id', c.split_id).eq('person_id', c.person_id)
    }
    const { data: access } = await db.from('split_access').select('split_id, role').eq('owner', user)
    for (const a of access ?? []) await rememberSplit(device, a.split_id, a.role)
    await db.from('split_access').delete().eq('owner', user)
    await db.from('receipt_splits').update({ created_by: device }).eq('created_by', user)
    await db.from('connector_tokens').delete().eq('owner', user)
    await db.from('tag_emails').delete().eq('user_id', who.userId)
    await db.from('accounts').delete().eq('user_id', who.userId)
    return { forgotten: true, splits: (access ?? []).length }
  },

  async connectors(who) {
    need(who.userId, 401, 'Sign in first')
    const { data } = await db.from('connector_tokens')
      .select('id, client_name, can_write, created_at, last_used_at')
      .eq('owner', `u:${who.userId}`).is('revoked_at', null).order('created_at', { ascending: false })
    return { connectors: data ?? [] }
  },

  async revoke_connector(who, args) {
    need(who.userId, 401, 'Sign in first')
    const id = String(args.id ?? '')
    need(UUID.test(id), 422, 'id is not valid')
    await db.from('connector_tokens').update({ revoked_at: new Date().toISOString() })
      .eq('id', id).eq('owner', `u:${who.userId}`)
    return { revoked: true }
  },

  async profile(who, args) {
    need(who.userId, 401, 'Sign in first')
    await ensureAccount(who)
    const patch: Record<string, unknown> = {}
    if (typeof args.display_name === 'string') patch.display_name = args.display_name.trim().slice(0, 60) || null
    if (typeof args.discoverable === 'boolean') patch.discoverable = args.discoverable
    if (typeof args.notify_tagged === 'boolean') {
      need(!args.notify_tagged || who.email, 422, "Your account has no email address to send to")
      patch.notify_tagged = args.notify_tagged
      patch.notify_email = args.notify_tagged ? who.email : null
    }
    if (args.username !== undefined) {
      const u = args.username === null ? null : String(args.username).trim().replace(/^@/, '').toLowerCase()
      need(u === null || /^[a-z0-9_.]{3,24}$/.test(u), 422, 'Usernames are 3–24 letters, numbers, _ or .')
      patch.username = u
    }
    if (Object.keys(patch).length) {
      const { error } = await db.from('accounts').update({ ...patch, updated_at: new Date().toISOString() })
        .eq('user_id', who.userId)
      need(!error || !String(error.message).includes('duplicate'), 409, 'That username is taken')
      need(!error, 502, error?.message ?? '')
    }
    await syncTagEmails(who)
    const { data } = await db.from('accounts').select('display_name, username, discoverable, notify_tagged').eq('user_id', who.userId).single()
    return { ...data, notify_tagged: !!data?.notify_tagged, email: who.email }
  },

  async unsubscribe(_who, args) {
    const token = String(args.token ?? '')
    need(UUID.test(token), 422, "That link isn't valid")
    const { data } = await db.from('accounts').update({ notify_tagged: false, notify_email: null, updated_at: new Date().toISOString() })
      .eq('unsubscribe_token', token).select('user_id')
    need(data?.length, 404, "That link isn't valid anymore")
    return { unsubscribed: true }
  },

  async find_user(_who, args) {
    const u = String(args.username ?? '').trim().replace(/^@/, '').toLowerCase()
    if (!/^[a-z0-9_.]{3,24}$/.test(u)) return { user: null }
    const { data } = await db.from('accounts').select('user_id, display_name, username')
      .eq('username', u).eq('discoverable', true).maybeSingle()
    return { user: data ? { id: data.user_id, name: data.display_name ?? `@${data.username}`, username: data.username } : null }
  },

  async friends(who) {
    const owner = requireOwner(who)
    const ids = (await friendOwners(owner)).map(o => o.slice(2))
    if (!ids.length) return { friends: [] }
    const { data: accts } = await db.from('accounts').select('user_id, display_name, username, discoverable').in('user_id', ids)
    // Fall back to the name they had on a shared split.
    const { data: claims } = await db.from('split_claims').select('owner, person_id, split_id')
      .in('owner', ids.map(i => `u:${i}`)).limit(500)
    const splitIds = [...new Set((claims ?? []).map(c => c.split_id))]
    const { data: splits } = splitIds.length
      ? await db.from('receipt_splits').select('id, people').in('id', splitIds) : { data: [] }
    const nameOn = (o: string) => {
      for (const c of claims ?? []) {
        if (c.owner !== o) continue
        const p = (splits ?? []).find(s => s.id === c.split_id)?.people?.find((x: { id: number }) => x.id === c.person_id)
        if (p) return p.name as string
      }
      return null
    }
    return {
      friends: ids.map(id => {
        const a = (accts ?? []).find(x => x.user_id === id)
        // Only findable people's @username leaves the server.
        const username = a?.discoverable && a.username ? a.username : null
        return { id, name: a?.display_name ?? nameOn(`u:${id}`) ?? (username ? `@${username}` : 'Friend'), username }
      }),
    }
  },
}

/** Fill in tag emails from the sign-up choice (only if never chosen), and keep the
 *  address in step with the account's sign-in email while they're on. */
async function syncTagEmails(who: Who) {
  if (!who.userId) return
  const { data: a } = await db.from('accounts').select('notify_tagged, notify_email').eq('user_id', who.userId).maybeSingle()
  if (!a) return
  const now = new Date().toISOString()
  if (a.notify_tagged === null && who.tagEmails && who.email) {
    await db.from('accounts').update({ notify_tagged: true, notify_email: who.email, updated_at: now }).eq('user_id', who.userId)
  } else if (a.notify_tagged && who.email && a.notify_email !== who.email) {
    await db.from('accounts').update({ notify_email: who.email, updated_at: now }).eq('user_id', who.userId)
  }
}

function money(total: unknown, currency?: string): string | null {
  const n = Number(total)
  if (!isFinite(n) || n <= 0) return null
  try {
    // Same as the site (src/lib/money.ts): no currency on the receipt means dollars.
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency || 'USD', currencyDisplay: 'narrowSymbol' }).format(n)
  } catch {
    return `$${n.toFixed(2)}`
  }
}

type Receipt = {
  title?: string; total?: number; currency?: string; items?: ShareItem[]
  tax?: number; tip?: number; discount?: number; payers?: Record<string, number>
}

/** "Wab tagged you on Dinner": only if they turned it on, and once per bill. Never throws.
 *  Kept plain (short text, a bare link, no buttons) so it reads as a personal note, not marketing. */
async function emailTagged(
  friendId: string, personId: number,
  split: { id: string; receipt: Receipt | null; people: { id: number; name: string }[]; assignments?: Record<string, Weights> | null },
  owner: string,
) {
  try {
    const { data: acct } = await db.from('accounts').select('display_name, notify_tagged, notify_email, unsubscribe_token')
      .eq('user_id', friendId).maybeSingle()
    if (!acct?.notify_tagged || !acct.notify_email) return
    const { error: dup } = await db.from('tag_emails').insert({ split_id: split.id, user_id: friendId })
    if (dup) return   // already emailed about this bill
    const r: Receipt = split.receipt ?? {}
    const by = (await actorName(owner, split.id, split.people)) ?? 'A friend'
    const as = split.people.find(p => p.id === personId)?.name ?? null
    const title = r.title?.trim() || 'a receipt'
    const items = r.items ?? [], a = split.assignments ?? {}
    // Some bills (typed in by hand) save total 0; fall back to the items plus extras.
    const sum = items.reduce((t, i) => t + Number(i.total_price || 0), 0) +
      Number(r.tax || 0) + Number(r.tip || 0) - Number(r.discount || 0)
    const total = money(Number(r.total) > 0 ? r.total : sum, r.currency)
    // Their share, when items have been assigned yet.
    const assigned = items.some(i => Object.keys(a[String(i.id)] ?? {}).length)
    const share = assigned
      ? money(itemShares(items, a, Number(r.tax || 0), Number(r.tip || 0), Number(r.discount || 0),
          split.people.map(p => String(p.id)))[String(personId)], r.currency)
      : null
    // Who to pay back: whoever paid the bill, if one person did and it isn't them.
    // (payers can hold 0 for the one payer when the saved total is 0, so go by who's listed.)
    const payers = Object.keys(r.payers ?? {})
    const payer = payers.length === 1 && Number(payers[0]) !== personId
      ? split.people.find(p => p.id === Number(payers[0]))?.name ?? null : null
    const link = `${SITE}/?s=${split.id}`
    const off = `${SITE}/?unsubscribe=${acct.unsubscribe_token}`
    const asText = as && as !== acct.display_name ? ` as ${as}` : ''
    const lines = [
      `${by} added you${asText} to "${title}" on Wabble Receipts.`,
      share ? `Your share is ${share}${total ? ` of ${total}` : ''}${payer ? `, paid by ${payer}` : ''}.`
        : total ? `The bill is ${total}. Open it to pick what you had.` : 'Open it to pick what you had.',
    ]
    const e = escapeHtml
    const sent = await sendEmail({
      to: acct.notify_email,
      subject: share ? `${title}: your share is ${share}` : `${by} added you to ${title}`,
      text: `${lines.join('\n')}\n\n${link}\n\n--\nTurn these emails off: ${off}`,
      html: `<p>${e(lines[0])}<br>${e(lines[1])}</p>
<p><a href="${link}">${e(link)}</a></p>
<p style="color:#888;font-size:12px">You turned on tag emails for your Wabble account. <a href="${off}" style="color:#888">Turn them off</a>.</p>`,
      headers: { 'List-Unsubscribe': `<${off}>` },
    })
    // Let a later link try again if this one didn't go out.
    if (!sent) await db.from('tag_emails').delete().eq('split_id', split.id).eq('user_id', friendId)
  } catch (err) {
    console.error('tag email', err)
  }
}

async function ensureAccount(who: Who) {
  if (!who.userId) return
  const { data } = await db.from('accounts').select('user_id').eq('user_id', who.userId).maybeSingle()
  if (!data) await db.from('accounts').insert({ user_id: who.userId, display_name: who.name })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail(405, 'POST only')
  let args: Args
  try {
    args = await req.json()
  } catch {
    return fail(422, 'Body must be JSON')
  }
  const fn = actions[String(args.action)]
  if (!fn) return fail(400, `Unknown action: ${args.action}`)
  try {
    return json(await fn(await identify(req), args))
  } catch (e) {
    if (e instanceof ApiError) return fail(e.status, e.message)
    console.error(e)
    return fail(500, e instanceof Error ? e.message : String(e))
  }
})
