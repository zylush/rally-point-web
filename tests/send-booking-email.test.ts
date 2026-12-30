import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildBookingEmail,
  buildBookingSubmittedEmail,
  buildSignupAuthEmail,
  DEFAULT_FROM_EMAIL,
  type BookingEmailPayload,
} from '../supabase/functions/send-booking-email/email.ts'

/*
 * All bRineLy email cards (sign-up auth, booking email, booking confirmation, password reset)
 * keep the quiet court look (solid navy header, hairlines, sentence case) and escape every
 * value they show: club, location and court names are typed by club admins. The request
 * handling (who may ask, which booking) is in tests/send-booking-email-handler.test.ts.
 */
const payload: BookingEmailPayload = {
  bookingId: 'b-1',
  clubName: 'Rally Point Gensan',
  venueName: 'Lagao courts',
  courtName: 'Court 2',
  startAt: '2026-11-24T10:00:00Z',
  endAt: '2026-11-24T12:00:00Z',
  hours: 2,
  amount: 900,
  paymentRef: '1234 567 890',
  recipientEmail: 'player@example.com',
}

describe('booking confirmation email', () => {
  it('uses the quiet court look', () => {
    const { html } = buildBookingEmail(payload)
    expect(html).not.toMatch(/linear-gradient/i)
    expect(html).not.toMatch(/text-transform\s*:\s*uppercase/i)
    expect(html).toContain('background:#0B2A5B')
    expect(html).toContain('IBM Plex Sans')
    expect(html).toContain('max-width:600px')
    expect(html).not.toMatch(/<img\b/i)
  })

  it('shows the booking in sentence-case rows', () => {
    const { html, subject } = buildBookingEmail(payload)
    expect(html).toContain('Total paid')
    expect(html).not.toContain('Total Paid')
    for (const label of ['Club', 'Court', 'Location', 'Date', 'Time', 'Payment reference']) {
      expect(html).toContain(`>${label}</td>`)
    }
    expect(html).toContain('Php 900.00')
    expect(html).toContain('Tue, Nov 24, 2026')
    expect(html).toContain('6:00 PM – 8:00 PM<br>')
    expect(html).toContain('2 hours, PH time')
    expect(html).toContain('You paid Rally Point Gensan directly. bRineLy does not receive or check this payment.')
    expect(subject).toBe('Booked: Court 2 (2 hours) · Rally Point Gensan')
  })

  it('builds the booking request card while payment is waiting for club confirmation', () => {
    const { html, text, subject } = buildBookingSubmittedEmail(payload)
    expect(subject).toBe('Booking request: Court 2 (2 hours) · Rally Point Gensan')
    expect(html).toContain('Booking request received')
    expect(html).toContain('>Status</td>')
    expect(html).toContain('Waiting for the club to confirm')
    expect(html).toContain('>Amount sent</td>')
    expect(html).toContain('no-reply@brinely.info')
    expect(text).toContain('Status: Waiting for the club to confirm')
    expect(text).toContain('Amount sent: Php 900.00')
  })

  it('builds the sign-up auth 6-digit code card matching confirm_signup.html', () => {
    const { html, text, subject } = buildSignupAuthEmail({ token: '482910' })
    expect(subject).toBe('Confirm your bRineLy email')
    expect(html).toContain('Confirm your email')
    expect(html).toContain('482910')
    expect(html).toContain('no-reply@brinely.info')
    expect(html).not.toMatch(/linear-gradient/i)
    expect(html).not.toMatch(/text-transform\s*:\s*uppercase/i)
    expect(text).toContain('482910')

    const template = readFileSync('supabase/templates/confirm_signup.html', 'utf8')
    expect(template).toContain('{{ .Token }}')
    expect(template).toContain('background:#0B2A5B')
    expect(template).toContain('no-reply@brinely.info')
    expect(template).not.toMatch(/linear-gradient/i)
    expect(template).not.toMatch(/text-transform\s*:\s*uppercase/i)

    const resetTemplate = readFileSync('supabase/templates/reset_password.html', 'utf8')
    expect(resetTemplate).toContain('{{ .ConfirmationURL }}')
    expect(resetTemplate).toContain('background:#0B2A5B')
    expect(resetTemplate).toContain('no-reply@brinely.info')
  })

  it('escapes every value it shows', () => {
    const { html } = buildBookingEmail({
      ...payload,
      clubName: '<b>Club</b> & "Co"',
      venueName: '<script>alert(1)</script>',
      courtName: "Court 'A'",
      paymentRef: '<img src=x>',
    })
    expect(html).not.toContain('<b>Club</b>')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('&lt;b&gt;Club&lt;/b&gt; &amp; &quot;Co&quot;')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('Court &#39;A&#39;')
    expect(html).toContain('&lt;img src=x&gt;')
  })

  it('includes a plain-text alternative', () => {
    const { text } = buildBookingEmail(payload)
    expect(text).toContain('Court: Court 2')
    expect(text).toContain('Total paid: Php 900.00')
    expect(text).not.toMatch(/<[a-z]/i)
  })

  it('leaves optional rows out when they are missing', () => {
    const { html, text } = buildBookingEmail({ ...payload, venueName: null, paymentRef: null, clubName: undefined })
    expect(html).not.toContain('>Location</td>')
    expect(html).not.toContain('>Payment reference</td>')
    expect(html).toContain('You paid the club directly.')
    expect(text).not.toContain('Location:')
    expect(text).not.toMatch(/\n\n\n/)
  })

  it('defaults to the bRineLy no-reply@brinely.info sender, still overridable by RESEND_FROM_EMAIL', () => {
    expect(DEFAULT_FROM_EMAIL).toBe('bRineLy <no-reply@brinely.info>')
    // index.ts hands Deno.env.get to the handler as `env`.
    const handler = readFileSync('supabase/functions/send-booking-email/handler.ts', 'utf8')
    expect(handler).toContain("env('RESEND_FROM_EMAIL')?.trim() || DEFAULT_FROM_EMAIL")
    const index = readFileSync('supabase/functions/send-booking-email/index.ts', 'utf8')
    expect(index).toContain('env: (name) => Deno.env.get(name)')
    for (const source of [handler, index]) expect(source).not.toContain('resend.dev')
  })

  it('shows itemized Court booking fee and Platform fee rows when a service fee is present', () => {
    const withFee: BookingEmailPayload = {
      ...payload,
      amount: 915,
      serviceFee: 15,
    }
    const confirmed = buildBookingEmail(withFee)
    expect(confirmed.html).toContain('>Court booking fee</td>')
    expect(confirmed.html).toContain('Php 900.00')
    expect(confirmed.html).toContain('>Platform fee</td>')
    expect(confirmed.html).toContain('Php 15.00')
    expect(confirmed.html).toContain('>Total paid</td>')
    expect(confirmed.html).toContain('Php 915.00')
    expect(confirmed.text).toContain('Court booking fee: Php 900.00')
    expect(confirmed.text).toContain('Platform fee: Php 15.00')
    expect(confirmed.text).toContain('Total paid: Php 915.00')

    const submitted = buildBookingSubmittedEmail(withFee)
    expect(submitted.html).toContain('>Court booking fee</td>')
    expect(submitted.html).toContain('Php 900.00')
    expect(submitted.html).toContain('>Platform fee</td>')
    expect(submitted.html).toContain('Php 15.00')
    expect(submitted.html).toContain('>Amount sent</td>')
    expect(submitted.html).toContain('Php 915.00')
    expect(submitted.text).toContain('Court booking fee: Php 900.00')
    expect(submitted.text).toContain('Platform fee: Php 15.00')
    expect(submitted.text).toContain('Amount sent: Php 915.00')
  })
})

