import { hasActiveMembership, ymdLocal, type Court, type Member } from '../types'

/** The hourly rate a desk rental charges: the same rule as the database's create_desk_rental. */
export function deskRentalRate(court: Court, member?: Member) {
  // hasActiveMembership reads local date fields. Use the Philippine calendar day.
  const today = new Date(`${ymdLocal(new Date())}T12:00:00`)
  if (court.member_rate != null && hasActiveMembership(member, today)) {
    return { rate: court.member_rate, memberRate: true }
  }
  return { rate: court.hourly_rate, memberRate: false }
}
