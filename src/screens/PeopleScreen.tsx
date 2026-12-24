import { useState, useRef } from 'react'
import { useSplitStore } from '../store/useSplitStore'
import FriendSuggestions from '../components/FriendSuggestions'
import { usePendingLinks } from '../lib/pendingLinks'

export default function PeopleScreen() {
  const people = useSplitStore(s => s.people)
  const { addPerson, removePerson, renamePerson, setScreen } = useSplitStore()
  const [name, setName] = useState('')
  // Renaming: the person being edited and the name typed so far.
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null)
  const saveRename = () => {
    if (editing) renamePerson(editing.id, editing.name)
    setEditing(null)
  }
  const links = usePendingLinks(s => s.links)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleAdd = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    addPerson(trimmed)
    setName('')
    inputRef.current?.focus()
  }

  const handleNext = () => {
    if (!people.length) { alert('Add at least one person first'); return }
    setScreen('assign')
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Who's splitting?</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">Add everyone at the table</p>
      </div>

      <div className="flex gap-2">
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAdd() } }}
          placeholder="Enter a name…"
          maxLength={24}
          className="flex-1 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 px-4 py-3 text-base outline-none focus:border-emerald-500 transition-colors"
        />
        <button
          onClick={handleAdd}
          className="px-5 py-3 rounded-xl bg-emerald-500 text-white font-semibold hover:bg-emerald-600 active:scale-[.98] transition-all"
        >
          Add
        </button>
      </div>

      <FriendSuggestions />

      {people.length > 0 && (
        <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap gap-2 min-h-12">
          {people.map(person => (
            <div
              key={person.id}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-white text-sm font-semibold"
              style={{ backgroundColor: person.color }}
            >
              {editing?.id === person.id ? (
                <input
                  autoFocus
                  value={editing.name}
                  onChange={e => setEditing({ id: person.id, name: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); saveRename() }
                    if (e.key === 'Escape') setEditing(null)
                  }}
                  onBlur={saveRename}
                  onFocus={e => e.target.select()}
                  maxLength={24}
                  aria-label={`New name for ${person.name}`}
                  size={Math.max(4, editing.name.length)}
                  className="bg-white/25 rounded px-1 text-white placeholder-white/70 outline-none"
                />
              ) : (
                <button
                  onClick={() => setEditing({ id: person.id, name: person.name })}
                  title={`Rename ${person.name}`}
                  className="hover:underline underline-offset-2"
                >
                  {person.name}
                </button>
              )}
              {links[person.id] && <span title={links[person.id].kind === 'me' ? 'You' : 'Linked to their account'}>{links[person.id].kind === 'me' ? '· you' : '🔗'}</span>}
              <button
                onClick={() => { removePerson(person.id); usePendingLinks.getState().set(person.id, null) }}
                className="w-4 h-4 rounded-full bg-white/30 hover:bg-white/50 flex items-center justify-center text-[10px] leading-none transition-colors"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-gray-400">Tap a name to fix it. What they had stays the same.</p>
        </div>
      )}

      <button
        onClick={handleNext}
        className="w-full py-3.5 rounded-xl bg-emerald-500 text-white font-semibold text-base hover:bg-emerald-600 active:scale-[.98] transition-all"
      >
        Assign Items →
      </button>
    </div>
  )
}
