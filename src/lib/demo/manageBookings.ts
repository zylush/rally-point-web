import type {
  Booking, ManageCourtOption, ManagedBooking, ManageMemberOption, ManualBookingInput,
} from '../../types'
import { courtRateFor, fmtDateTime, localRangeISO, venueHours } from '../../types'
import { activeClubId, clubRoleFor } from './access'
import { isSlotFree, todayISO, uid } from './common'
import { recordTransaction } from './commissions'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { audit } from './platform'

/*
 * Mirrors 20261211100000_club_confirm_72h_admin_bookings.sql in the browser demo: an admin of
 * the active club, or the platform superadmin for any club (each change audited), makes phone
 * bookings (unpaid or marked paid, no platform fee), marks bookings paid, moves and cancels them.
 */

const NOT_ALLOWED = 'Only this club\'s admins or the Brinely superadmin can manage its bookings'
const TAKEN = 'That time is already booked. Pick another time.'

type Actor = { kind: 'admin' | 'platform'; userId: string }

function isSuperadmin(db: DemoDB) {
  return Boolean(db.sessionUserId && db.platformRoles.some((row) => row.user_id === db.sessionUserId && row.role === 'superadmin'))
}

function actorFor(db: DemoDB, clubId: string): Actor {
  const userId = db.sessionUserId
  if (!userId) throw new Error('Please sign in')
  if (isSuperadmin(db)) {
    if (!db.clubs.some((club) => club.id === clubId)) throw new Error('Club not found')
    return { kind: 'platform', userId }
  }
  if (clubId !== activeClubId(db) || clubRoleFor(db, userId, clubId) !== 'admin') throw new Error(NOT_ALLOWED)
  return { kind: 'admin', userId }
}

function logIfPlatform(db: DemoDB, actor: Actor, action: string, clubId: string, details: Record<string, unknown>) {
  if (actor.kind === 'platform') audit(db, actor.userId, action, clubId, details)
}

/** A booking of a club the caller may manage; another club's looks missing. */
function managedBooking(db: DemoDB, bookingId: string): { booking: Booking; actor: Actor } {
  const booking = db.bookings.find((row) => row.id === bookingId)
  if (!booking?.club_id) throw new Error('Booking not found')
  try {
    return { booking, actor: actorFor(db, booking.club_id) }
  } catch (e) {
    if (e instanceof Error && e.message === NOT_ALLOWED) throw new Error('Booking not found')
    throw e
  }
}

function slotFor(db: DemoDB, clubId: string, courtId: string, date: string, startHour: number, hours: number, ignoreBookingId?: string) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Error('Pick at least 1 hour')
  if (!date || !Number.isInteger(startHour) || startHour < 0 || startHour > 23) throw new Error('Pick a date and a start time')
  if (startHour + hours > 24) throw new Error('A booking must end by midnight')
  const court = db.courts.find((row) => row.id === courtId && row.club_id === clubId)
  const venue = court ? db.venues.find((row) => row.id === court.venue_id && row.club_id === clubId && row.is_active) : undefined
  if (!court || !venue) throw new Error('That court is not at this club')
  if (court.status === 'maintenance') throw new Error('This court is out of service. Pick another court.')
  const { open, close } = venueHours(venue)
  if (startHour < open || startHour + hours > close) throw new Error('That time is outside this location\'s opening hours')
  const range = localRangeISO(date, startHour, hours)
  if (new Date(range.start_at).getTime() < Date.now() - 5 * 60000) throw new Error('That time has already passed. Pick a later time.')
  if (!isSlotFree(db, { courtId, start_at: range.start_at, end_at: range.end_at, ignoreBookingId })) throw new Error(TAKEN)
  return { court, venue, ...range }
}

function slotText(db: DemoDB, b: Booking) {
  const court = db.courts.find((row) => row.id === b.court_id)
  return `${court?.name ?? 'Court'}, ${fmtDateTime(b.start_at)}`
}

function notifyPlayer(db: DemoDB, b: Booking, title: string, body: string) {
  const userId = db.members.find((m) => m.id === b.member_id)?.user_id
  if (!userId || !b.club_id) return
  db.notifications.unshift({
    id: uid('n'), club_id: b.club_id, venue_id: b.venue_id ?? null, user_id: userId,
    title, body, read: false, created_at: todayISO(),
  })
}

