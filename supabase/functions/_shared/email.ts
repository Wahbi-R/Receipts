// Sending email from the Receipts functions, through Resend's HTTP API (the same
// Resend account WabWay's sign-in emails use). Needs the RESEND_API_KEY secret
// on the Receipts project; without it, emails are skipped (logged) and nothing fails.
const FROM = Deno.env.get('RECEIPTS_EMAIL_FROM') ?? 'Wabble Receipts <wabbler@wabble.ca>'

export interface Email {
  to: string
  subject: string
  html: string
  text: string
  headers?: Record<string, string>
}

/** True when Resend took the email. Never throws. */
export async function sendEmail(email: Email): Promise<boolean> {
  const key = Deno.env.get('RESEND_API_KEY')
  if (!key) { console.warn('RESEND_API_KEY is not set; email skipped'); return false }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [email.to], subject: email.subject, html: email.html, text: email.text, headers: email.headers }),
    })
    if (!res.ok) { console.error('resend', res.status, await res.text()); return false }
    return true
  } catch (e) {
    console.error('resend', e)
    return false
  }
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
