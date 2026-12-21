import { demoStore } from './demoStore'
import { isDemoMode, supabase } from './supabase'
import type { ManageCourtOption, ManagedBooking, ManageMemberOption, ManualBookingInput } from '../types'

/*
 * Club admins (their own club) and the Brinely superadmin (any club, every call audited) manage
 * bookings: phone bookings marked paid, mark paid, move and cancel
 * (20261211100000_club_confirm_72h_admin_bookings.sql). Every rule is checked in the database;
 * the demo branch mirrors it (src/lib/demo/manageBookings.ts).
 */

const UNAVAILABLE = 'Booking management is not available yet. Please try again later.'

/** A plain Error with the database's own words (they are written for people). */
export function manageError(error: unknown): Error {
  if (error instanceof Error) return error
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  const text = typeof message === 'string' ? message.trim() : ''
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(text)) {
    return Object.assign(new Error(UNAVAILABLE), { code })
  }
  if (/failed to fetch|networkerror|load failed/i.test(text)) {
    return new Error('Could not reach bRineLy. Check your connection and try again.')
  }
  return Object.assign(new Error(text || 'Something went wrong. Please try again.'), typeof code === 'string' ? { code } : {})
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase!.rpc(fn, args)
  if (error) throw manageError(error)
  return data as T
}

const num = (value: unknown) => Number(value ?? 0)

export const bookingManageApi = {
  async options(clubId: string): Promise<ManageCourtOption[]> {
    if (isDemoMode) return demoStore.manageOptions(clubId)
    const rows = (await call<ManageCourtOption[]>('club_manage_options', { p_club_id: clubId })) ?? []
    return rows.map((row) => ({
      ...row,
      hourly_rate: num(row.hourly_rate),
      member_rate: row.member_rate == null ? null : num(row.member_rate),
      open_hour: num(row.open_hour),
      close_hour: num(row.close_hour),
    }))
  },

  async findMembers(clubId: string, query: string): Promise<ManageMemberOption[]> {
    if (isDemoMode) return demoStore.manageFindMembers(clubId, query)
    return (await call<ManageMemberOption[]>('club_manage_find_members', { p_club_id: clubId, p_query: query })) ?? []
  },

  /** The club's bookings starting on `from` (YYYY-MM-DD, Philippine time) for `days` days. */
  async bookings(clubId: string, venueId: string | null, from: string, days = 7): Promise<ManagedBooking[]> {
    if (isDemoMode) return demoStore.manageBookings(clubId, venueId, from, days)
    const rows = (await call<ManagedBooking[]>('club_manage_bookings', {
      p_club_id: clubId, p_venue_id: venueId, p_from: from, p_days: days,
    })) ?? []
    return rows.map((row) => ({ ...row, amount: num(row.amount), service_fee: num(row.service_fee), hours: num(row.hours), checked_in: Boolean(row.checked_in) }))
  },

  /** A booking for a customer who called in; returns the new booking's id. */
  async create(input: ManualBookingInput): Promise<string> {
    if (isDemoMode) return demoStore.manageCreateBooking(input)
    return call<string>('club_manage_create_booking', {
      p_club_id: input.club_id,
      p_court_id: input.court_id,
      p_member_id: input.member_id,
      p_date: input.date,
      p_start_hour: input.start_hour,
      p_hours: input.hours,
      p_mark_paid: input.mark_paid,
      p_note: input.note?.trim() || null,
    })
  },

  async markPaid(bookingId: string, note?: string | null): Promise<void> {
    if (isDemoMode) return demoStore.manageMarkPaid(bookingId, note ?? null)
    await call('club_manage_mark_paid', { p_booking_id: bookingId, p_note: note?.trim() || null })
  },

  /** Moves a booking to another court, day or start time; the length and price stay. */
  async move(bookingId: string, courtId: string, date: string, startHour: number): Promise<void> {
    if (isDemoMode) return demoStore.manageMoveBooking(bookingId, courtId, date, startHour)
    await call('club_manage_move_booking', { p_booking_id: bookingId, p_court_id: courtId, p_date: date, p_start_hour: startHour })
  },

  async cancel(bookingId: string, reason: string): Promise<void> {
    if (isDemoMode) return demoStore.manageCancelBooking(bookingId, reason)
    await call('club_manage_cancel_booking', { p_booking_id: bookingId, p_reason: reason })
  },
}
