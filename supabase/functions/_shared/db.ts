import { createClient } from 'npm:@supabase/supabase-js@2'

/** Service-role client: the functions are the only way into these tables. */
export const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } },
)

export const IMAGE_BUCKET = 'receipt-images'
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Add a split to an owner's list (keeps "creator" if they already made it). */
export async function rememberSplit(owner: string, splitId: string, role: 'creator' | 'viewer') {
  const { data } = await db.from('split_access').select('role').eq('owner', owner).eq('split_id', splitId).maybeSingle()
  if (data) {
    await db.from('split_access').update({
      last_seen_at: new Date().toISOString(), hidden: false,
      ...(role === 'creator' ? { role } : {}),
    }).eq('owner', owner).eq('split_id', splitId)
  } else {
    await db.from('split_access').insert({ owner, split_id: splitId, role })
  }
}

/** The name to log a change under: the person they claimed on this split,
 *  else their account's display name, else null. */
export async function actorName(owner: string | null, splitId: string, people: { id: number; name: string }[]) {
  if (!owner) return null
  const { data: claims } = await db.from('split_claims').select('person_id').eq('split_id', splitId).eq('owner', owner)
  const mine = (claims ?? []).map(c => people.find(p => p.id === c.person_id)).find(Boolean)
  if (mine) return mine.name
  if (owner.startsWith('u:')) {
    const { data } = await db.from('accounts').select('display_name').eq('user_id', owner.slice(2)).maybeSingle()
    return data?.display_name ?? null
  }
  return null
}
