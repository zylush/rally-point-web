import { beforeEach, describe, expect, it } from 'vitest'
import { ymdLocal } from '../types'
import { setActiveClubId } from './clubContext'
import { demoStore } from './demoStore'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID, DEMO_VENUE_ID } from './tenant'

// The demo mirror of 20261211100000_club_confirm_72h_admin_bookings.sql (club_manage_*).

const day = () => ymdLocal(new Date(Date.now() + 5 * 86400000))

function signIn(email: string, password: string, clubId: string | null = DEMO_CLUB_ID) {
  demoStore.logout()
  demoStore.login(email, password)
  setActiveClubId(clubId)
}

const asAdmin = () => signIn('admin@brinely.info', 'admin123')
const stored = (id: string) => demoStore.get().bookings.find((row) => row.id === id)

function phoneBooking(startHour: number, markPaid: boolean, courtId = 'court_2') {
  return demoStore.manageCreateBooking({
    club_id: DEMO_CLUB_ID, court_id: courtId, member_id: 'mem_001', date: day(), start_hour: startHour, hours: 2, mark_paid: markPaid, note: 'Paid cash',
  })
}

beforeEach(() => {
  localStorage.clear()
  setActiveClubId(null)
  demoStore.reset()
})

describe('demo booking management (club admins and the superadmin)', () => {
  it('books a customer who called in, marked paid, with no platform fee', () => {
    asAdmin()
    const id = phoneBooking(9, true)
    const booking = stored(id)
    expect(booking).toMatchObject({ status: 'confirmed', service_fee: 0, hold_expires_at: null, hours: 2, venue_id: DEMO_VENUE_ID })
    const tx = demoStore.get().transactions.find((row) => row.member_id === 'mem_001' && row.description.includes('marked paid by the club'))
    expect(tx).toMatchObject({ type: 'booking', amount: booking?.amount, service_fee: 0 })
    expect(demoStore.get().commissions.find((row) => row.transaction_id === tx?.id)?.commission_amount ?? 0).toBe(0)
    expect(() => phoneBooking(10, false)).toThrow('That time is already booked. Pick another time.')
  })

  it('marks an unpaid booking paid, moves it and cancels it, telling the player each time', () => {
    asAdmin()
    const id = phoneBooking(13, false)
    expect(stored(id)?.status).toBe('pending_payment')
    demoStore.manageMarkPaid(id, null)
    expect(stored(id)?.status).toBe('confirmed')
    expect(() => demoStore.manageMarkPaid(id, null)).toThrow('Only a booking that is waiting for payment can be marked paid')

    demoStore.manageMoveBooking(id, 'court_4', day(), 17)
    const moved = demoStore.manageBookings(DEMO_CLUB_ID, null, day(), 1).find((row) => row.id === id)
    expect(moved).toMatchObject({ court_id: 'court_4', hours: 2, status: 'confirmed' })

    expect(() => demoStore.manageCancelBooking(id, 'x')).toThrow('Give a reason of 3 to 200 characters')
    demoStore.manageCancelBooking(id, 'Court repairs')
    expect(stored(id)?.status).toBe('cancelled')
    // The freed hours can be booked again.
    expect(() => phoneBooking(17, true, 'court_4')).not.toThrow()
    const titles = demoStore.get().notifications.filter((n) => n.user_id === 'user_member').map((n) => n.title)
    expect(titles).toEqual(expect.arrayContaining(['Booking made for you', 'Booking confirmed', 'Booking changed', 'Booking cancelled']))
  })

  it('refuses staff, players and other clubs\' admins', () => {
    asAdmin()
    const id = phoneBooking(8, true)
    signIn('staff@brinely.info', 'staff123')
    expect(() => demoStore.manageOptions(DEMO_CLUB_ID)).toThrow('Only this club\'s admins or the Brinely superadmin can manage its bookings')
    expect(() => demoStore.manageCancelBooking(id, 'Not allowed')).toThrow('Booking not found')
    signIn('member@brinely.info', 'member123')
    expect(() => demoStore.manageBookings(DEMO_CLUB_ID, null, day(), 1)).toThrow('Only this club')
    signIn('davao.admin@brinely.info', 'davao123', DEMO_DAVAO_CLUB_ID)
    expect(() => demoStore.manageOptions(DEMO_CLUB_ID)).toThrow('Only this club')
    expect(() => demoStore.manageMoveBooking(id, 'court_davao_1', day(), 10)).toThrow('Booking not found')
  })

  it('lets the superadmin manage any club and audits every change', () => {
    signIn('superadmin@brinely.info', 'superadmin123', null)
    expect(demoStore.manageOptions(DEMO_DAVAO_CLUB_ID).map((row) => row.court_id)).toEqual(['court_davao_1', 'court_davao_2'])
    const [member] = demoStore.manageFindMembers(DEMO_DAVAO_CLUB_ID, 'Rico')
    expect(member).toMatchObject({ member_id: 'mem_davao_002', member_code: 'DV-1002' })
    const id = demoStore.manageCreateBooking({
      club_id: DEMO_DAVAO_CLUB_ID, court_id: 'court_davao_1', member_id: member.member_id, date: day(), start_hour: 10, hours: 1, mark_paid: true,
    })
    expect(stored(id)).toMatchObject({ club_id: DEMO_DAVAO_CLUB_ID, status: 'confirmed' })
    demoStore.manageCancelBooking(id, 'Player asked by phone')
    const actions = demoStore.get().auditLog.filter((row) => row.club_id === DEMO_DAVAO_CLUB_ID).map((row) => row.action)
    expect(actions).toEqual(expect.arrayContaining(['booking.manual_create', 'booking.cancel', 'booking.member_search']))
    expect(() => demoStore.manageOptions('no-such-club')).toThrow('Club not found')
  })

  it('never cancels a sent payment the club has not answered', () => {
    signIn('member@brinely.info', 'member123')
    const held = demoStore.createBooking({
      court_id: 'court_2', member_id: 'mem_001', dateYmd: day(), startHour: 20, hours: 1, user_id: 'user_member', checkoutHold: true,
    })
    const sent = demoStore.submitBookingPayment({ booking_id: held.id, reference: '9012345678' })
    expect(new Date(sent.confirm_by ?? 0).getTime() - new Date(sent.payment_submitted_at ?? 0).getTime()).toBe(72 * 3600000)
    const db = demoStore.get()
    const row = db.bookings.find((b) => b.id === held.id)!
    row.hold_expires_at = new Date(Date.now() - 4 * 86400000).toISOString()
    row.confirm_by = new Date(Date.now() - 86400000).toISOString()
    demoStore.set(db)
    asAdmin()
    const listed = demoStore.manageBookings(DEMO_CLUB_ID, null, day(), 1).find((b) => b.id === held.id)
    expect(listed?.status).toBe('pending_payment')
    demoStore.manageMarkPaid(held.id, null)
    expect(stored(held.id)?.status).toBe('confirmed')
  })
})
