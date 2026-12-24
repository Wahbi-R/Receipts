// Calls to the Receipts Edge Functions (supabase/functions/*), with who's asking:
// this browser's device token, and the Wabble account token when signed in.
import { SUPABASE_URL, SUPABASE_KEY } from './supabase'
import { deviceToken } from './identity'
import { accountToken } from './auth'
import type { Receipt, Person, SupabaseSplit } from '../types'

const WABWAY_URL = 'https://audio.wabble.ca'

export function identityHeaders(): Record<string, string> {
  const token = accountToken()
  return { 'x-device-token': deviceToken(), ...(token ? { 'x-wabble-token': token } : {}) }
}

function headers(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...identityHeaders(),
  }
}

/** Statuses meaning the Edge Function itself isn't usable (missing, not set up,
 *  out of time) rather than a real answer, so the phone server is tried instead. */
const FALLBACK_STATUSES = new Set([401, 403, 404, 503, 504, 546])

/**
 * POST to a Receipts Edge Function, falling back to the same endpoint on
 * wabway-server (on the phone) if the function can't be reached. Either way the
 * response is the same shape; errors are { detail }.
 */
export async function postReceiptsApi(fn: string, serverPath: string, body: unknown): Promise<Response> {
  const payload = JSON.stringify(body)
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, { method: 'POST', headers: headers(), body: payload })
    // A 404 from a function that exists is a real answer ("this split doesn't exist").
    const missing = res.status === 404 && !(res.headers.get('content-type') ?? '').includes('json')
    if (!FALLBACK_STATUSES.has(res.status) || (res.status === 404 && !missing)) return res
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

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

/** One action of the receipt-api function (see its header for the list). */
export async function callApi<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/receipt-api`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ action, ...args }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.detail ?? res.statusText)
  return data as T
}

/** A person's "This is me" state, as the server shows it to this caller. */
export interface ClaimInfo {
  person_id: number
  mine: boolean
  account: boolean          // claimed by a signed-in account (vs. a device)
  account_name: string | null
  username: string | null   // their @username, only when they chose to be findable
}

export interface SplitResponse {
  split: SupabaseSplit
  claims: ClaimInfo[]
  images: string[]
  is_creator: boolean
}

export interface HistorySplit {
  id: string
  created_at: string
  updated_at: string
  receipt: Receipt
  people: Person[]
  assignments: Record<string, Record<string, number>>
  paid: Record<string, boolean> | null
  role: 'creator' | 'viewer'
  claims: ClaimInfo[]
}

export interface Friend { id: string; name: string; username: string | null }
export interface Profile { display_name: string | null; username: string | null; discoverable: boolean; notify_tagged: boolean; email: string | null }
