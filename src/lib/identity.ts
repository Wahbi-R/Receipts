// This browser's identity for receipts.wabble.ca, before (and alongside) signing in.
// A random secret kept in localStorage: the server only ever sees its hash, so it
// works like an anonymous account. "Link another device" copies it to a second
// browser (QR code) so both are the same "you".
const KEY = 'receipts_device_token'
const VALID = /^[A-Za-z0-9_-]{32,128}$/

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function deviceToken(): string {
  let t: string | null = null
  try { t = localStorage.getItem(KEY) } catch { /* private mode */ }
  if (!t || !VALID.test(t)) {
    t = randomToken()
    try { localStorage.setItem(KEY, t) } catch { /* private mode: new identity each visit */ }
  }
  return t
}

/** Become the same device as the one that showed the QR code. */
export function adoptDeviceToken(token: string): boolean {
  if (!VALID.test(token)) return false
  localStorage.setItem(KEY, token)
  return true
}

/** The link a QR code carries to make another browser this one. */
export function deviceLinkUrl(): string {
  return `${window.location.origin}${window.location.pathname}?link=${deviceToken()}`
}
