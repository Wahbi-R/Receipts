// The Receipts connector for AI assistants (Claude, ChatGPT …). Served to them as
// https://receipts.wabble.ca/mcp: functions/_middleware.js on Cloudflare Pages
// forwards /mcp, /oauth/* and the /.well-known metadata here, so every URL an
// assistant sees is on receipts.wabble.ca. Runs without the WabWay phone server.
//
// Sign-in (OAuth 2.1 + PKCE, as the MCP spec asks):
//   POST /oauth/register   dynamic client registration; stateless signed client_id
//   GET  /connect/         (the site) the person signs in with their Wabble account and approves
//   POST approve           called by that page with x-wabble-token → one-time code → redirect
//   POST /oauth/token      code + PKCE verifier → long-lived rcp_… token (connector_tokens)
// The WabWay connector (audio.wabble.ca/mcp) is separate and unchanged.
import { identify } from '../_shared/identity.ts'
import { db } from '../_shared/db.ts'
import { TOOLS, ToolError, type Ctx } from './bills.ts'

const BASE = 'https://receipts.wabble.ca'
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const CODE_SECONDS = 300
const VERSION = '1.0.0'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-wabble-token, mcp-protocol-version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } })
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status)

// ── Crypto helpers ───────────────────────────────────────────────────────────
const enc = new TextEncoder()
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0))
const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))
const hex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('')
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))

let signingKey: CryptoKey | null = null
async function hmac(data: string): Promise<Uint8Array> {
  if (!signingKey) {
    const base = await crypto.subtle.importKey('raw', enc.encode(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const derived = new Uint8Array(await crypto.subtle.sign('HMAC', base, enc.encode('receipts-connector-client-id')))
    signingKey = await crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  }
  return new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, enc.encode(data))).slice(0, 16)
}

// ── Clients (stateless: the client_id is a signed record of its redirect URIs) ─
type Client = { r: string[]; n: string }
async function makeClientId(c: Client) {
  const payload = b64url(enc.encode(JSON.stringify(c)))
  return `${payload}.${b64url(await hmac(payload))}`
}
async function readClientId(id: string): Promise<Client | null> {
  try {
    const [payload, sig] = id.split('.')
    if (!payload || sig !== b64url(await hmac(payload))) return null
    return JSON.parse(new TextDecoder().decode(unb64url(payload)))
  } catch { return null }
}
function redirectOk(uri: string) {
  try {
    const u = new URL(uri)
    return (u.protocol === 'https:' && !!u.host) || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
  } catch { return false }
}

async function register(req: Request) {
  const body = await req.json().catch(() => ({}))
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : []
  if (!uris.length || uris.length > 10 || !uris.every(redirectOk)) {
    return oauthError('invalid_redirect_uri', 'redirect_uris must be https (or http on localhost).')
  }
  const name = String(body.client_name || 'AI assistant').slice(0, 80)
  return json({
    client_id: await makeClientId({ r: uris, n: name }), client_name: name, redirect_uris: uris,
    grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(Date.now() / 1000),
  }, 201)
}

type AuthParams = Record<string, string>
async function checkRequest(p: AuthParams): Promise<[Client | null, string]> {
  const client = await readClientId(p.client_id || '')
  if (!client) return [null, 'Unknown app. Remove the connector and add it again.']
  if (!client.r.includes(p.redirect_uri)) return [null, "This sign-in link doesn't match the app that registered it."]
  if (p.response_type !== 'code') return [null, 'Unsupported response_type.']
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return [null, 'PKCE (S256) is required.']
  return [client, '']
}
const withQuery = (uri: string, q: Record<string, string>) => {
  const u = new URL(uri)
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v)
  return u.toString()
}

/** For the /connect page: who's asking, before the person approves. */
async function describe(req: Request) {
  const p = Object.fromEntries(new URL(req.url).searchParams) as AuthParams
  const [client, err] = await checkRequest(p)
  return client ? json({ ok: true, client_name: client.n }) : json({ ok: false, error: err }, 400)
}

