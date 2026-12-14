// CORS + JSON helpers shared by the Receipts Edge Functions.
export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-token, x-wabble-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

/** Same error shape as wabway-server (FastAPI): { detail }. */
export const fail = (status: number, detail: string) => json({ detail }, status)
