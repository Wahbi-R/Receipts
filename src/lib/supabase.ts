import { flushLinks } from './pendingLinks'
import { createClient } from '@supabase/supabase-js'
import { useSplitStore, syncSnapshot } from '../store/useSplitStore'
import type { ReceiptImage } from '../store/useSplitStore'
import type { Receipt, Person, Assignments } from '../types'
import { callApi, postReceiptsApi, type SplitResponse } from './receiptsApi'
import { adoptDeviceToken } from './identity'
import { useClaims } from '../store/useClaims'

export const SUPABASE_URL = 'https://syocailabsljnapwvaox.supabase.co'
export const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN5b2NhaWxhYnNsam5hcHd2YW94Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4NzQ1MzcsImV4cCI6MjA5OTQ1MDUzN30.7AdIdZDPexgCJKMl0ma76kRFZFy0UkQDmlIPFYNDyU8'

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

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

const imageFileName = (index: number, img: ReceiptImage) =>
  `${index}.${img.mediaType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg'}`

/** Uploads one photo as `<splitId>/<index>.<ext>`, retrying a few times. */
async function uploadImage(splitId: string, index: number, img: ReceiptImage): Promise<boolean> {
  const path = `${splitId}/${imageFileName(index, img)}`
  const bytes = Uint8Array.from(atob(img.base64), c => c.charCodeAt(0))
  const blob = new Blob([bytes], { type: img.mediaType })
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    // No upsert: overwriting needs read access to the bucket, which the public
    // key no longer has. Photos only get new numbers, so "already there" means
    // an earlier attempt worked.
    const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, blob)
    if (!error || /exists|duplicate/i.test(error.message)) return true
    console.warn(`Image ${index} upload failed (attempt ${attempt}):`, error.message)
    if (attempt < UPLOAD_ATTEMPTS) await new Promise(r => setTimeout(r, 1000 * attempt))
  }
  return false
}

/** Uploads every photo (retrying each a few times). Returns the photos with their
 *  file names (so they can be removed later) and how many still failed. */
export async function uploadImages(splitId: string, images: ReceiptImage[]): Promise<{ images: ReceiptImage[]; failed: number }> {
  const results = await Promise.all(images.map((img, i) => uploadImage(splitId, i, img)))
  return {
    images: images.map((img, i) => results[i] ? { ...img, name: imageFileName(i, img) } : img),
    failed: results.filter(ok => !ok).length,
  }
}

/**
 * Add a photo to a split that's already shared. It's numbered after every photo
 * there and never below the time now, so a removed photo's name is never used
 * again (its old copy may still be cached under that address).
 * Returns the split's photos in order, or null if the upload failed.
 */
export async function addImageToSplit(splitId: string, img: ReceiptImage): Promise<ReceiptImage[] | null> {
  const { images: names } = await callApi<SplitResponse>('get', { id: splitId })
  const index = names.map(n => parseInt(n, 10)).filter(n => !isNaN(n)).reduce((a, b) => Math.max(a, b + 1), Date.now())
  if (!await uploadImage(splitId, index, img)) return null
  return fetchSharedImages(splitId, [...names, imageFileName(index, img)])
}

/** Remove a photo from a shared split for everyone (receipt-api checks who may).
 *  Returns the photo names still there. */
export async function removeImageFromSplit(splitId: string, name: string): Promise<string[]> {
  const res = await callApi<{ images: string[] }>('remove_image', { id: splitId, name })
  return res.images
}

/** The split's photos, by the file names receipt-api lists (the bucket is public,
 *  so each one downloads by its URL; listing the bucket isn't allowed). */
async function fetchSharedImages(splitId: string, names: string[]): Promise<ReceiptImage[]> {
  const ordered = [...names].sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  const images = await Promise.all(ordered.map(async (name): Promise<ReceiptImage | null> => {
    const { data } = supabase.storage.from(IMAGE_BUCKET).getPublicUrl(`${splitId}/${name}`)
    try {
      const res = await fetch(data.publicUrl)
      if (!res.ok) return null
      const bytes = new Uint8Array(await res.arrayBuffer())
      let binary = ''
      for (let j = 0; j < bytes.byteLength; j++) binary += String.fromCharCode(bytes[j])
      const ext = name.split('.').pop() ?? 'jpg'
      return { base64: btoa(binary), mediaType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, name }
    } catch {
      return null
    }
  }))
  return images.filter((i): i is ReceiptImage => !!i)
}