async function approve(req: Request) {
  const p = await req.json().catch(() => ({})) as AuthParams & { deny?: boolean; can_write?: boolean }
  const [client, err] = await checkRequest(p)
  if (!client) return json({ error: err }, 400)
  const state: Record<string, string> = p.state ? { state: p.state } : {}
  if (p.deny) return json({ redirect: withQuery(p.redirect_uri, { error: 'access_denied', ...state }) })
  const who = await identify(req)
  if (!who.userId) return json({ error: 'Sign in first.' }, 401)
  const owner = `u:${who.userId}`
  // So "me" on a bill has a name, as on the site.
  const { data: acct } = await db.from('accounts').select('user_id').eq('user_id', who.userId).maybeSingle()
  if (!acct) await db.from('accounts').insert({ user_id: who.userId, display_name: who.name })
  const code = b64url(random(32))
  await db.from('connector_codes').delete().lt('expires_at', new Date().toISOString())
  const { error } = await db.from('connector_codes').insert({
    code_hash: hex(await sha256(code)), owner, client_id: p.client_id, client_name: client.n,
    redirect_uri: p.redirect_uri, challenge: p.code_challenge, can_write: p.can_write !== false,
    expires_at: new Date(Date.now() + CODE_SECONDS * 1000).toISOString(),
  })
  if (error) return json({ error: error.message }, 500)
  return json({ redirect: withQuery(p.redirect_uri, { code, ...state, iss: BASE }) })
}

async function token(req: Request) {
  const raw = await req.text()
  let form: Record<string, string> = {}
  if ((req.headers.get('content-type') || '').includes('application/json')) {
    try { form = Object.fromEntries(Object.entries(JSON.parse(raw)).map(([k, v]) => [k, String(v)])) } catch { /* empty */ }
  } else {
    form = Object.fromEntries(new URLSearchParams(raw))
  }
  if (form.grant_type !== 'authorization_code') return oauthError('unsupported_grant_type', 'Only authorization_code is supported.')
  const codeHash = hex(await sha256(form.code || ''))
  const { data: entry } = await db.from('connector_codes').delete().eq('code_hash', codeHash).select().maybeSingle() // single use
  if (!entry || new Date(entry.expires_at).getTime() < Date.now()) return oauthError('invalid_grant', 'The code is invalid or expired. Connect again.')
  if (form.client_id && form.client_id !== entry.client_id) return oauthError('invalid_grant', "client_id doesn't match.")
  if (form.redirect_uri && form.redirect_uri !== entry.redirect_uri) return oauthError('invalid_grant', "redirect_uri doesn't match.")
  const verifier = form.code_verifier || ''
  if (!verifier || b64url(await sha256(verifier)) !== entry.challenge) return oauthError('invalid_grant', 'PKCE verification failed.')
  const accessToken = `rcp_${hex(random(32))}`
  const { error } = await db.from('connector_tokens').insert({
    token_hash: hex(await sha256(accessToken)), owner: entry.owner, client_name: entry.client_name, can_write: entry.can_write,
  })
  if (error) return oauthError('server_error', error.message, 500)
  return json({ access_token: accessToken, token_type: 'Bearer', scope: entry.can_write ? 'bills bills.write' : 'bills' })
}

// ── Metadata ─────────────────────────────────────────────────────────────────
const resourceMetadata = () => json({
  resource: `${BASE}/mcp`, authorization_servers: [BASE], bearer_methods_supported: ['header'],
  resource_name: 'Wabble Receipts', scopes_supported: ['bills', 'bills.write'],
})
const serverMetadata = () => json({
  issuer: BASE,
  authorization_endpoint: `${BASE}/connect/`,
  token_endpoint: `${BASE}/oauth/token`,
  registration_endpoint: `${BASE}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: ['bills', 'bills.write'],
})

// ── MCP (Streamable HTTP, stateless JSON) ────────────────────────────────────
const INSTRUCTIONS =
  "Wabble Receipts splits bills with friends on receipts.wabble.ca. When the user shares a receipt (photo or totals) and says who " +
  "had what, use split_bill, then give them the bill's link on its own line in a code block so they can copy it and send it to their friends. Always attach every receipt photo the user shared: " +
  "the first with split_bill, any others with update_bill, one call per photo. Ask rather than guess who had what. get_bills answers " +
  "'who owes me' and 'what do I owe'; get_bill shows one bill in full; update_bill marks people paid, fixes who had an item or " +
  "adds a photo. Changes show on the link for everyone, logged in the bill history as made through the API."

function unauthorized(message: string) {
  return json({ error: 'invalid_token', error_description: message }, 401, {
    'WWW-Authenticate': `Bearer realm="receipts", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  })
}

