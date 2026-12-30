import { beforeEach, describe, expect, it } from 'vitest'
import { demoStore } from './demoStore'
import { bookingFeeBreakdown, ymdLocal } from '../types'

const ADMIN = ['admin@brinely.info', 'admin123'] as const
const MEMBER = ['member@brinely.info', 'member123'] as const

function signIn([email, password]: readonly [string, string]) {
  demoStore.logout()
  demoStore.login(email, password)
}

describe('booking add-ons end-to-end (demoStore)', () => {
  const futureYmd = ymdLocal(new Date(Date.now() + 2 * 86400000))

  beforeEach(() => {
    demoStore.reset()
  })

  it('enforces online_bookable, per-hour multipliers, rental stock limits, price snapshots, and transaction breakdown', () => {
    signIn(ADMIN)
    const paddle = demoStore.upsertClubAddon({
      name: 'Pro Paddle',
      description: 'Carbon paddle rental',
      price: 150,
      unit: 'per_hour',
      is_active: true,
      online_bookable: true,
      stock_limit: 2,
    })
    const balls = demoStore.upsertClubAddon({
      name: 'Ball Pack',
      description: '3 outdoor balls',
      price: 100,
      unit: 'per_item',
      is_active: true,
      online_bookable: true,
      stock_limit: null,
    })
    // Desk-only add-on must not appear in online checkout availability.
    demoStore.upsertClubAddon({
      name: 'Desk Towel',
      description: null,
      price: 50,
      unit: 'per_item',
      is_active: true,
      online_bookable: false,
      stock_limit: 5,
    })

    const courts = demoStore.courts()
    const court1 = courts[0]
    const court2 = courts[1] ?? courts[0]
    signIn(MEMBER)
    const memberProfile = demoStore.currentUser()!
    const player1 = demoStore.memberByUser(memberProfile.id)!
    const player2 = demoStore.members().find((m) => m.id !== player1.id) ?? player1
    const availBefore = demoStore.clubAddonAvailability({
      venueId: court1.venue_id,
      dateYmd: futureYmd,
      startHour: 10,
      hours: 2,
    })
    expect(availBefore.map((a) => a.name)).toEqual(['Pro Paddle', 'Ball Pack'])
    expect(availBefore[0].available_stock).toBe(2)
    expect(availBefore[1].available_stock).toBeNull()

    // Player 1 books 2 hours with 2x Pro Paddle (per_hour: 150 * 2 * 2 = 600) + 1x Ball Pack (100).
    const held1 = demoStore.createBooking({
      court_id: court1.id,
      venue_id: court1.venue_id,
      member_id: player1.id,
      dateYmd: futureYmd,
      startHour: 10,
      hours: 2,
      user_id: player1.user_id ?? 'user_member',
      checkoutHold: true,
      addons: [
        { addon_id: paddle.id, quantity: 2 },
        { addon_id: balls.id, quantity: 1 },
      ],
    })
    const expectedCourt = held1.court_amount!
    expect(held1.addons_amount).toBe(700)
    expect(held1.service_fee).toBe(15)
    expect(held1.amount).toBe(expectedCourt + 700 + 15)
    expect(held1.addons).toHaveLength(2)

    // Breakdown preserves separate court amount (never folds add-ons into courtFee).
    const breakdown = bookingFeeBreakdown(held1)
    expect(breakdown.courtFee).toBe(expectedCourt)
    expect(breakdown.addonsTotal).toBe(700)
    expect(breakdown.serviceFee).toBe(15)
    expect(breakdown.total).toBe(expectedCourt + 700 + 15)

    // Another booking in overlapping 11:00–12:00 sees 0 Pro Paddles available, but 2 available for 14:00–15:00.
    demoStore.logout()
    const availOverlap = demoStore.clubAddonAvailability({
      venueId: court2.venue_id,
      dateYmd: futureYmd,
      startHour: 11,
      hours: 1,
    })
    expect(availOverlap.find((a) => a.addon_id === paddle.id)?.available_stock).toBe(0)

    const availLater = demoStore.clubAddonAvailability({
      venueId: court2.venue_id,
      dateYmd: futureYmd,
      startHour: 14,
      hours: 1,
    })
    expect(availLater.find((a) => a.addon_id === paddle.id)?.available_stock).toBe(2)

    // Attempting to book an out-of-stock paddle in the overlapping window fails cleanly.
    expect(() => demoStore.createBooking({
      court_id: court2.id,
      venue_id: court2.venue_id,
      member_id: player2.id,
      dateYmd: futureYmd,
      startHour: 11,
      hours: 1,
      user_id: player2.user_id ?? 'user_other',
      checkoutHold: true,
      addons: [{ addon_id: paddle.id, quantity: 1 }],
    })).toThrow(/out of stock/i)

    // Admin edits Pro Paddle price from 150 to 250 AFTER the hold: existing booking snapshot must NOT change.
    signIn(ADMIN)
    demoStore.upsertClubAddon({
      id: paddle.id,
      name: 'Pro Paddle',
      description: 'Carbon paddle rental',
      price: 250,
      unit: 'per_hour',
      is_active: true,
      online_bookable: true,
      stock_limit: 2,
    })

    // Player 1 submits payment, admin confirms -> recorded transaction carries exact snapshotted breakdown.
    signIn(MEMBER)
    demoStore.submitBookingPayment({ booking_id: held1.id, reference: 'GCASH998877' })
    signIn(ADMIN)
    const confirmed = demoStore.staffConfirmBookingPayment(held1.id)
    expect(confirmed.amount).toBe(expectedCourt + 700 + 15)
    expect(confirmed.addons?.[0].unit_price).toBe(150)

    const tx = demoStore.transactions().find((t) => t.booking_id === held1.id)
    expect(tx).toBeDefined()
    expect(tx?.amount).toBe(expectedCourt + 700 + 15)
    expect(tx?.court_amount).toBe(expectedCourt)
    expect(tx?.addons_amount).toBe(700)
    expect(tx?.service_fee).toBe(15)
    expect(tx?.addon_items).toHaveLength(2)
    expect(tx?.addon_items?.[0]).toMatchObject({ name: 'Pro Paddle', unit_price: 150, quantity: 2, hours: 2, line_total: 600 })
  })

  it('keeps bookings without add-ons working seamlessly', () => {
    signIn(MEMBER)
    const court = demoStore.courts()[0]
    const member = demoStore.members()[0]

    const held = demoStore.createBooking({
      court_id: court.id,
      venue_id: court.venue_id,
      member_id: member.id,
      dateYmd: futureYmd,
      startHour: 15,
      hours: 1,
      user_id: member.user_id ?? 'user_member',
      checkoutHold: true,
    })
    expect(held.addons_amount).toBe(0)
    expect(held.addons).toBeUndefined()
    expect(held.service_fee).toBe(15)
    expect(held.amount).toBe(held.court_amount! + 15)
    expect(bookingFeeBreakdown(held)).toEqual({
      courtFee: held.court_amount!,
      addonsTotal: 0,
      addons: [],
      serviceFee: 15,
      total: held.court_amount! + 15,
    })
  })
})
