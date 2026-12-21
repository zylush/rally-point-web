// Request handling for the send-platform-fee-emails Edge Function. It has no Deno or URL
// imports, so vitest can run it (tests/send-platform-fee-emails-handler.test.ts); index.ts
// passes in Deno's settings, supabase-js and fetch.
//
// A scheduled job (owner step: a Supabase cron calling this function every 15 minutes) sends
// the platform fee notices the database queued for club admins. Only a caller holding the
// PLATFORM_FEE_EMAIL_SECRET may run it. The service-role key stays in the function's own
// settings; the database hands out each queued email once, with the admin's own address
// (public.platform_fee_claim_emails), and the handler marks it sent or failed.

import { buildPlatformFeeEmail, DEFAULT_FROM_EMAIL } from '../send-booking-email/email.ts'

const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
const BATCH = 20

export interface ClaimedEmail {
  id: string
  email: string
  full_name: string | null
  club_name: string
  kind: string
  subject: string
  body: string
}

/** The part of a supabase-js client that this handler uses. */
export interface FeeDbClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export interface PlatformFeeEmailDeps {
  env: (name: string) => string | undefined
  createClient: (url: string, key: string) => FeeDbClient
  fetch: (url: string, init: RequestInit) => Promise<Response>
}

export function createPlatformFeeEmailHandler(deps: PlatformFeeEmailDeps): (req: Request) => Promise<Response> {
  return async function handlePlatformFeeEmails(req: Request): Promise<Response> {
    if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' })
    const secret = deps.env('PLATFORM_FEE_EMAIL_SECRET')?.trim()
    const given = req.headers.get('x-platform-fee-secret')?.trim()
    if (!secret || !given || !sameText(secret, given)) return reply(401, { error: 'Unauthorized' })

    const supabaseUrl = deps.env('SUPABASE_URL')
    const serviceKey = deps.env('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) return reply(500, { error: 'The function is not set up' })
    const resendApiKey = deps.env('RESEND_API_KEY')?.trim()
    if (!resendApiKey) return reply(200, { sent: 0, reason: 'RESEND_API_KEY not configured' })
    const fromEmail = deps.env('RESEND_FROM_EMAIL')?.trim() || DEFAULT_FROM_EMAIL

    const db = deps.createClient(supabaseUrl, serviceKey)
    const { data, error } = await db.rpc('platform_fee_claim_emails', { p_limit: BATCH })
    if (error) {
      console.error('send-platform-fee-emails: could not read the queue', error.message)
      return reply(502, { error: 'The email queue could not be read' })
    }
    const emails = (Array.isArray(data) ? data : []).filter(isClaimedEmail)
    let sent = 0
    let failed = 0
    for (const item of emails) {
      const card = buildPlatformFeeEmail({
        clubName: item.club_name, recipientName: item.full_name, subject: item.subject, body: item.body,
      })
      let ok = false
      let detail = ''
      try {
        const res = await deps.fetch(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
            // Resend sends one email per key within 24 hours, so a retry never sends it twice.
            'Idempotency-Key': `platform-fee-email/${item.id}`,
          },
          body: JSON.stringify({ from: fromEmail, to: [item.email], subject: card.subject, html: card.html, text: card.text }),
        })
        ok = res.ok
        if (!ok) detail = `HTTP ${res.status}`
      } catch {
        detail = 'Resend could not be reached'
      }
      if (ok) sent += 1
      else failed += 1
      const marked = await db.rpc('platform_fee_mark_email', { p_id: item.id, p_sent: ok, p_error: ok ? null : detail })
      if (marked.error) console.error('send-platform-fee-emails: could not mark an email', marked.error.message)
    }
    return reply(200, { sent, failed })
  }
}

function isClaimedEmail(value: unknown): value is ClaimedEmail {
  const row = value as Record<string, unknown> | null
  return !!row && typeof row.id === 'string' && typeof row.email === 'string' && row.email.includes('@')
    && typeof row.club_name === 'string' && typeof row.subject === 'string' && typeof row.body === 'string'
}

/** Compares two secrets without stopping at the first different character. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function reply(status: number, payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
}
