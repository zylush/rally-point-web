import { useEffect, useState } from 'react'
import { EventPaymentConfirmations } from '../components/EventPaymentConfirmations'
import { ManageBookings } from '../components/ManageBookings'
import { MembershipRequests } from '../components/MembershipRequests'
import { PaymentConfirmations } from '../components/PaymentConfirmations'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { getActiveClubId } from '../lib/clubContext'
import type { Booking, Role, Venue } from '../types'
import { bookingFeeBreakdown, formatBookingAddonLabel, checkoutState, fmtDateTime, fmtTime, peso } from '../types'

type DeskRole = 'staff' | 'admin'
type VenueSelection = { role: DeskRole; venues: Venue[]; venueId: string; requestId: number }
type BookingResult = { role: DeskRole; venueId: string; requestId: number; rows: Booking[]; error: string | null }

/** Shaped like the booking list: rows with court and member, time and amount. */
function BookingsLoading() {
  return (
    <LoadingShapes label="Loading bookings…">
      <div aria-hidden>
        {[0, 1, 2, 3].map((key) => (
          <div key={key} className="list-row items-start! gap-4">
            <div className="min-w-0 flex-1">
              <SkeletonLine size="subtitle" className="w-3/5" />
              <SkeletonLine className="w-4/5" />
              <SkeletonLine className="w-2/5" />
            </div>
            <SkeletonLine size="subtitle" className="w-20" />
          </div>
        ))}
      </div>
    </LoadingShapes>
  )
}

/** A booking's state in the desk's words. */
function deskStatusWord(b: Booking) {
  if (b.status === 'pending_payment') {
    const state = checkoutState(b)
    if (state === 'awaiting_confirmation') return 'Online payment sent: check it above'
    if (state === 'released') return 'Time to pay ran out'
    return b.hold_expires_at ? 'Held while the player pays' : 'Unpaid'
  }
  // Paid online by the player; which app they used is not known. Desk bookings have no method.
  if (b.status === 'confirmed') return b.payment_method ? 'Booked · online payment' : 'Booked'
  if (b.status === 'no_show') return 'No show'
  return b.status.charAt(0).toUpperCase() + b.status.slice(1)
}