describe('booking email with add-ons breakdown', () => {
  it('shows separate court amount, each add-on, Platform fee, and total (500 + 150 + 15 = 665)', () => {
    const withAddons: BookingEmailPayload = {
      ...payload,
      amount: 665,
      courtAmount: 500,
      addonsAmount: 150,
      serviceFee: 15,
      addons: [{ name: 'Paddle rental', unit: 'per_item', quantity: 1, hours: 1, lineTotal: 150 }],
    }
    const confirmed = buildBookingEmail(withAddons)
    expect(confirmed.html).toContain('>Court booking fee</td>')
    expect(confirmed.html).toContain('Php 500.00')
    expect(confirmed.html).not.toContain('Php 650.00')
    expect(confirmed.html).toContain('>Paddle rental × 1</td>')
    expect(confirmed.html).toContain('Php 150.00')
    expect(confirmed.html).toContain('>Platform fee</td>')
    expect(confirmed.html).toContain('Php 15.00')
    expect(confirmed.html).toContain('Php 665.00')
    expect(confirmed.text).toContain('Court booking fee: Php 500.00')
    expect(confirmed.text).toContain('Paddle rental × 1: Php 150.00')
    expect(confirmed.text).toContain('Platform fee: Php 15.00')
    expect(confirmed.text).toContain('Total paid: Php 665.00')
  })
})
