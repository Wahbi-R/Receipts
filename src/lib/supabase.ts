import { createClient } from '@supabase/supabase-js'
import { useSplitStore, syncSnapshot } from '../store/useSplitStore'
import type { ReceiptImage } from '../store/useSplitStore'
import type { Receipt, Person, Assignments, SupabaseSplit } from '../types'

export const SUPABASE_URL = 'https://syocailabsljnapwvaox.supabase.co'
export const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN5b2NhaWxhYnNsam5hcHd2YW94Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4NzQ1MzcsImV4cCI6MjA5OTQ1MDUzN30.7AdIdZDPexgCJKMl0ma76kRFZFy0UkQDmlIPFYNDyU8'

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

const TABLE = 'receipt_splits'

export interface HistoryEntry {
  id: string
  created_at: string
  title?: string
  total: number
  currency?: string
  people: string[]
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem('receipt_history') ?? '[]')
    return raw as HistoryEntry[]
  } catch {
    return []
  }
}

const IMAGE_BUCKET = 'receipt-images'

const UPLOAD_ATTEMPTS = 3

/** Uploads one photo as `<splitId>/<index>.<ext>`, retrying a few times. */
async function uploadImage(splitId: string, index: number, img: ReceiptImage): Promise<boolean> {
  const ext = img.mediaType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg'
  const path = `${splitId}/${index}.${ext}`
  const bytes = Uint8Array.from(atob(img.base64), c => c.charCodeAt(0))
  const blob = new Blob([bytes], { type: img.mediaType })
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, blob, { upsert: true })
    if (!error) return true
    console.warn(`Image ${index} upload failed (attempt ${attempt}):`, error.message)
    if (attempt < UPLOAD_ATTEMPTS) await new Promise(r => setTimeout(r, 1000 * attempt))
  }
  return false
}

/** Uploads every photo (retrying each a few times). Returns how many still failed. */
export async function uploadImages(splitId: string, images: ReceiptImage[]): Promise<number> {
  const results = await Promise.all(images.map((img, i) => uploadImage(splitId, i, img)))
  return results.filter(ok => !ok).length
}

/**
 * Add a photo to a split that's already shared. Uses the lowest free number, so a
 * photo that failed to upload originally (e.g. 0.jpg) slots back into its place.
 * Returns the split's photos in order, or null if the upload failed.
 */
export async function addImageToSplit(splitId: string, img: ReceiptImage): Promise<ReceiptImage[] | null> {
  const { data: files } = await supabase.storage.from(IMAGE_BUCKET).list(splitId)
  const used = new Set((files ?? []).map(f => parseInt(f.name, 10)).filter(n => !isNaN(n)))
  let index = 0
  while (used.has(index)) index++
  if (!await uploadImage(splitId, index, img)) return null
  return fetchSharedImages(splitId)
}

async function fetchSharedImages(splitId: string): Promise<ReceiptImage[]> {
  const { data: files, error } = await supabase.storage.from(IMAGE_BUCKET).list(splitId)
  if (error || !files?.length) return []

  const images: ReceiptImage[] = []
  const ordered = [...files].sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10))
  for (const file of ordered) {
    const path = `${splitId}/${file.name}`
    const { data, error: dlError } = await supabase.storage.from(IMAGE_BUCKET).download(path)
    if (dlError || !data) continue
    const arrayBuffer = await data.arrayBuffer()
    const bytes = new Uint8Array(arrayBuffer)
    let binary = ''
    for (let j = 0; j < bytes.byteLength; j++) binary += String.fromCharCode(bytes[j])
    const base64 = btoa(binary)
    const ext = file.name.split('.').pop() ?? 'jpg'
    const mediaType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
    images.push({ base64, mediaType })
  }
  return images
}

export async function checkUrlForSplit() {
  const id = new URLSearchParams(window.location.search).get('s')
  if (!id) return

  const { setLoading, loadFromSupabase, setImages } = useSplitStore.getState()
  setLoading(true, 'Loading split…')

  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('id', id)
      .single()

    if (error || !data) {
      alert("This split link doesn't exist.")
      history.replaceState({}, '', window.location.pathname)
    } else {
      loadFromSupabase(data as SupabaseSplit)
      const images = await fetchSharedImages(id)
      if (images.length) setImages(images)
    }
  } catch (e: unknown) {
    alert('Failed to load split: ' + (e as Error).message)
  } finally {
    setLoading(false)
  }
}

