// POST /functions/v1/receipt-scan — read receipt photos into items and totals.
// Port of wabway-server's POST /receipt/scan, so scanning keeps working when
// that server (on the phone) is down. Same request and response:
// { images: [{ data: <base64>, media_type? }] } → { title?, title_en?, items, subtotal,
// discount, tax, tip, total }. Needs the ANTHROPIC_API_KEY function secret.
// Keep the prompt and schema in step with main.py.
import { cors, fail, json } from '../_shared/http.ts'

const MODEL = 'claude-opus-5-5'
const TIMEOUT_MS = 85_000
// A second read only starts while there's time left in the function's limit.
const RETRY_CUTOFF_MS = 50_000

class ScanError extends Error {}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'title_en', 'items', 'subtotal', 'discount', 'tax', 'tip', 'total'],
  properties: {
    title: { type: 'string' },
    title_en: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'name_en', 'quantity', 'total_price'],
        properties: {
          name: { type: 'string' },
          name_en: { type: 'string' },
          quantity: { type: 'number' },
          total_price: { type: 'number' },
        },
      },
    },
    subtotal: { type: 'number' },
    discount: { type: 'number' },
    tax: { type: 'number' },
    tip: { type: 'number' },
    total: { type: 'number' },
  },
}

function prompt(n: number): string {
  const intro = n > 1
    ? `The ${n} images above are overlapping photos of ONE long receipt, ` +
      'in order from top to bottom. Consecutive photos usually repeat a few lines ' +
      'where they overlap - include those lines only once. Use the surrounding lines ' +
      'to line up the overlap; a line that appears twice inside a single photo is two ' +
      'real orders and must be kept twice. Card-terminal slips (Visa/Mastercard/Clover ' +
      'etc.) are payment confirmations, not extra items.'
    : 'The image above is a receipt.'
  return `${intro} Photos may be rotated or sideways - read them in whatever orientation ` +
    'makes the text upright.\n\n' +
    'Extract the itemized bill:\n' +
    '- title: the business name.\n' +
    '- items: one entry per priced line, top to bottom. Read names exactly as printed ' +
    '(do not guess or substitute similar words). Put option lines printed under an item ' +
    "(e.g. 'SALT', 'TERIYAKI', '5 Glasses', 'Salmon') into that item's name, like " +
    "'5 Skewer Combo (Salt)'. quantity is the number at the start of the line; " +
    'total_price is the price printed on that line (it is already the line total - do ' +
    'not multiply by quantity). Fold add-on prices into their item. Skip lines with no ' +
    'price that are just notes or names.\n' +
    "- name_en / title_en: when a name or the business name isn't in English (e.g. " +
    'Japanese), a short English translation as it would read on an English menu, ' +
    "e.g. '梅酒【本坊酒造】 (ロック)' -> " +
    "'Plum wine (Hombo Shuzo, on the rocks)'. Keep name/title exactly as printed. Use an " +
    'empty string when it is already English.\n' +
    '- subtotal, discount, tax (HST/GST/PST/VAT), total: as printed.\n' +
    '- tip: any service fee, service charge, gratuity, or tip printed on the bill.\n' +
    '- Use 0 for anything not printed.\n\n' +
    'Before answering, check that the item prices add up to the printed subtotal. ' +
    "If they don't, re-read the receipt to find the missed or misread line."
}

function mediaType(b64: string): string {
  if (b64.startsWith('/9j/')) return 'image/jpeg'
  if (b64.startsWith('iVBOR')) return 'image/png'
  if (b64.startsWith('R0lG')) return 'image/gif'
  if (b64.startsWith('UklG')) return 'image/webp'
  if (isHeic(b64)) return 'image/heic'
  return 'image/jpeg'
}

/** HEIC/HEIF (iPhone default) — an ISO-BMFF 'ftyp' box with a HEIF brand. */
function isHeic(b64: string): boolean {
  try {
    const head = atob(b64.slice(0, 24))
    return head.slice(4, 8) === 'ftyp' &&
      ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heis', 'heim'].includes(head.slice(8, 12))
  } catch {
    return false
  }
}

type Message = { role: 'user' | 'assistant'; content: unknown }

