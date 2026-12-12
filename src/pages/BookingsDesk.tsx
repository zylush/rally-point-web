import { useEffect, useState } from 'react'
import { ManageBookings } from '../components/ManageBookings'
import { MembershipRequests } from '../components/MembershipRequests'
import { PaymentConfirmations } from '../components/PaymentConfirmations'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { isDemoMode } from '../lib/supabase'
import { getActiveClubId } from '../lib/clubContext'
import type { Booking, Role, Venue } from '../types'
import { bookingFeeBreakdown, checkoutState, fmtDateTime, fmtTime, peso } from '../types'

type DeskRole = 'staff' | 'admin'
type VenueSelection = { role: DeskRole; venues: Venue[]; venueId: string; requestId: number }
type BookingResult = { role: DeskRole; venueId: string; requestId: number; rows: Booking[]; error: string | null }

/** Shaped like the booking list: rows with court and member, time and amount. */
function BookingsLoading() {
  return (
    <LoadingShapes label="Loading bookings…">
      <div aria-hidden>
        {[0, 1, 2, 3].map((key) => (
          <div key={key} className="list-row px-2">
            <div className="min-w-0 flex-1">
              <div className="flex h-5 w-3/5 items-center"><div className="skeleton h-3.5 w-full" /></div>
              <SkeletonLine size="caption" className="w-4/5" />
            </div>
            <div className="flex h-5 w-20 items-center"><div className="skeleton h-3.5 w-full" /></div>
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
  if (b.status === 'confirmed') return 'Booked'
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
    <div>
      {rows.map((b) => {
        const fees = bookingFeeBreakdown(b)
        return (
        <div key={b.id} className="list-row px-2">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-sm truncate">
              {b.court?.name ?? 'Court'} · {b.member?.full_name ?? 'Member'}
            </p>
            <p className="text-xs text-slate-400">
              {fmtDateTime(b.start_at)} – {fmtTime(b.end_at)} ·{' '}
              <span className={b.status === 'confirmed' ? 'font-semibold text-brand-800' : undefined}>
                {b.status === 'confirmed'
                  ? `Booked · ${b.hours} ${b.hours === 1 ? 'hour' : 'hours'} (no refund)`
                  : `${deskStatusWord(b)} · ${b.hours}h`}
              </span>
              {b.payment_method ? ` · ${b.payment_method}` : ''}
            </p>
            {fees.serviceFee > 0 ? (
              <p className="mt-0.5 text-caption tabular-nums text-slate-600">
                Club receives {peso(fees.courtFee)} · Service fee {peso(fees.serviceFee)}
              </p>
            ) : null}
            {b.payment_ref ? (
              <p className="text-[10px] font-mono text-slate-400 mt-0.5">{b.payment_ref}</p>
            ) : null}
          </div>
          <p className="font-bold text-sm whitespace-nowrap">{peso(b.amount)}{!isDemoMode ? ' recorded' : ''}</p>
        </div>
        )
      })}
    </div>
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
