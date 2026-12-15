const SUPABASE_URL = 'https://syocailabsljnapwvaox.supabase.co'
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN5b2NhaWxhYnNsam5hcHd2YW94Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4NzQ1MzcsImV4cCI6MjA5OTQ1MDUzN30.7AdIdZDPexgCJKMl0ma76kRFZFy0UkQDmlIPFYNDyU8'
const BUCKET = 'receipt-images'

// The AI connector (supabase/functions/receipts-mcp) answers on this domain, so
// assistants see receipts.wabble.ca/mcp and its sign-in metadata here.
const CONNECTOR = `${SUPABASE_URL}/functions/v1/receipts-mcp`
const CONNECTOR_PATHS = /^\/(mcp|oauth\/(register|token)|\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/.*)?)$/

async function proxyConnector(request, url) {
  const headers = new Headers()
  for (const name of ['authorization', 'content-type', 'accept', 'mcp-protocol-version', 'mcp-session-id']) {
    const v = request.headers.get(name)
    if (v) headers.set(name, v)
  }
  const hasBody = !['GET', 'HEAD'].includes(request.method)
  const res = await fetch(CONNECTOR + url.pathname + url.search, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: 'manual',
  })
  return new Response(res.body, { status: res.status, headers: res.headers })
}

export async function onRequest(context) {
  const { request, next } = context
  const url = new URL(request.url)
  if (CONNECTOR_PATHS.test(url.pathname)) return proxyConnector(request, url)
  const splitId = url.searchParams.get('s')

  // Real browser navigations send Sec-Fetch-Mode: navigate; bots don't
  if (!splitId || request.headers.get('Sec-Fetch-Mode') === 'navigate') {
    return next()
  }

  try {
    // One RPC (split_preview): once public read is closed, the split table and
    // the photo folder list aren't readable with the anon key, only this summary.
    if (!/^[0-9a-f-]{36}$/i.test(splitId)) return next()
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/split_preview`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_id: splitId }),
    })
    const preview = res.ok ? await res.json() : null
    if (!preview) return next()

    const title = preview.title || 'Receipt Split'
    const people = preview.names || []
    const names = people.join(', ')
    const total = `$${Number(preview.total || 0).toFixed(2)}`
    const description = people.length
      ? `${total} split between ${names}`
      : `Total: ${total}`

    const imageUrl = preview.image
      ? `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${preview.image}`
      : null

    const canonical = url.toString()

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${esc(title)}</title>
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonical)}">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
${imageUrl ? `  <meta property="og:image" content="${esc(imageUrl)}">
  <meta property="og:image:width" content="1200">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${esc(imageUrl)}">` : '  <meta name="twitter:card" content="summary">'}
  <meta http-equiv="refresh" content="0;url=${esc(canonical)}">
</head>
<body>
  <script>window.location.replace(${JSON.stringify(canonical)})</script>
</body>
</html>`

    return new Response(html, {
      headers: { 'Content-Type': 'text/html;charset=utf-8' },
    })
  } catch {
    return next()
  }
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
