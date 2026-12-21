import type { Booking } from '../types'
import { clubConfirmDeadline } from '../types'

/** When the club should have checked a sent payment, or null when the request has no time. */
export function paymentDeadline(booking: Pick<Booking, 'confirm_by' | 'payment_submitted_at' | 'start_at'>): number | null {
  if (booking.confirm_by) return new Date(booking.confirm_by).getTime()
  if (booking.payment_submitted_at) return clubConfirmDeadline(new Date(booking.payment_submitted_at).getTime(), booking.start_at)
  return null
}

/** Sorts sent payments so the one the club must answer first comes first. */
export function byPaymentDeadline(a: Booking, b: Booking) {
  return (paymentDeadline(a) ?? Number.MAX_SAFE_INTEGER) - (paymentDeadline(b) ?? Number.MAX_SAFE_INTEGER)
}
