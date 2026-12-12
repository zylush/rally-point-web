import { useEffect, useId, useState, type ReactNode, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { LoadingShapes, SkeletonBlock } from './Skeleton'
import { checkoutState, type Booking } from '../types'

/** How many past bookings open at a time. */
const PAST_STEP = 10

/** The longest wait before the list looks at the clock again. */
const CLOCK_MS = 30000

/**
 * The time now, for telling upcoming bookings from past ones. It wakes when the next booking ends
 * or the next hold runs out, and at least every CLOCK_MS.
 */
function useListClock(bookings: Booking[]) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const at = Date.now()
    const next = bookings
      .flatMap((b) => [b.end_at, b.hold_expires_at])
      .map((iso) => (iso ? new Date(iso).getTime() - at : Number.NaN))
      .filter((wait) => wait > 0)
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(CLOCK_MS, ...next) + 20)
    return () => window.clearTimeout(timer)
  }, [bookings, now])
  return now
}

const startOf = (b: Booking) => new Date(b.start_at).getTime()

/**
 * What needs the player first (a live hold to pay, a payment the club is checking, one whose status is
 * unknown), then games still to come, then everything else: played, cancelled or no longer held.
 * A booking is past once it has ENDED, so one being played now is still upcoming.
 */
function sortBookings(bookings: Booking[], unknownId: string | undefined, now: number) {
  const attention: Booking[] = []
  const upcoming: Booking[] = []
  const past: Booking[] = []
  for (const booking of bookings) {
    const state = checkoutState(booking, now)
    if (booking.id === unknownId || state === 'awaiting_confirmation' || (state === 'holding' && booking.hold_expires_at)) {
      attention.push(booking)
    } else if (state !== 'released' && new Date(booking.end_at).getTime() > now) {
      upcoming.push(booking)
    } else {
      past.push(booking)
    }
  }
  attention.sort((a, b) => startOf(a) - startOf(b))
  upcoming.sort((a, b) => startOf(a) - startOf(b))
  past.sort((a, b) => startOf(b) - startOf(a))
  return { attention, upcoming, past }
}

/**
 * Every booking the player has at the club on screen, at all its locations. `children` is for news
 * about them, such as a payment the club has just confirmed.
 */
export function MyBookings({
  bookings,
  loaded,
  failed,
  onRetry,
  clubName,
  severalClubs,
  unknownId,
  headingRef,
  renderRow,
  children,
}: {
  bookings: Booking[]
  /** The whole list has loaded at least once. */
  loaded: boolean
  /** The last try to load it did not work. */
  failed: boolean
  onRetry: () => Promise<void>
  clubName: string | null
  severalClubs: boolean
  unknownId?: string
  headingRef: Ref<HTMLHeadingElement>
  renderRow: (booking: Booking, group: 'attention' | 'upcoming' | 'past') => ReactNode
  children?: ReactNode
}) {
  const now = useListClock(bookings)
  const [pastShown, setPastShown] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const id = useId()
  const { attention, upcoming, past } = sortBookings(bookings, unknownId, now)
  const pastLeft = past.length - pastShown

  async function retry() {
    if (retrying) return
    setRetrying(true)
    try {
      await onRetry()
    } finally {
      setRetrying(false)
    }
  }

  return (
    <section className="card p-4" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="scroll-mt-28 text-title font-extrabold outline-none">
          My bookings
        </h2>
        <span className="text-body font-semibold text-muted">All bookings are non-refundable</span>
      </div>
      {clubName ? (
        <p className="mt-0.5 text-body text-muted">
          At {clubName}, every location.
          {severalClubs ? ' For your bookings at another club, switch club in your account menu.' : ''}
        </p>
      ) : null}

      {children}

      {failed ? (
        <div role="alert" className={`notice mt-3 ${loaded ? 'notice-warn' : 'notice-error'}`}>
          <p className="text-body font-semibold">
            {loaded
              ? 'We could not refresh this list, so it may be out of date.'
              : 'We could not load your bookings. Check your connection, then try again.'}
          </p>
          <button type="button" className="btn-secondary mt-2" aria-busy={retrying} onClick={() => void retry()}>
            {retrying ? 'Trying again…' : 'Try again'}
          </button>
        </div>
      ) : !loaded ? (
        <LoadingShapes label="Loading your bookings…">
          <div className="mt-3 space-y-2" aria-hidden>
            <SkeletonBlock className="h-24 rounded-xl!" />
          </div>
        </LoadingShapes>
      ) : null}

      {attention.length ? (
        <div className="mt-3">
          <h3 className="text-subtitle font-semibold text-ink">Needs attention</h3>
          {attention.map((booking) => renderRow(booking, 'attention'))}
        </div>
      ) : null}

      {upcoming.length ? (
        <div className="mt-3">
          <h3 className="text-subtitle font-semibold text-ink">Upcoming</h3>
          {upcoming.map((booking) => renderRow(booking, 'upcoming'))}
        </div>
      ) : loaded && !attention.length ? (
        <p className="mt-3 text-body text-ink">
          {past.length ? 'You have no upcoming bookings here.' : 'You have no bookings here yet.'}
        </p>
      ) : null}

      {past.length ? (
        <div className="mt-3 border-t border-line pt-1">
          <h3>
            <button
              type="button"
              aria-expanded={pastShown > 0}
              aria-controls={`${id}-past`}
              className="control-feedback flex min-h-12 w-full items-center justify-between gap-2 rounded-lg text-left text-subtitle font-semibold text-ink"
              onClick={() => setPastShown(pastShown > 0 ? 0 : PAST_STEP)}
            >
              Past bookings ({past.length})
              <ChevronDown size={20} className={pastShown > 0 ? 'rotate-180' : undefined} aria-hidden />
            </button>
          </h3>
          <div id={`${id}-past`} hidden={pastShown === 0}>
            {past.slice(0, pastShown).map((booking) => renderRow(booking, 'past'))}
            {pastShown > 0 && pastLeft > 0 ? (
              <button type="button" className="btn-secondary mt-2 max-sm:w-full" onClick={() => setPastShown(pastShown + PAST_STEP)}>
                Show {Math.min(PAST_STEP, pastLeft)} more ({pastLeft} left)
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}
