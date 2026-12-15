import { useSplitStore, isDirty, syncSnapshot } from '../store/useSplitStore'
import type { SyncSnapshot } from '../store/useSplitStore'
import { saveSplit } from './supabase'
import { describeChanges } from './changeLog'

const DEBOUNCE_MS = 1000
/** Edits that go in History wait a little longer, so a few quick taps become one line. */
const LOGGED_DEBOUNCE_MS = 4000

/** What History already covers when a save failed, so a retry doesn't log it twice. */
let loggedUpTo: SyncSnapshot | null = null

let timer: ReturnType<typeof setTimeout> | null = null
let inFlight = false

/** Save now if this device has changes the shared split doesn't have yet. */
export async function flushSave(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null }
  const state = useSplitStore.getState()
  if (inFlight || !state.splitId || !isDirty(state)) return
  inFlight = true
  try {
    const lines = describeChanges(loggedUpTo ?? state._synced, state)
    if (lines.length) {
      lines.forEach(line => state.addHistory(line))
      loggedUpTo = syncSnapshot(useSplitStore.getState())
    }
    await saveSplit()
    loggedUpTo = null
  } catch (err) {
    console.warn('Autosave failed:', err)
  } finally {
    inFlight = false
  }
  // More edits may have landed while the request was out
  const after = useSplitStore.getState()
  if (after.saveState !== 'error' && isDirty(after)) scheduleSave()
}

function scheduleSave() {
  if (timer) clearTimeout(timer)
  const state = useSplitStore.getState()
  const logged = describeChanges(loggedUpTo ?? state._synced, state).length > 0
  timer = setTimeout(flushSave, logged ? LOGGED_DEBOUNCE_MS : DEBOUNCE_MS)
}

/**
 * Once a split has a link, every edit (items, people, assignments, approvals,
 * paid) saves itself shortly after the last change. Returns a cleanup fn.
 */
export function startAutosave(): () => void {
  const unsubscribe = useSplitStore.subscribe(state => {
    if (state.splitId && isDirty(state) && state.saveState !== 'saving') scheduleSave()
  })
  const onOnline = () => { void flushSave() }
  const onUnload = (e: BeforeUnloadEvent) => {
    const s = useSplitStore.getState()
    if (s.splitId && (isDirty(s) || s.saveState === 'saving')) e.preventDefault()
  }
  window.addEventListener('online', onOnline)
  window.addEventListener('beforeunload', onUnload)
  return () => {
    unsubscribe()
    window.removeEventListener('online', onOnline)
    window.removeEventListener('beforeunload', onUnload)
  }
}
