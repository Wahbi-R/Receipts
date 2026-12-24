import { useEffect, useState } from 'react'
import { useSplitStore } from '../store/useSplitStore'
import { useClaims } from '../store/useClaims'
import { useAuth } from '../lib/auth'
import { callApi, type Friend } from '../lib/receiptsApi'
import { usePendingLinks, flushLinks, type LinkTarget } from '../lib/pendingLinks'
import { flushSave } from '../lib/autosave'

/**
 * Quick-add on the People step: yourself (signed in), people you've split with
 * before, and anyone findable by their exact @username. Adding one this way
 * links that person to their account, so the split lands in their History
 * without them tapping "This is me".
 */
export default function FriendSuggestions() {
  const people = useSplitStore(s => s.people)
  const splitId = useSplitStore(s => s.splitId)
  const isCreator = useClaims(s => s.isCreator && s.splitId === splitId)
  const session = useAuth(s => s.session)
  const links = usePendingLinks(s => s.links)
  const [friends, setFriends] = useState<Friend[]>([])
  const [lookup, setLookup] = useState('')
  const [found, setFound] = useState<Friend | null | 'none'>(null)

  useEffect(() => {
    callApi<{ friends: Friend[] }>('friends').then(r => setFriends(r.friends)).catch(() => {})
  }, [session?.user.id])

  // Linking is for new splits, or ones you made.
  if (splitId && !isCreator) return null

  const myName = (session?.user.user_metadata?.display_name as string | undefined)?.trim()
  const linkedFriends = new Set(Object.values(links).flatMap(l => l.kind === 'friend' ? [l.id] : []))
  const meQueued = Object.values(links).some(l => l.kind === 'me')
  const taken = (name: string) => people.some(p => p.name.trim().toLowerCase() === name.trim().toLowerCase())

  const add = async (name: string, target: LinkTarget) => {
    const store = useSplitStore.getState()
    const existing = store.people.find(p => p.name.trim().toLowerCase() === name.trim().toLowerCase())
    if (!existing) store.addPerson(name)
    const person = existing ?? useSplitStore.getState().people.slice(-1)[0]
    usePendingLinks.getState().set(person.id, target)
    if (splitId) { await flushSave(); await flushLinks(splitId) }
  }

  const search = async () => {
    const u = lookup.trim().replace(/^@/, '')
    if (!u) return
    const r = await callApi<{ user: Friend | null }>('find_user', { username: u }).catch(() => ({ user: null }))
    setFound(r.user ?? 'none')
  }

  const chip = 'px-3 py-1 rounded-full text-xs font-semibold border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 hover:border-emerald-500 active:scale-[.97] transition-all'
  // Name on top, the @username small and grey under it (only findable people have one).
  const label = (f: Friend, mark: string) => (
    <span className="inline-flex flex-col items-start leading-tight">
      <span>{mark} {f.name}</span>
      {f.username && f.name.toLowerCase() !== `@${f.username}` && (
        <span className="text-[10px] font-normal text-gray-400">@{f.username}</span>
      )}
    </span>
  )
  const suggestions = friends.filter(f => !linkedFriends.has(f.id))

  return (
    <div className="flex flex-col gap-2">
      {(myName && !meQueued) || suggestions.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-gray-400 mr-0.5">Quick add:</span>
          {myName && !meQueued && (
            <button className={chip} onClick={() => add(myName, { kind: 'me' })}>+ Me ({myName})</button>
          )}
          {suggestions.slice(0, 12).map(f => (
            <button key={f.id} className={chip} onClick={() => add(f.name, { kind: 'friend', id: f.id, name: f.name })}
              title={taken(f.name) ? `Link the ${f.name} already here to their account` : undefined}>
              {label(f, taken(f.name) ? '🔗' : '+')}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex gap-2 items-center">
        <input value={lookup} onChange={e => { setLookup(e.target.value); setFound(null) }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void search() } }}
          placeholder="Find a friend by @username"
          className="flex-1 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm outline-none focus:border-emerald-500" />
        <button onClick={search} className="text-sm font-semibold text-emerald-600 px-2">Find</button>
      </div>
      {found === 'none' && <p className="text-xs text-gray-400">Nobody findable with that exact username.</p>}
      {found && found !== 'none' && (
        <button className={`${chip} self-start`} onClick={() => {
          void add(found.name, { kind: 'friend', id: found.id, name: found.name }); setFound(null); setLookup('')
        }}>{label(found, '+')}</button>
      )}
    </div>
  )
}