async function authToken(req: Request): Promise<Ctx | null> {
  const auth = req.headers.get('authorization') || ''
  const t = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!/^rcp_[0-9a-f]{64}$/.test(t)) return null
  const h = hex(await sha256(t))
  const { data } = await db.from('connector_tokens').select('id, owner, can_write, last_used_at').eq('token_hash', h).is('revoked_at', null).maybeSingle()
  if (!data) return null
  if (!data.last_used_at || Date.now() - new Date(data.last_used_at).getTime() > 10 * 60_000) {
    await db.from('connector_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  }
  return { owner: data.owner, canWrite: data.can_write }
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, any> }
const result = (id: Rpc['id'], r: unknown) => ({ jsonrpc: '2.0', id, result: r })
const rpcError = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

async function handle(m: Rpc, ctx: Ctx) {
  if (!m || typeof m !== 'object' || !m.method) return rpcError(m?.id, -32600, 'Invalid request')
  if (m.id === undefined) return null // a notification
  const params = m.params ?? {}
  switch (m.method) {
    case 'initialize': {
      const asked = params.protocolVersion
      return result(m.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'wabble-receipts', title: 'Wabble Receipts', version: VERSION },
        instructions: INSTRUCTIONS + (ctx.canWrite ? '' : ' This connection is read-only.'),
      })
    }
    case 'ping': return result(m.id, {})
    case 'tools/list':
      return result(m.id, {
        tools: Object.entries(TOOLS).filter(([, t]) => ctx.canWrite || !t.write).map(([name, t]) => ({
          name, title: name.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()),
          annotations: t.write ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
            : { readOnlyHint: true, openWorldHint: false },
          ...t.spec,
        })),
      })
    case 'tools/call': {
      const tool = TOOLS[params.name]
      if (!tool || (tool.write && !ctx.canWrite)) return result(m.id, { isError: true, content: [{ type: 'text', text: `Unknown tool: ${params.name}` }] })
      try {
        const out = await tool.fn(ctx, params.arguments ?? {})
        return result(m.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }], structuredContent: out })
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(params.name, e)
        return result(m.id, { isError: true, content: [{ type: 'text', text: e instanceof ToolError ? e.message : `Something went wrong: ${(e as Error).message}` }] })
      }
    }
    case 'resources/list': return result(m.id, { resources: [] })
    case 'resources/templates/list': return result(m.id, { resourceTemplates: [] })
    case 'prompts/list': return result(m.id, { prompts: [] })
    default: return rpcError(m.id, -32601, `Method not found: ${m.method}`)
  }
}

async function mcp(req: Request) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...cors, Allow: 'POST' } })
  const ctx = await authToken(req)
  if (!ctx) return unauthorized('Connect at receipts.wabble.ca: sign in with your Wabble account.')
  let body: Rpc | Rpc[]
  try { body = await req.json() } catch { return json(rpcError(null, -32700, 'Parse error'), 400) }
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map(m => handle(m, ctx)))).filter(Boolean)
    return replies.length ? json(replies) : new Response(null, { status: 202, headers: cors })
  }
  const reply = await handle(body, ctx)
  return reply ? json(reply) : new Response(null, { status: 202, headers: cors })
}

// ── Routing ──────────────────────────────────────────────────────────────────
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  // The path after /receipts-mcp (Supabase) — the same as on receipts.wabble.ca.
  const path = new URL(req.url).pathname.replace(/^.*?\/receipts-mcp/, '') || '/'
  try {
    if (path === '/mcp') return await mcp(req)
    if (path.startsWith('/.well-known/oauth-protected-resource')) return resourceMetadata()
    if (path.startsWith('/.well-known/oauth-authorization-server') || path.startsWith('/.well-known/openid-configuration')) return serverMetadata()
    if (path === '/oauth/register' && req.method === 'POST') return await register(req)
    if (path === '/oauth/token' && req.method === 'POST') return await token(req)
    if (path === '/oauth/describe') return await describe(req)
    if (path === '/oauth/approve' && req.method === 'POST') return await approve(req)
    return json({ error: 'Not found' }, 404)
  } catch (e) {
    console.error(path, e)
    return json({ error: (e as Error).message }, 500)
  }
})
