// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { buildPlatformFeeEmail } from '../supabase/functions/send-booking-email/email.ts'
import {
  createPlatformFeeEmailHandler,
  type FeeDbClient,
  type PlatformFeeEmailDeps,
} from '../supabase/functions/send-platform-fee-emails/handler.ts'

/*
 * The send-platform-fee-emails handler with a fake database queue and a recorded Resend fetch.
 * Nothing here sends a real email.
 */

const SECRET = 'cron-secret-value'
const queued = [
  { id: 'e1', email: 'admin@example.invalid', full_name: 'Ana <b>Admin</b>', club_name: 'Rally Point Gensan', kind: 'bill_ready',
    subject: 'Your weekly platform fee is ready', body: 'Platform fee for Nov 30 to Dec 6, 2026: PHP 30.00, due Saturday Dec 12.' },
  { id: 'e2', email: 'second@example.invalid', full_name: null, club_name: 'PickleFun', kind: 'overdue',
    subject: 'Oops! Your platform fee is overdue', body: 'The platform fee was due on Saturday.' },
]

function setup(options: { env?: Record<string, string | undefined>; resendOk?: (n: number) => boolean; queue?: unknown[] } = {}) {
  const env: Record<string, string | undefined> = {
    PLATFORM_FEE_EMAIL_SECRET: SECRET, SUPABASE_URL: 'https://project.supabase.test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret', RESEND_API_KEY: 're_test', ...options.env,
  }
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'platform_fee_claim_emails') return { data: options.queue ?? queued, error: null }
    return { data: null, error: null }
  })
  const db: FeeDbClient = { rpc }
  let calls = 0
  const fetchFn = vi.fn(async () => {
    calls += 1
    const ok = options.resendOk ? options.resendOk(calls) : true
    return new Response(JSON.stringify({ id: `re_${calls}` }), { status: ok ? 200 : 422 })
  })
  const createClient = vi.fn(() => db)
  const deps: PlatformFeeEmailDeps = { env: (name) => env[name], createClient, fetch: fetchFn }
  return { handler: createPlatformFeeEmailHandler(deps), rpc, fetchFn, createClient }
}

function post(secret?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (secret !== undefined) headers['x-platform-fee-secret'] = secret
  return new Request('https://project.supabase.test/functions/v1/send-platform-fee-emails', { method: 'POST', headers, body: '{}' })
}

describe('send-platform-fee-emails', () => {
  it('refuses a caller without the secret and touches nothing', async () => {
    const { handler, rpc, fetchFn, createClient } = setup()
    expect((await handler(post())).status).toBe(401)
    expect((await handler(post('wrong-secret-value'))).status).toBe(401)
    expect(createClient).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('refuses when no secret is configured', async () => {
    const { handler } = setup({ env: { PLATFORM_FEE_EMAIL_SECRET: undefined } })
    expect((await handler(post(SECRET))).status).toBe(401)
  })

  it('sends each claimed email to its own address and marks it sent', async () => {
    const { handler, rpc, fetchFn } = setup()
    const res = await handler(post(SECRET))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sent: 2, failed: 0 })
    expect(rpc).toHaveBeenCalledWith('platform_fee_claim_emails', { p_limit: 20 })
    const first = JSON.parse(String((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(first.to).toEqual(['admin@example.invalid'])
    expect(first.subject).toBe('Your weekly platform fee is ready · Rally Point Gensan')
    expect(first.html).not.toContain('<b>Admin</b>')
    expect((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ 'Idempotency-Key': 'platform-fee-email/e1' })
    expect(rpc).toHaveBeenCalledWith('platform_fee_mark_email', { p_id: 'e1', p_sent: true, p_error: null })
    expect(rpc).toHaveBeenCalledWith('platform_fee_mark_email', { p_id: 'e2', p_sent: true, p_error: null })
  })

  it('marks a refused email as failed so the next run tries again', async () => {
    const { handler, rpc } = setup({ resendOk: (n) => n !== 2 })
    expect(await (await handler(post(SECRET))).json()).toEqual({ sent: 1, failed: 1 })
    expect(rpc).toHaveBeenCalledWith('platform_fee_mark_email', { p_id: 'e2', p_sent: false, p_error: 'HTTP 422' })
  })

  it('sends nothing without a Resend key', async () => {
    const { handler, fetchFn } = setup({ env: { RESEND_API_KEY: undefined } })
    expect(await (await handler(post(SECRET))).json()).toEqual({ sent: 0, reason: 'RESEND_API_KEY not configured' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('skips malformed queue rows', async () => {
    const { handler, fetchFn } = setup({ queue: [{ id: 'x', email: 'not-an-address' }] })
    expect(await (await handler(post(SECRET))).json()).toEqual({ sent: 0, failed: 0 })
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('buildPlatformFeeEmail', () => {
  it('escapes what the database wrote and greets the admin by name', () => {
    const card = buildPlatformFeeEmail({ clubName: 'Club <x>', recipientName: 'Ana', subject: 'Platform fee paid', body: 'Thanks & see you' })
    expect(card.subject).toBe('Platform fee paid · Club <x>')
    expect(card.html).toContain('Club &lt;x&gt;')
    expect(card.html).toContain('Thanks &amp; see you')
    expect(card.text).toContain('Hi Ana,')
  })
})