async function callClaude(messages: Message[], apiKey: string) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((e) => { throw new ScanError(String(e)) })
  if (!res.ok) throw new ScanError(`Claude API error: ${(await res.text()).slice(0, 300)}`)
  const data = await res.json()
  if (data.stop_reason === 'refusal') throw new ScanError('Claude declined to read this image')
  if (data.stop_reason === 'max_tokens') throw new ScanError('Receipt too long - try fewer photos per scan')
  return data
}

function parse(data: { content?: { type: string; text?: string }[] }) {
  const text = (data.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
  try {
    return JSON.parse(text)
  } catch {
    throw new ScanError(`Claude returned non-JSON: ${text.slice(0, 200)}`)
  }
}

const money = (v: unknown) => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

// deno-lint-ignore no-explicit-any
function normalize(raw: any) {
  const items = (raw.items ?? []).map((it: any) => {
    let qty = Number(it.quantity) || 1
    qty = Math.max(qty, 1)
    const total = money(it.total_price)
    const name = String(it.name || 'Unknown item').trim()
    const nameEn = String(it.name_en || '').trim()
    return {
      name,
      ...(nameEn && nameEn !== name ? { name_en: nameEn } : {}),
      quantity: qty,
      unit_price: Math.round((total / qty) * 100) / 100,
      total_price: total,
    }
  })
  const out: Record<string, unknown> = {
    items,
    subtotal: money(raw.subtotal),
    discount: money(raw.discount),
    tax: money(raw.tax),
    tip: money(raw.tip),
    total: money(raw.total),
  }
  if (raw.title) out.title = String(raw.title).trim()
  const titleEn = String(raw.title_en || '').trim()
  if (titleEn && titleEn !== out.title) out.title_en = titleEn
  return out as { items: { total_price: number }[]; subtotal: number }
}

const itemsSum = (r: { items: { total_price: number }[] }) =>
  Math.round(r.items.reduce((s, i) => s + i.total_price, 0) * 100) / 100
const mismatch = (r: { items: { total_price: number }[]; subtotal: number }) =>
  r.subtotal > 0 && Math.abs(itemsSum(r) - r.subtotal) > 0.01

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail(405, 'POST only')
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return fail(503, 'ANTHROPIC_API_KEY not configured')

  // deno-lint-ignore no-explicit-any
  let body: any
  try {
    body = await req.json()
  } catch {
    return fail(422, 'Body must be JSON')
  }
  const raw: string[] = body.images?.length
    ? body.images.map((i: { data: string }) => i.data)
    : body.image ? [body.image] : []
  if (!raw.length) return fail(400, "Provide 'images' or 'image'")
  const images = raw.map((data) => ({ data, media_type: mediaType(data) }))
  if (images.some((i) => i.media_type === 'image/heic')) {
    return fail(415, "HEIC photos aren't supported - send JPEG or PNG")
  }

  const messages: Message[] = [{
    role: 'user',
    content: [
      ...images.map((i) => ({ type: 'image', source: { type: 'base64', ...i } })),
      { type: 'text', text: prompt(images.length) },
    ],
  }]
  const started = Date.now()
  try {
    const data = await callClaude(messages, apiKey)
    let result = normalize(parse(data))
    // If the items don't add up to the printed subtotal, the model missed or
    // invented a line: ask it to re-read once, while there's time.
    if (mismatch(result) && Date.now() - started < RETRY_CUTOFF_MS) {
      const sum = itemsSum(result), subtotal = result.subtotal
      messages.push(
        { role: 'assistant', content: data.content ?? [] },
        {
          role: 'user',
          content: `Your line items add up to ${sum.toFixed(2)} but the printed subtotal is ` +
            `${subtotal.toFixed(2)}. Re-read every line of the receipt carefully - look for ` +
            'missed lines (especially where photos overlap), duplicated lines, and ' +
            'misread prices - then return the corrected JSON.',
        },
      )
      try {
        const retry = normalize(parse(await callClaude(messages, apiKey)))
        if (!mismatch(retry) || Math.abs(itemsSum(retry) - subtotal) < Math.abs(sum - subtotal)) {
          result = retry
        }
      } catch {
        // keep the first read rather than failing the whole scan
      }
    }
    return json(result)
  } catch (e) {
    return fail(502, e instanceof Error ? e.message : String(e))
  }
})