function recordPaid(db: DemoDB, b: Booking, actor: Actor, note: string | null) {
  if (!b.club_id || b.amount <= 0) return
  const court = db.courts.find((row) => row.id === b.court_id)
  recordTransaction(db, {
    id: uid('tx'),
    club_id: b.club_id,
    venue_id: b.venue_id ?? null,
    member_id: b.member_id,
    amount: b.amount,
    service_fee: b.service_fee ?? 0,
    type: 'booking',
    description: `${court?.name ?? 'Court'} booking · marked paid by the club${note ? ` · ${note}` : ''}`,
    created_at: todayISO(),
    created_by: actor.userId,
  }, 'first')
}

function cleanNote(note: string | null | undefined) {
  const text = note?.trim() || null
  if (text && text.length > 120) throw new Error('Keep the note to 120 characters')
  return text
}

/** A demo session linked to the booking that has not started play yet (the demo books one on confirmation). */
function linkedSession(db: DemoDB, b: Booking) {
  return b.session_id ? db.sessions.find((row) => row.id === b.session_id) : undefined
}

function checkedIn(db: DemoDB, b: Booking) {
  const session = linkedSession(db, b)
  return Boolean(session && session.status !== 'scheduled' && session.status !== 'pending_payment' && session.status !== 'cancelled')
}

