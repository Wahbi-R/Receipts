/**
 * Cloudflare Worker — OG link preview for receipts.wabble.ca
 *
 * Deploy steps:
 *  1. Cloudflare dashboard → Workers & Pages → Create Worker
 *  2. Paste this script, click Deploy
 *  3. Go to the worker → Settings → Triggers → Add Route:
 *       receipts.wabble.ca/*   (zone: wabble.ca)
 */

const SUPABASE_URL = 'https://syocailabsljnapwvaox.supabase.co'
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN5b2NhaWxhYnNsam5hcHd2YW94Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4NzQ1MzcsImV4cCI6MjA5OTQ1MDUzN30.7AdIdZDPexgCJKMl0ma76kRFZFy0UkQDmlIPFYNDyU8'
const BUCKET = 'receipt-images'

const BOT_UA = /bot|crawler|spider|preview|slack|discord|telegram|whatsapp|facebookexternalhit|twitterbot|linkedinbot|applebot|iMessage|curl|wget|python/i

export default {
  async fetch(request) {
    const url = new URL(request.url)
    const splitId = url.searchParams.get('s')
    const ua = request.headers.get('User-Agent') || ''

    if (!splitId || !BOT_UA.test(ua)) {
      return fetch(request)
    }

    try {
      // One RPC (split_preview): the split table and the photo folder list are
      // no longer readable with the anon key, only this summary of one split.
      if (!/^[0-9a-f-]{36}$/i.test(splitId)) return fetch(request)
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
      if (!preview) return fetch(request)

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
      return fetch(request)
    }
  },
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
