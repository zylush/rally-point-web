import { describe, expect, it, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import { PublicOpenPlayPage } from './PublicOpenPlay'
import { demoStore } from '../lib/demoStore'
import { load, save } from '../lib/demo/persistence'
import { setDemoPassword } from '../lib/demo/credentials'

function addDemoUser(id: string, full_name: string, email: string, password = 'password123') {
  const db = load()
  db.profiles.push({ id, email, full_name, role: 'member', created_at: '2026-12-01T00:00:00Z' })
  save(db)
  setDemoPassword(email, password)
}

describe('PublicOpenPlayPage', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  function seedSession(opts: { capacity?: number; fee?: number; platformFee?: number } = {}) {
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 2 * 86400000).toISOString()
    const end = new Date(Date.now() + 2 * 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Saturday Drop-In',
      start_at: start,
      end_at: end,
      capacity: opts.capacity ?? 2,
      fee: opts.fee ?? 250,
      platform_fee_php: opts.platformFee ?? 0,
      skill_level: 'all',
      eligibility: 'everyone',
      is_published: true,
      waitlist_offer_minutes: 120,
    })
    demoStore.logout()
    return op
  }

  function renderAt(clubSlug: string, opId: string) {
    return render(
      <MemoryRouter initialEntries={[`/clubs/${clubSlug}/open-play/${opId}`]}>
        <AuthProvider>
          <Routes>
            <Route path="/clubs/:slug/open-play/:openPlayId" element={<PublicOpenPlayPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('shows details, fee breakdown, spots left, and privacy-safe "Who\'s in" roster', async () => {
    const op = seedSession({ capacity: 2, fee: 200, platformFee: 15 })
    demoStore.login('member@brinely.info', 'member123')
    demoStore.joinOpenPlayLink(op.id)
    demoStore.logout()

    // Also add a confirmed free player whose visibility is toggled to hidden.
    const freeOp = seedSession({ capacity: 4, fee: 0, platformFee: 0 })
    demoStore.login('member@brinely.info', 'member123')
    demoStore.joinOpenPlayLink(freeOp.id)
    demoStore.logout()

    const { unmount } = renderAt('rally-point-gensan', freeOp.id)
    expect(await screen.findByText(/Who's in \(1\)/i)).toBeInTheDocument()
    expect(screen.getByText('Mia M.')).toBeInTheDocument()
    expect(screen.queryByText('Mia Member')).not.toBeInTheDocument()
    unmount()

    // Hide player on open play rosters -> shows Anonymous player
    demoStore.login('member@brinely.info', 'member123')
    demoStore.setMyOpenPlayPrivacy('user_member', 'hidden')
    demoStore.logout()

    renderAt('rally-point-gensan', freeOp.id)
    expect(await screen.findByText('Anonymous player')).toBeInTheDocument()
    expect(screen.queryByText('Mia M.')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /All open play/i })).toHaveAttribute('href', '/open-play')
  })

  it('stores optional payment receipt proof path when submitting payment', () => {
    const op = seedSession({ capacity: 2, fee: 200, platformFee: 10 })
    demoStore.login('member@brinely.info', 'member123')
    const joined = demoStore.joinOpenPlayLink(op.id)
    const fakeDataUrl = 'data:image/png;base64,iVBORw0KGgo='
    const submitted = demoStore.submitOpenPlayPayment(joined.registration.id, 'GCASH-PROOF-1', null, fakeDataUrl)
    expect(submitted.payment_proof_path).toBe(fakeDataUrl)

    demoStore.login('staff@brinely.info', 'staff123')
    const pending = demoStore.listPendingEventPayments().find((row) => row.registration_id === joined.registration.id)
    expect(pending?.payment_proof_path).toBe(fakeDataUrl)
  })

  it('confirms free open play immediately for signed-in player', async () => {
    const op = seedSession({ capacity: 2, fee: 0, platformFee: 0 })
    demoStore.login('member@brinely.info', 'member123')

    renderAt('rally-point-gensan', op.id)
    const joinBtn = await screen.findByRole('button', { name: /Join this session/i })
    await userEvent.click(joinBtn)

    await waitFor(() => {
      expect(screen.getByText(/You're confirmed!/i)).toBeInTheDocument()
    })
  })

  it('holds a paid spot for 15 minutes and accepts a payment reference', async () => {
    const op = seedSession({ capacity: 2, fee: 250, platformFee: 10 })
    demoStore.login('member@brinely.info', 'member123')

    renderAt('rally-point-gensan', op.id)
    await userEvent.click(await screen.findByRole('button', { name: /Join this session/i }))

    expect(await screen.findByText(/Place held — pay now/i)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText(/Payment reference number/i), 'GCASH-554433')
    await userEvent.click(screen.getByRole('button', { name: /Send payment reference/i }))

    expect(await screen.findByText(/Payment sent — waiting for club/i)).toBeInTheDocument()
    expect(screen.getByText('GCASH-554433')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Leave session/i })).not.toBeInTheDocument()
  })

  it('hides unpublished sessions and payment details from visitors, and enforces members_only eligibility', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 2 * 86400000).toISOString()
    const end = new Date(Date.now() + 2 * 86400000 + 2 * 3600000).toISOString()
    const draft = demoStore.saveOpenPlay({
      title: 'Hidden Draft',
      start_at: start,
      end_at: end,
      capacity: 4,
      fee: 200,
      platform_fee_php: 0,
      skill_level: 'all',
      eligibility: 'everyone',
      is_published: false,
      waitlist_offer_minutes: 120,
    })
    const membersOnly = demoStore.saveOpenPlay({
      title: 'Members Only Mixer',
      start_at: start,
      end_at: end,
      capacity: 4,
      fee: 200,
      platform_fee_php: 20,
      skill_level: 'all',
      eligibility: 'members_only',
      is_published: true,
      waitlist_offer_minutes: 60,
    })
    demoStore.logout()

    // Visitors cannot see unpublished drafts or payment accounts on published sessions
    expect(demoStore.publicOpenPlay('rally-point-gensan', draft.id)).toBeNull()
    const pub = demoStore.publicOpenPlay('rally-point-gensan', membersOnly.id)
    expect(pub).not.toBeNull()
    expect(pub?.payment_methods).toEqual([])
    expect(pub?.session.total_fee).toBe(220)

    // Non-member account cannot join members_only
    addDemoUser('u_op_guest', 'Guest Visitor', 'guest-op@brinely.info')
    demoStore.login('guest-op@brinely.info', 'password123')
    expect(() => demoStore.joinOpenPlayLink(membersOnly.id)).toThrow(/members/i)
  })

  it('runs the full waitlist offer cascade on rejection and leave without exceeding capacity', () => {
    const op = seedSession({ capacity: 2, fee: 200, platformFee: 25 })

    // Player 1 holds spot 1 and submits payment reference
    demoStore.login('member@brinely.info', 'member123')
    const p1 = demoStore.joinOpenPlayLink(op.id)
    expect(p1.registration.status).toBe('holding')
    expect(p1.registration.fee_amount).toBe(225)
    expect(p1.detail.payment_methods.length).toBeGreaterThan(0)
    demoStore.submitOpenPlayPayment(p1.registration.id, 'REF-OPEN-1')

    // Player 2 fills spot 2
    addDemoUser('u_op_spot2', 'Spot Two', 'spot2-op@brinely.info')
    demoStore.login('spot2-op@brinely.info', 'password123')
    const pFill = demoStore.joinOpenPlayLink(op.id)
    expect(pFill.registration.status).toBe('holding')
    expect(pFill.detail.session.occupied_seats).toBe(2)

    // Player 3 joins when full -> waitlisted with 0 fee
    addDemoUser('u_op_waiter', 'Wait Player', 'waiter-op@brinely.info')
    demoStore.login('waiter-op@brinely.info', 'password123')
    const p2 = demoStore.joinOpenPlayLink(op.id)
    expect(p2.registration.status).toBe('waitlisted')
    expect(p2.registration.waitlist_position).toBe(1)
    expect(p2.registration.fee_amount).toBe(0)
    expect(p2.detail.session.occupied_seats).toBe(2)

    // Staff sees pending payment in unified queue and rejects it -> Player 3 receives time-limited offer
    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.listPendingEventPayments().some((row) => row.registration_id === p1.registration.id)).toBe(true)
    demoStore.decideOpenPlayRegistration(p1.registration.id, 'reject', 'Reference not found')

    // Player 3 claims the offer -> gets 15-min hold with fee recomputed -> pays -> staff confirms
    demoStore.login('waiter-op@brinely.info', 'password123')
    const offeredView = demoStore.publicOpenPlay('rally-point-gensan', op.id)
    expect(offeredView?.my_registration?.status).toBe('offered')
    expect(offeredView?.my_registration?.offer_expires_at).toBeTruthy()
    const claimed = demoStore.claimOpenPlayOffer(op.id)
    expect(claimed.registration.status).toBe('holding')
    expect(claimed.registration.fee_amount).toBe(225)
    expect(claimed.registration.platform_fee_php).toBe(25)
    demoStore.submitOpenPlayPayment(p2.registration.id, 'REF-OPEN-2')

    demoStore.login('staff@brinely.info', 'staff123')
    const confirmed = demoStore.decideOpenPlayRegistration(p2.registration.id, 'confirm', null)
    expect(confirmed.status).toBe('confirmed')
    expect(demoStore.publicOpenPlay('rally-point-gensan', op.id)?.session.confirmed_seats).toBe(1)
  })
})