export const manageBookingOperations = {
  manageOptions(clubId: string): ManageCourtOption[] {
    const db = load()
    actorFor(db, clubId)
    return db.venues
      .filter((venue) => venue.club_id === clubId && venue.is_active)
      .flatMap((venue) => db.courts.filter((court) => court.club_id === clubId && court.venue_id === venue.id).map((court) => ({
        venue_id: venue.id, venue_name: venue.name, timezone: venue.timezone,
        open_hour: venueHours(venue).open, close_hour: venueHours(venue).close,
        court_id: court.id, court_name: court.name, court_status: court.status,
        hourly_rate: court.hourly_rate, member_rate: court.member_rate ?? null,
      })))
      .sort((a, b) => a.venue_name.localeCompare(b.venue_name) || a.court_name.localeCompare(b.court_name))
  },

  manageFindMembers(clubId: string, query: string): ManageMemberOption[] {
    const db = load()
    const actor = actorFor(db, clubId)
    const text = query.trim()
    if (text.length < 2 || text.length > 60) throw new Error('Type at least 2 letters of the name or the member code')
    logIfPlatform(db, actor, 'booking.member_search', clubId, { query_length: text.length })
    save(db)
    const lower = text.toLowerCase()
    return db.members
      .filter((m) => m.club_id === clubId && (m.full_name.toLowerCase().includes(lower) || m.member_code.toLowerCase().startsWith(lower)))
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .slice(0, 20)
      .map((m) => ({ member_id: m.id, full_name: m.full_name, member_code: m.member_code, status: m.status }))
  },

  manageBookings(clubId: string, venueId: string | null, from: string, days = 7): ManagedBooking[] {
    const db = load()
    const actor = actorFor(db, clubId)
    if (!from || days < 1 || days > 31) throw new Error('Pick a start day and 1 to 31 days')
    logIfPlatform(db, actor, 'booking.list', clubId, { from, days })
    save(db)
    const start = new Date(localRangeISO(from, 0, 1).start_at).getTime()
    const end = start + days * 86400000
    return db.bookings
      .filter((b) => b.club_id === clubId && (!venueId || b.venue_id === venueId))
      .filter((b) => { const at = new Date(b.start_at).getTime(); return at >= start && at < end })
      .sort((a, b) => a.start_at.localeCompare(b.start_at))
      .map((b) => {
        const court = db.courts.find((row) => row.id === b.court_id)
        const venue = db.venues.find((row) => row.id === b.venue_id)
        return {
          id: b.id, venue_id: b.venue_id ?? '', venue_name: venue?.name ?? 'Location',
          court_id: b.court_id, court_name: court?.name ?? 'Court',
          member_id: b.member_id, member_name: db.members.find((m) => m.id === b.member_id)?.full_name ?? null,
          start_at: b.start_at, end_at: b.end_at, hours: b.hours, amount: b.amount, service_fee: b.service_fee ?? 0,
          status: b.status, payment_reference: b.payment_reference ?? null, payment_submitted_at: b.payment_submitted_at ?? null,
          confirm_by: b.confirm_by ?? null, hold_expires_at: b.hold_expires_at ?? null,
          checked_in: checkedIn(db, b), created_at: b.created_at,
        }
      })
  },

  manageCreateBooking(input: ManualBookingInput): string {
    const db = load()
    const actor = actorFor(db, input.club_id)
    const note = cleanNote(input.note)
    const slot = slotFor(db, input.club_id, input.court_id, input.date, input.start_hour, input.hours)
    const member = db.members.find((m) => m.id === input.member_id && m.club_id === input.club_id)
    if (!member) throw new Error('Pick a member of this club')
    if (member.status === 'suspended') throw new Error('This member\'s account is on hold')
    const booking: Booking = {
      id: uid('bk'),
      club_id: input.club_id,
      venue_id: slot.venue.id,
      court_id: slot.court.id,
      member_id: member.id,
      start_at: slot.start_at,
      end_at: slot.end_at,
      hours: input.hours,
      amount: courtRateFor(slot.court, member) * input.hours,
      service_fee: 0,
      status: input.mark_paid ? 'confirmed' : 'pending_payment',
      hold_expires_at: null,
      created_at: todayISO(),
    }
    db.bookings.unshift(booking)
    if (input.mark_paid) recordPaid(db, booking, actor, note)
    notifyPlayer(db, booking, 'Booking made for you',
      `The club booked ${slotText(db, booking)} for you. ${input.mark_paid ? 'It is paid.' : 'Pay at the club.'}`)
    logIfPlatform(db, actor, 'booking.manual_create', input.club_id, { booking_id: booking.id, paid: input.mark_paid, hours: input.hours, amount: booking.amount })
    save(db)
    return booking.id
  },

  manageMarkPaid(bookingId: string, note: string | null) {
    const db = load()
    const { booking: b, actor } = managedBooking(db, bookingId)
    const clean = cleanNote(note)
    if (b.status !== 'pending_payment') throw new Error('Only a booking that is waiting for payment can be marked paid')
    if (b.hold_expires_at && !b.payment_submitted_at && new Date(b.hold_expires_at).getTime() <= Date.now()) {
      throw new Error('The player\'s time to pay ran out, so those hours were released. Make a new booking.')
    }
    b.status = 'confirmed'
    b.payment_ref = b.payment_reference ?? b.payment_ref ?? null
    recordPaid(db, b, actor, clean)
    notifyPlayer(db, b, 'Booking confirmed', `The club marked your booking paid. ${slotText(db, b)} is booked.`)
    logIfPlatform(db, actor, 'booking.mark_paid', b.club_id!, { booking_id: b.id, amount: b.amount })
    save(db)
  },

  manageMoveBooking(bookingId: string, courtId: string, date: string, startHour: number) {
    const db = load()
    const { booking: b, actor } = managedBooking(db, bookingId)
    if (b.status !== 'pending_payment' && b.status !== 'confirmed') throw new Error('Only a waiting or confirmed booking can be changed')
    if (checkedIn(db, b)) throw new Error('This booking is already checked in at the desk')
    if (b.status === 'pending_payment' && b.hold_expires_at && !b.payment_submitted_at) {
      throw new Error('The player is still paying for this booking. Change it once the payment is sent.')
    }
    const slot = slotFor(db, b.club_id!, courtId, date, startHour, b.hours, b.id)
    const from = slotText(db, b)
    b.venue_id = slot.venue.id
    b.court_id = slot.court.id
    b.start_at = slot.start_at
    b.end_at = slot.end_at
    const session = linkedSession(db, b)
    if (session) Object.assign(session, { venue_id: slot.venue.id, court_id: slot.court.id, start_at: slot.start_at, end_at: slot.end_at })
    notifyPlayer(db, b, 'Booking changed', `The club moved your booking from ${from} to ${slotText(db, b)}.`)
    logIfPlatform(db, actor, 'booking.move', b.club_id!, { booking_id: b.id, court_id: courtId, start_at: slot.start_at })
    save(db)
  },

  manageCancelBooking(bookingId: string, reason: string) {
    const db = load()
    const { booking: b, actor } = managedBooking(db, bookingId)
    const text = reason.trim()
    if (text.length < 3 || text.length > 200) throw new Error('Give a reason of 3 to 200 characters')
    if (b.status !== 'pending_payment' && b.status !== 'confirmed') throw new Error('Only a waiting or confirmed booking can be cancelled')
    if (checkedIn(db, b)) throw new Error('This booking is already checked in at the desk')
    const from = b.status
    b.status = 'cancelled'
    const session = linkedSession(db, b)
    if (session && session.status === 'scheduled') session.status = 'cancelled'
    notifyPlayer(db, b, 'Booking cancelled', `The club cancelled your booking for ${slotText(db, b)}. Reason: ${text}`)
    logIfPlatform(db, actor, 'booking.cancel', b.club_id!, { booking_id: b.id, from, reason: text })
    save(db)
  },
}
