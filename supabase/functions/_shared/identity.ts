// Who is calling, as an "owner" string (see the history_claims_accounts migration):
//   u:<user id>  signed in to wabble.ca (WabWay's Supabase auth), sent as x-wabble-token
//   d:<sha256>   this browser's device token, sent as x-device-token
// A signed-in caller is the account; the device is kept so link_account can
// move what it did before signing in.
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5'

export const WABBLE_AUTH_URL = 'https://vkrjwywagasubeoxeune.supabase.co'
const jwks = createRemoteJWKSet(new URL(`${WABBLE_AUTH_URL}/auth/v1/.well-known/jwks.json`))

export interface Who {
  owner: string | null        // the account if signed in, else the device
  device: string | null       // d:… when a device token was sent
  userId: string | null
  email: string | null
  name: string | null         // the account's own name (user_metadata), if any
  tagEmails: boolean          // ticked "email me when I'm tagged" at sign-up (user_metadata.tag_emails)
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function identify(req: Request): Promise<Who> {
  const token = req.headers.get('x-device-token') ?? ''
  const device = /^[A-Za-z0-9_-]{32,128}$/.test(token) ? `d:${await sha256(token)}` : null
  let userId: string | null = null, email: string | null = null, name: string | null = null, tagEmails = false
  const jwt = req.headers.get('x-wabble-token')
  if (jwt) {
    try {
      const { payload } = await jwtVerify(jwt, jwks, {
        issuer: `${WABBLE_AUTH_URL}/auth/v1`, audience: 'authenticated',
      })
      userId = typeof payload.sub === 'string' ? payload.sub : null
      email = typeof payload.email === 'string' ? payload.email : null
      // deno-lint-ignore no-explicit-any
      const meta = (payload as any).user_metadata ?? {}
      name = meta.display_name ?? meta.full_name ?? meta.name ?? null
      tagEmails = meta.tag_emails === true
    } catch {
      // An expired or foreign token: carry on as the device.
    }
  }
  return { owner: userId ? `u:${userId}` : device, device, userId, email, name, tagEmails }
}