/** Load a split by its link id (receipt-api `get`, which also adds it to History). */
export async function fetchSplit(id: string): Promise<SplitResponse> {
  const res = await callApi<SplitResponse>('get', { id })
  useClaims.getState().set(id, res.claims, res.is_creator)
  return res
}

/** Re-read who claimed whom on the open split, e.g. after signing in or out. */
export async function refreshClaims() {
  const id = useSplitStore.getState().splitId
  if (!id) return
  try {
    const res = await callApi<SplitResponse>('get', { id })
    if (useSplitStore.getState().splitId === id) useClaims.getState().set(id, res.claims, res.is_creator)
  } catch (e) {
    console.warn('refresh claims', e)
  }
}

/** Open a split: the store, its claims, then its photos. */
export async function openSplit(id: string) {
  const { split, images } = await fetchSplit(id)
  useSplitStore.getState().loadFromSupabase(split)
  if (images.length) useSplitStore.getState().setImages(await fetchSharedImages(id, images))
}

export async function checkUrlForSplit() {
  const params = new URLSearchParams(window.location.search)
  // "Link another device": this browser becomes the one that showed the QR code.
  const link = params.get('link')
  if (link) {
    history.replaceState({}, '', window.location.pathname)
    if (confirm('Link this browser to your other device? It will share the same History and "This is me" claims.')) {
      if (adoptDeviceToken(link)) useSplitStore.getState().showToast('Linked — this browser is now the same as your other device')
    }
    return
  }
  // "Turn these emails off" in a tag email.
  const unsubscribe = params.get('unsubscribe')
  if (unsubscribe) {
    history.replaceState({}, '', window.location.pathname)
    try {
      await callApi('unsubscribe', { token: unsubscribe })
      useSplitStore.getState().showToast("Done. You won't get tag emails anymore. Turn them back on in Account.")
    } catch (e) {
      alert((e as Error).message)
    }
    return
  }
  const id = params.get('s')
  if (!id) return

  const { setLoading } = useSplitStore.getState()
  setLoading(true, 'Loading split…')
  try {
    await openSplit(id)
  } catch (e: unknown) {
    const status = (e as { status?: number }).status
    if (status === 404 || status === 422) {
      alert("This split link doesn't exist.")
      history.replaceState({}, '', window.location.pathname)
    } else {
      alert('Failed to load split: ' + (e as Error).message)
    }
  } finally {
    setLoading(false)
  }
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
    useClaims.getState().set(row.id, [], true)
    void flushLinks(row.id)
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

/** Keep this device in sync with everyone else viewing the split. Every change
 *  (from the site, WabWay or the AI tools) is broadcast on split-<id> by a database
 *  trigger; on each one, re-read the split. Returns an unsubscribe fn. */
export function subscribeToSplit(splitId: string): () => void {
  let pending: ReturnType<typeof setTimeout> | null = null
  const refresh = () => {
    if (pending) clearTimeout(pending)
    pending = setTimeout(async () => {
      try {
        const { split, images } = await fetchSplit(splitId)
        useSplitStore.getState().applyRemoteSplit(split)
        // Someone may have added or removed a receipt photo
        const have = useSplitStore.getState().images.map(i => i.name ?? '').join('|')
        if ([...images].sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).join('|') !== have) {
          useSplitStore.getState().setImages(await fetchSharedImages(splitId, images))
        }
      } catch (e) {
        console.warn('Live update failed:', e)
      }
    }, 300)
  }
  const channel = supabase.channel(`split-${splitId}`).on('broadcast', { event: 'changed' }, refresh).subscribe()
  return () => { if (pending) clearTimeout(pending); supabase.removeChannel(channel) }
}