const WABWAY_URL = 'https://audio.wabble.ca'

/** Statuses meaning the Edge Function itself isn't usable (missing, not set up,
 *  out of time) rather than a real answer, so the phone server is tried instead. */
const FALLBACK_STATUSES = new Set([401, 403, 404, 503, 504, 546])

/**
 * POST to a Receipts Edge Function (supabase/functions/<fn>), falling back to
 * the same endpoint on wabway-server (on the phone) if the function can't be
 * reached. Either way the response is the same shape; errors are { detail }.
 */
export async function postReceiptsApi(fn: string, serverPath: string, body: unknown): Promise<Response> {
  const payload = JSON.stringify(body)
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
      body: payload,
    })
    if (!FALLBACK_STATUSES.has(res.status)) return res
    console.warn(`${fn} returned ${res.status}; trying ${serverPath} on the server`)
  } catch (err) {
    console.warn(`${fn} unreachable; trying ${serverPath} on the server`, err)
  }
  return fetch(`${WABWAY_URL}${serverPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  })
}

export async function saveSplit(
  receipt?: Receipt,
  people?: Person[],
  assignments?: Assignments,
  splitId?: string,
): Promise<string> {
  const store = useSplitStore.getState()
  const r = receipt ?? store.receipt
  const p = people ?? store.people
  const a = assignments ?? store.assignments
  const id = splitId ?? store.splitId

  const rawAssignments: Record<string, Record<string, number>> = {}
  Object.entries(a).forEach(([k, v]) => { rawAssignments[k] = v as Record<string, number> })

  const { approvals: rawApprovals, paid: rawPaid, history } = store
  const approvalsOut: Record<string, boolean> = {}
  Object.entries(rawApprovals).forEach(([k, v]) => { approvalsOut[k] = v })
  const paidOut: Record<string, boolean> = {}
  Object.entries(rawPaid).forEach(([k, v]) => { paidOut[k] = v })

  const sent = syncSnapshot({ receipt: r, people: p, assignments: a, approvals: rawApprovals, paid: rawPaid, history })
  store.setSaveState('saving')
  const res = await postReceiptsApi('receipt-save', '/receipt/save', {
    receipt: r, people: p, assignments: rawAssignments,
    approvals: approvalsOut, paid: paidOut, history, split_id: id,
  }).catch(err => { store.setSaveState('error'); throw err })

  if (!res.ok) {
    store.setSaveState('error')
    const detail = await res.json().then(d => d.detail).catch(() => res.statusText)
    throw new Error(detail)
  }

  const row = await res.json() as { id: string; created_at: string }
  store.markSynced(sent)
  store.setSaveState('saved')
  if (!id) {
    store.setSplitId(row.id)
    saveToLocalHistory(row, r.total, p.map(pp => pp.name), r.title, r.currency)
  }
  return row.id
}

function saveToLocalHistory(
  row: { id: string; created_at: string },
  total: number,
  names: string[],
  title?: string,
  currency?: string,
) {
  try {
    const hist = JSON.parse(localStorage.getItem('receipt_history') ?? '[]') as HistoryEntry[]
    hist.unshift({ id: row.id, created_at: row.created_at, total, currency, people: names, title })
    localStorage.setItem('receipt_history', JSON.stringify(hist.slice(0, 30)))
  } catch { /* ignore */ }
}

/** Keep this device in sync with everyone else viewing the split. Returns an unsubscribe fn. */
export function subscribeToSplit(splitId: string): () => void {
  const channel = supabase
    .channel(`split-${splitId}`)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: TABLE, filter: `id=eq.${splitId}` },
      // Refetch rather than trusting payload.new: Postgres leaves large unchanged
      // jsonb columns (e.g. the receipt) out of change events.
      async () => {
        const { data } = await supabase.from(TABLE).select('*').eq('id', splitId).single()
        if (data) useSplitStore.getState().applyRemoteSplit(data as SupabaseSplit)
        // Someone may have added a receipt photo
        const { data: files } = await supabase.storage.from(IMAGE_BUCKET).list(splitId)
        if (files && files.length !== useSplitStore.getState().images.length) {
          useSplitStore.getState().setImages(await fetchSharedImages(splitId))
        }
      },
    )
    .subscribe()
  return () => { supabase.removeChannel(channel) }
}