export function BookingsDesk({ role }: { role: 'staff' | 'admin' }) {
  const { user } = useAuth()
  const [selection, setSelection] = useState<VenueSelection | null>(null)
  const [venueError, setVenueError] = useState<{ role: DeskRole; message: string } | null>(null)
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null)
  const currentSelection = selection?.role === role ? selection : null
  const venueId = currentSelection?.venueId ?? ''
  const requestId = currentSelection?.requestId ?? -1
  const currentResult = bookingResult?.role === role && bookingResult.venueId === venueId && bookingResult.requestId === requestId
    ? bookingResult : null
  const error = (venueError?.role === role ? venueError.message : null) ?? currentResult?.error
  const loading = !error && (!currentSelection || (venueId !== '' && !currentResult))
  const rows = currentResult?.rows ?? []
  const clubId = getActiveClubId()
  const venueName = currentSelection?.venues.find((venue) => venue.id === venueId)?.name
  const historyTitle = `Booking history${venueName ? ` · ${venueName}` : ''}`

  useEffect(() => {
    let active = true
    setSelection(null)
    setVenueError(null)
    setBookingResult(null)
    void (async () => {
      try {
        const venues = await api.listVenues(undefined, role)
        if (active) setSelection({ role, venues, venueId: venues[0]?.id ?? '', requestId: 0 })
      } catch (e) {
        if (active) setVenueError({ role, message: e instanceof Error ? e.message : 'Could not load bookings' })
      }
    })()
    return () => { active = false }
  }, [role])

  useEffect(() => {
    if (!venueId) return
    let active = true
    void (async () => {
      try {
        const rows = await api.listBookings(venueId)
        if (active) setBookingResult({ role, venueId, requestId, rows, error: null })
      } catch (e) {
        if (active) setBookingResult({ role, venueId, requestId, rows: [], error: e instanceof Error ? e.message : 'Could not load bookings' })
      }
    })()
    return () => { active = false }
  }, [role, venueId, requestId])

  const history = loading ? (
    <BookingsLoading />
  ) : rows.length === 0 ? (
    <p className="py-2 text-sm text-slate-600">No online bookings yet.</p>
  ) : (
    <ul>
      {rows.map((b) => {
        const fees = bookingFeeBreakdown(b)
        const reference = b.payment_reference ?? b.payment_ref
        return (
        <li key={b.id} className="list-row items-start! gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-subtitle font-semibold text-ink wrap-anywhere">
              {b.member?.full_name ?? 'Member'} · {b.court?.name ?? 'Court'}
            </p>
            <p className="text-body text-muted">
              {fmtDateTime(b.start_at)} – {fmtTime(b.end_at)} · {b.hours}{'\u00a0'}{b.hours === 1 ? 'hour' : 'hours'}
            </p>
            <p className={`text-body font-semibold ${b.status === 'confirmed' ? 'text-brand-800' : 'text-slate-700'}`}>{deskStatusWord(b)}</p>
            {reference ? (
              <p className="text-body text-muted">Ref <span className="font-semibold tabular-nums text-ink wrap-anywhere">{reference}</span></p>
            ) : null}
            {fees.addons.length > 0 || fees.serviceFee > 0 ? (
              <p className="text-body text-muted">
                Court {peso(fees.courtFee)}
                {fees.addons.map((item) => ` · ${formatBookingAddonLabel(item)} ${peso(item.line_total)}`).join('')}
                {fees.serviceFee > 0 ? ` · Platform fee ${peso(fees.serviceFee)}` : ''}
              </p>
            ) : null}
          </div>
          <p className="shrink-0 text-subtitle font-bold tabular-nums whitespace-nowrap">{peso(b.amount)}</p>
        </li>
        )
      })}
    </ul>
  )

  return (
    <AppShell role={role as Role}>
      <AppHeader
        title="Online bookings"
        subtitle="Confirm online payments and memberships, and see player bookings"
        right={<SignOutButton />}
      />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        {currentSelection && currentSelection.venues.length > 1 ? (
          <section className="enter-rise card p-3">
            <label className="label" htmlFor="bookings-venue">Venue</label>
            <select id="bookings-venue" className="input sm:max-w-[400px]" value={venueId} onChange={(event) => {
              const nextVenueId = event.target.value
              setSelection((current) => current?.role === role && current.venues.some((venue) => venue.id === nextVenueId)
                ? { ...current, venueId: nextVenueId, requestId: current.requestId + 1 } : current)
            }}>
              {currentSelection.venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
            </select>
          </section>
        ) : null}
        {/* A decided payment changes its booking's status, so the list below reloads. */}
        {currentSelection && venueId ? (
          <PaymentConfirmations
            key={`${role}:${venueId}`}
            venueId={venueId}
            onDecided={() => setSelection((current) => current?.role === role ? { ...current, requestId: current.requestId + 1 } : current)}
          />
        ) : null}
        {currentSelection && venueId ? (
          <EventPaymentConfirmations
            key={`events:${role}:${venueId}`}
            venueId={venueId}
          />
        ) : null}
        {/* Club-wide, not per venue: players ask the club for a membership, and the desk approves once they have paid. */}
        <MembershipRequests staffId={user?.id} />
        {/* Admins only: phone bookings, mark paid, change and cancel (the database checks the role). */}
        {role === 'admin' && clubId ? <ManageBookings clubId={clubId} mode="admin" reloadKey={requestId} /> : null}
        {error ? (
          <section role="alert" className="enter-rise card p-4 text-sm text-red-700">{error}</section>
        ) : role === 'admin' ? (
          // Closed at first: admins work from "Manage bookings" above, which lists the same bookings.
          <details className="enter-rise card px-4">
            <summary className="disclosure-summary"><h2 className="text-subtitle font-extrabold">{historyTitle}</h2></summary>
            {history}
          </details>
        ) : (
          <section className="enter-rise card px-4 py-3" aria-labelledby="booking-history-title">
            <h2 id="booking-history-title" className="text-title font-extrabold">{historyTitle}</h2>
            {history}
          </section>
        )}
      </main>
    </AppShell>
  )
}

export function StaffBookings() {
  return <BookingsDesk role="staff" />
}

export function AdminBookings() {
  return <BookingsDesk role="admin" />
}
