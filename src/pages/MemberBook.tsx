import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Copy,
  ExternalLink,
  Hourglass,
  Loader2,
  Lock,
  MailCheck,
  MapPin,
  RefreshCw,
  Timer,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { BookingSteps, type BookingStep } from '../components/BookingSteps'
import { MyBookings } from '../components/MyBookings'
import { Photo } from '../components/Photo'
import { PublicFrame } from '../components/PublicFrame'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { homeFor } from '../lib/roleHome'
import { directionsUrl, placeLine } from '../lib/maps'
import LoginPage from './LoginPage'
import { addonPriceLabel } from '../lib/clubProfile'
import type {
  AddonUnit,
  Booking,
  BookingAddonItem,
  BookingAddonSelection,
  CheckoutPaymentMethod,
  ClubAddonAvailability,
  CourtDayAvailability,
  CourtType,
  Member,
  Profile,
  TimeSlot,
  Venue,
} from '../types'
import {
  addonLineTotal,
  APP_TIME_ZONE,
  BOOKING_HOLD_MINUTES,
  bookingFeeBreakdown,
  formatBookingAddonLabel,
  CLUB_CLOSE_HOUR,
  CLUB_OPEN_HOUR,
  clubConfirmDeadline,
  CONFIRM_PAYMENT_HOURS,
  timeLeftLabel,
  DEFAULT_BOOKING_FEE,
  appHour,
  checkoutState,
  courtRateFor,
  courtTypeLabel,
  fmtDate,
  fmtDateTime,
  fmtTime,
  hasActiveMembership,
  hourLabel,
  peso,
  quoteBookingFees,
  ymdLocal,
} from '../types'

const COURT_TYPE_CHOICES: { value: '' | CourtType; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'indoor', label: 'Indoor' },
  { value: 'outdoor', label: 'Outdoor' },
]

/**
 * Only the courts of one type; every court for no type, or when no court here has a type
 * (the choice is hidden then).
 */
function courtsOfType(rows: CourtDayAvailability[], type: '' | CourtType) {
  if (!type || !rows.some((row) => row.court.court_type)) return rows
  return rows.filter((row) => row.court.court_type === type)
}

/**
 * A visitor's pick, kept in this browser tab while they sign in. Signing in can reload this
 * screen (the app switches to the club), so the pick is read back from here afterwards.
 */
const BOOKING_INTENT_KEY = 'brinely_booking_intent'

interface SavedAddonChoice {
  addonId: string
  quantity: number
  expectedPrice: number
  name: string
  unit: AddonUnit
}

interface BookingIntent {
  clubSlug: string
  venueId: string
  courtId: string | null
  dateYmd: string
  startHour: number
  hours: number
  autoCheckout: boolean
  addons?: SavedAddonChoice[]
}

function readBookingIntent(slug?: string): BookingIntent | null {
  if (!slug) return null
  try {
    const raw = sessionStorage.getItem(BOOKING_INTENT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<BookingIntent> | null
    if (!parsed || parsed.clubSlug !== slug) return null
    if (typeof parsed.dateYmd !== 'string' || typeof parsed.startHour !== 'number' || typeof parsed.hours !== 'number') return null
    return parsed as BookingIntent
  } catch {
    return null
  }
}

function saveBookingIntent(intent: BookingIntent) {
  try {
    sessionStorage.setItem(BOOKING_INTENT_KEY, JSON.stringify(intent))
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

function clearBookingIntent() {
  try {
    sessionStorage.removeItem(BOOKING_INTENT_KEY)
  } catch {
    // Ignore storage errors.
  }
}

/** Staff, admins of other clubs' desks and platform superadmins cannot book online. */
const NOT_A_PLAYER = 'Only player accounts can book courts online. Please sign in with a player account.'

/** The width (Tailwind's `lg`) from which the booking summary sits beside the times. */
const WIDE_QUERY = '(min-width: 1024px)'

function subscribeWide(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined
  const query = window.matchMedia(WIDE_QUERY)
  query.addEventListener?.('change', onChange)
  return () => query.removeEventListener?.('change', onChange)
}

/**
 * Whether the screen is wide enough for the summary column. Without matchMedia (old browsers,
 * tests) the summary column holds the Continue button, as it always did.
 */
function useWideScreen() {
  return useSyncExternalStore(
    subscribeWide,
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY).matches : true),
    () => true,
  )
}

/**
 * The height of the app's bottom menu (0 where it is hidden, on wider screens or for visitors),
 * so the phone's Continue bar can sit just above it.
 */
function useBottomNavHeight(enabled: boolean) {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const nav = document.querySelector<HTMLElement>('.bottom-nav')
    if (!nav) return
    const measure = () => setHeight(nav.offsetHeight)
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(nav)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [enabled])
  return enabled ? height : 0
}

/** "6:00–7:00 AM", or "11:00 AM–1:00 PM" when the hours cross noon, from two times like "6:00 AM". */
function compactRange(start: string, end: string) {
  // Some browsers put a narrow space before AM and PM.
  const [startTime, startHalf] = start.split(/\s/)
  const [endTime, endHalf] = end.split(/\s/)
  return startHalf === endHalf ? `${startTime}–${endTime} ${endHalf}` : `${startTime} ${startHalf}–${endTime} ${endHalf}`
}

/** The parts of the day the time grid is grouped by, by start hour. */
const DAY_PARTS = [
  { id: 'early', name: 'Early morning', range: '12–4 AM', from: 0, to: 5 },
  { id: 'morning', name: 'Morning', range: '5–11 AM', from: 5, to: 12 },
  { id: 'afternoon', name: 'Afternoon', range: '12–4 PM', from: 12, to: 17 },
  { id: 'evening', name: 'Evening', range: '5–8 PM', from: 17, to: 21 },
  { id: 'night', name: 'Late night', range: '9–11 PM', from: 21, to: 24 },
] as const

type Step = 'pick' | 'pay' | 'verify' | 'waiting' | 'done'

/** How often checkout checks the payment or asks whether the club has decided. */
const PAYMENT_CHECK_MS = 15000

/** How often the times on screen are read again while a player is choosing. */
const TIMES_REFRESH_MS = 30000

/** A payment reference (GCash, Maya or another app), once the spaces the app shows in it are taken out. */
const REFERENCE_PATTERN = /^[A-Za-z0-9]{6,30}$/

/** The club refused the reference itself (its format), so nothing was sent. */
const REFERENCE_REFUSED = /6 to 30 letters/i

const HOLD_RAN_OUT = `Your ${BOOKING_HOLD_MINUTES} minutes to pay ran out, so those hours were released. Pick a time again.`

/** A message above the times, and whether it should point to the player's notifications. */
type Notice = { text: string; notifications?: boolean }

/** What the club decided about a payment this screen saw waiting. */
type Decision = Notice & { bookingId: string; booked: boolean }

/** The club turned a payment down. Its reason is in the player's notifications; the notice does not guess it. */
function rejectedText(reference: string | null | undefined) {
  return `The club did not confirm your payment${reference ? ` with reference ${reference}` : ''}, so those hours were released. ` +
    'Check your notifications for the club’s reason. If you did pay, show your payment receipt at the desk.'
}

/** A newer copy of a booking, keeping the court it was shown with. */
function withLatest(shown: Booking, latest: Booking): Booking {
  return { ...shown, ...latest, court: latest.court ?? shown.court }
}

function cleanReference(raw: string) {
  return raw.replace(/\s+/g, '')
}

/** What is wrong with a typed reference number, in plain words, or null when it looks right. */
function referenceProblem(reference: string, app: string, named: boolean) {
  if (!reference) return `Type the reference number ${app} showed you after you paid.`
  if (!REFERENCE_PATTERN.test(reference)) {
    return `That does not look like ${named ? `a ${app} reference number` : 'a payment reference number'}. It should be 6 to 30 letters or numbers, with no other symbols.`
  }
  return null
}

/** When the club should have checked a sent payment. */
function confirmDeadline(booking: Booking) {
  if (booking.confirm_by) return new Date(booking.confirm_by).getTime()
  const sentAt = booking.payment_submitted_at ? new Date(booking.payment_submitted_at).getTime() : Date.now()
  return clubConfirmDeadline(sentAt, booking.start_at)
}

/** The status word a player sees for one of their bookings. */
function bookingStatusWord(booking: Booking) {
  if (booking.status === 'pending_payment') {
    const state = checkoutState(booking)
    if (state === 'awaiting_confirmation') return 'Waiting for the club to confirm'
    return state === 'released' ? 'Time to pay ran out' : 'Waiting for payment'
  }
  if (booking.status === 'confirmed') return 'Booked'
  const word = booking.status.replace('_', ' ')
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/** "2:00–4:00 PM" for a booking's hours. */
function timeRange(booking: Pick<Booking, 'start_at' | 'end_at'>) {
  return compactRange(fmtTime(booking.start_at), fmtTime(booking.end_at))
}

function hoursWord(hours: number) {
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

/** Itemized court booking fee, service fee (when non-zero), and highlighted total. */
function FeeBreakdownList({
  courtFee,
  addons = [],
  serviceFee,
  total,
  courtDetail,
  totalLabel,
  totalClassName = 'text-subtitle font-extrabold text-ok',
}: {
  courtFee: number
  addons?: BookingAddonItem[]
  serviceFee: number
  total: number
  courtDetail?: string
  totalLabel: string
  totalClassName?: string
}) {
  const showLines = serviceFee > 0 || addons.length > 0
  return (
    <dl className="space-y-1.5 text-body">
      {showLines ? (
        <>
          <div className="flex justify-between gap-3">
            <dt className="min-w-0 text-muted">
              Court booking fee{courtDetail ? ` (${courtDetail})` : ''}
            </dt>
            <dd className="shrink-0 text-right font-semibold whitespace-nowrap tabular-nums text-ink">{peso(courtFee)}</dd>
          </div>
          {addons.map((item, idx) => (
            <div key={item.id ?? `${item.addon_id ?? item.name}-${idx}`} className="flex justify-between gap-3">
              <dt className="min-w-0 text-muted">{formatBookingAddonLabel(item)}</dt>
              <dd className="shrink-0 text-right font-semibold whitespace-nowrap tabular-nums text-ink">{peso(item.line_total)}</dd>
            </div>
          ))}
          {serviceFee > 0 ? (
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Platform fee</dt>
              <dd className="shrink-0 text-right font-semibold whitespace-nowrap tabular-nums text-ink">{peso(serviceFee)}</dd>
            </div>
          ) : null}
        </>
      ) : null}
      {/* A large total drops to its own line rather than breaking. */}
      <div className={`flex flex-wrap items-baseline justify-between gap-x-3 ${showLines ? 'border-t border-line pt-2' : ''}`}>
        <dt className="font-semibold text-ink">{totalLabel}</dt>
        <dd className={`ml-auto text-right whitespace-nowrap tabular-nums ${totalClassName}`}>{peso(total)}</dd>
      </div>
    </dl>
  )
}

/** The time now, updated every second, for the countdowns. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [])
  return now
}

function minutesAndSeconds(ms: number) {
  const wholeSeconds = Math.ceil(ms / 1000)
  return { minutes: Math.floor(wholeSeconds / 60), seconds: wholeSeconds % 60 }
}

type SlotLook = { word: string; Icon: LucideIcon | null; tone: string; pickable: boolean }

/** An hour that is the player's own: paid and booked, or held while they pay or the club checks. */
type OwnHour = 'booked' | 'held' | 'unknown'

const MUTED_TONE = 'border-line bg-canvas text-muted'

/**
 * What one hour of the time grid says. Every hour of a paid or held booking reads
 * "Booked", so a 2-hour booking shows as two booked hours. The player's own hours say so.
 */
function slotLook(slot: TimeSlot, opts: { selected: boolean; freeHours: number; wanted: number; own: OwnHour | null }): SlotLook {
  if (opts.own === 'unknown') return { word: 'Unavailable', Icon: Ban, tone: MUTED_TONE, pickable: false }
  if (opts.own === 'booked') return { word: 'Booked · yours', Icon: CheckCircle2, tone: 'border-brand-700 bg-brand-100 text-brand-900', pickable: false }
  if (opts.own === 'held') return { word: 'Held for you', Icon: Hourglass, tone: 'border-amber-300 bg-amber-50 text-amber-950', pickable: false }
  if (slot.blocked === 'booked') return { word: 'Booked', Icon: Lock, tone: MUTED_TONE, pickable: false }
  if (slot.blocked === 'passed') return { word: 'Passed', Icon: Clock, tone: MUTED_TONE, pickable: false }
  if (slot.blocked === 'out_of_service') return { word: 'Out of service', Icon: Wrench, tone: MUTED_TONE, pickable: false }
  if (!slot.available) return { word: 'Unavailable', Icon: Ban, tone: MUTED_TONE, pickable: false }
  const pickable = opts.freeHours >= opts.wanted
  // The picked hours are solid navy with the sky "picked" bar, and still say "Selected" in words.
  if (opts.selected) return { word: 'Selected', Icon: Check, tone: 'picked-mark border-brand-900 bg-brand-900 text-white', pickable }
  // Free, but the next hours are taken or the day ends before the chosen length.
  if (!pickable) return { word: `Only ${opts.freeHours}h free`, Icon: null, tone: 'border-line bg-white text-muted', pickable }
  // A free hour shows only its time: a white button with a firm border reads as "tap me".
  return { word: '', Icon: null, tone: 'border-field bg-white text-ink', pickable }
}

/** How long the player has left to pay before the held hours are released; the steps below explain the hold. */
function HoldCountdown({ endsAt }: { endsAt: number }) {
  const now = useNow()
  const left = Math.max(0, endsAt - now)
  const { minutes, seconds } = minutesAndSeconds(left)
  const share = Math.min(1, left / (BOOKING_HOLD_MINUTES * 60000))
  const urgent = left <= 2 * 60000
  // Screen readers hear the time left at 5 minutes and at 1 minute, not every second.
  const minutesLeft = Math.ceil(left / 60000)
  const spoken = minutesLeft === 5 || minutesLeft === 1 ? `${minutesLeft} ${minutesLeft === 1 ? 'minute' : 'minutes'} left to pay` : ''
  return (
    <div className={`rounded-xl border px-3 pt-2 pb-3 ${urgent ? 'border-rose-300 bg-rose-50 text-rose-900' : 'border-brand-200 bg-brand-50 text-brand-900'}`}>
      <div className="flex items-center justify-between gap-3">
        <p className="inline-flex items-center gap-2 text-body font-bold">
          <Timer size={18} aria-hidden /> Time left to pay
        </p>
        <p role="timer" aria-label={`${minutes} min ${seconds} sec left to pay`} className="text-heading-3 font-extrabold tabular-nums">
          {minutes}:{String(seconds).padStart(2, '0')}
        </p>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white" aria-hidden>
        <div className={`h-full rounded-full ${urgent ? 'bg-rose-600' : 'bg-brand-700'}`} style={{ width: `${share * 100}%` }} />
      </div>
      <p className="sr-only" aria-live="polite">{spoken}</p>
    </div>
  )
}

/**
 * How long the club has left to check a sent payment. Once that time is up the hours
 * still stay held: the player may already have paid, and there are no refunds.
 */
function ConfirmCountdown({ endsAt }: { endsAt: number }) {
  const now = useNow()
  const left = Math.max(0, endsAt - now)
  if (left === 0) {
    return (
      <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950">
        <p className="font-extrabold">The club is taking longer than usual.</p>
        <p className="mt-1 text-sm">
          Your hours stay held for you, so you do not need to pay again. We keep checking and will show the answer here.
        </p>
      </div>
    )
  }
  const { minutes, seconds } = minutesAndSeconds(left)
  // Up to 72 hours: an hour or more reads as days, hours and minutes; the last hour counts down.
  const long = left >= 3600000
  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50 p-3 text-brand-900">
      {/* Narrow screens put the time under its label, so neither breaks up. */}
      <div className="sm:flex sm:items-center sm:justify-between sm:gap-3">
        <p className="inline-flex items-center gap-2 text-body font-bold">
          <Hourglass size={18} aria-hidden /> Club checks within
        </p>
        {long ? (
          <p role="timer" aria-label={`${timeLeftLabel(left)} left for the club to confirm`} className="text-heading-3 font-extrabold tabular-nums">
            {timeLeftLabel(left)}
          </p>
        ) : (
          <p role="timer" aria-label={`${minutes} min ${seconds} sec left for the club to confirm`} className="text-heading-3 font-extrabold tabular-nums">
            {minutes}:{String(seconds).padStart(2, '0')}
          </p>
        )}
      </div>
      <p className="mt-1 text-body">
        The club has up to {CONFIRM_PAYMENT_HOURS} hours, and never past your court time, to check your payment. Your hours stay held while you wait.
      </p>
    </div>
  )
}

/**
 * One way to pay the club: its QR code, account name and number. A QR picture that does not
 * load says what to do instead: send the amount to the number, or ask the desk for it.
 */
function PayMethodCard({ method, amount }: { method: CheckoutPaymentMethod; amount: number }) {
  const [qrFailed, setQrFailed] = useState<string | null>(null)
  const qrBroken = Boolean(method.qr_url) && qrFailed === method.qr_url
  // Copying the number saves typing it into the payment app; "Copied" shows for a few seconds.
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copyState !== 'copied') return
    const timer = window.setTimeout(() => setCopyState('idle'), 4000)
    return () => window.clearTimeout(timer)
  }, [copyState])

  async function copyNumber(number: string) {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('No clipboard')
      // Payment apps want the digits only.
      await navigator.clipboard.writeText(number.replace(/\s+/g, ''))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <div className="rounded-xl border-2 border-line p-3 sm:flex sm:items-start sm:gap-x-6">
      <div className="min-w-0 space-y-2 sm:flex-1">
        <p className="text-title font-extrabold text-ink">{method.label}</p>
        {qrBroken ? (
          <p className="notice notice-warn text-body font-semibold">
            {method.account_number
              ? `The QR code did not load. Send ${peso(amount)} to the number below.`
              : `The QR code did not load. Ask the desk for the club's ${method.label} number.`}
          </p>
        ) : null}
        {method.account_name || method.account_number ? (
          <dl className="space-y-2">
            {method.account_name ? (
              <div>
                <dt className="text-body text-muted">Account name</dt>
                <dd className="text-subtitle font-bold break-words text-ink">{method.account_name}</dd>
              </div>
            ) : null}
            {method.account_number ? (
              <div>
                <dt className="text-body text-muted">Number to send to</dt>
                <dd className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="text-heading-2 font-bold tabular-nums tracking-wide text-ink">{method.account_number}</span>
                  <button
                    type="button"
                    className="btn-secondary gap-2"
                    aria-label={copyState === 'copied' ? undefined : 'Copy number'}
                    onClick={() => void copyNumber(method.account_number ?? '')}
                  >
                    {copyState === 'copied' ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
                    {copyState === 'copied' ? 'Copied' : 'Copy'}
                  </button>
                  <span role="status" className={copyState === 'failed' ? 'basis-full text-body font-semibold text-red-700' : 'sr-only'}>
                    {copyState === 'copied'
                      ? 'Number copied.'
                      : copyState === 'failed'
                        ? 'Copying did not work on this phone. Type the number into the app instead.'
                        : ''}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>
      {/* The number comes before the QR code: a player on a phone cannot scan the screen they are holding. */}
      {method.qr_url ? (
        <Photo
          src={method.qr_url}
          alt={`${method.label} QR code to pay ${method.account_name ?? 'the club'}`}
          fit="contain"
          priority
          onError={() => setQrFailed(method.qr_url ?? null)}
          className="mx-auto mt-3 aspect-square w-full max-w-72 rounded-lg border border-line bg-white sm:mx-0 sm:mt-0 sm:w-60 sm:shrink-0"
        />
      ) : null}
    </div>
  )
}

/** The court picker, the time grid and the continue button, while a day's availability loads. */
function AvailabilityLoading() {
  return (
    <LoadingShapes label="Loading available courts and times…">
      <div className="space-y-4" aria-hidden>
        <div className="card p-3 space-y-3">
          <SkeletonLine className="w-14 px-1" />
          <div className="grid grid-cols-2 gap-2">
            {[0, 1, 2, 3].map((key) => (
              <SkeletonBlock key={key} className="h-16 rounded-xl!" />
            ))}
          </div>
        </div>
        <div className="card p-3">
          <div className="flex items-center justify-between px-1 mb-2">
            <SkeletonLine className="w-1/2" />
            <SkeletonLine size="caption" className="w-12" />
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {Array.from({ length: CLUB_CLOSE_HOUR - CLUB_OPEN_HOUR }, (_, key) => (
              <SkeletonBlock key={key} className="h-12 rounded-xl!" />
            ))}
          </div>
        </div>
        <SkeletonBlock className="h-[52px] sm:h-[48px] w-full rounded-[16px]!" />
      </div>
    </LoadingShapes>
  )
}

function nextDays(n: number) {
  // Days are counted in Philippine time, so "Today" matches the club's calendar on any phone.
  const out: { ymd: string; label: string; name: string; date: string; month: string }[] = []
  const now = Date.now()
  for (let i = 0; i < n; i++) {
    const ymd = ymdLocal(new Date(now + i * 86400000))
    const noon = new Date(`${ymd}T12:00:00+08:00`)
    const part = (options: Intl.DateTimeFormatOptions) =>
      noon.toLocaleDateString('en-US', { ...options, timeZone: APP_TIME_ZONE })
    const label =
      i === 0
        ? 'Today'
        : i === 1
          ? 'Tomorrow'
          : part({ weekday: 'short', month: 'short', day: 'numeric' })
    // The day card shows the name ("Today", "Sat"), the date number and the month, one per line.
    const name = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : part({ weekday: 'short' })
    out.push({ ymd, label, name, date: part({ day: 'numeric' }), month: part({ month: 'short' }) })
  }
  return out
}


/**
 * Where a booking is: the location's name and address, and on request a Get directions link
 * (Google Maps, opens in a new tab). Shows nothing it does not know: no address line, no link.
 * `named={false}` leaves the name out where it already shows, as under the Venue choice.
 */
function VenueWhere({ venue, directions = false, named = true }: { venue: Venue; directions?: boolean; named?: boolean }) {
  const line = placeLine(venue)
  const url = directions ? directionsUrl(venue) : null
  if (!named && !line && !url) return null
  return (
    <div className="flex items-start gap-2 text-body">
      <MapPin size={18} className="mt-0.5 shrink-0 text-brand-700" aria-hidden />
      <div className="min-w-0">
        {named ? <p className="font-semibold text-ink">{venue.name}</p> : null}
        {line ? <p className="text-muted">{line}</p> : null}
        {url ? (
          <a className="text-link inline-flex min-h-12 items-center gap-1" href={url} target="_blank" rel="noopener noreferrer">
            Get directions
            <ExternalLink size={14} className="text-muted" aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : null}
      </div>
    </div>
  )
}

export function MemberBook() {
  const { user, activeClub, clubs, joinClub } = useAuth()
  // Opened from a club page (/clubs/:slug/book), visitors can look at the times before signing in.
  const { slug: routeClubSlug } = useParams()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const days = useMemo(() => nextDays(7), [])
  // A pick saved before signing in. One for a day no longer shown is not carried on.
  const savedIntent = useMemo(() => {
    const intent = readBookingIntent(routeClubSlug)
    return intent && days.some((d) => d.ymd === intent.dateYmd) ? intent : null
  }, [routeClubSlug, days])
  const [dateYmd, setDateYmd] = useState(() => savedIntent?.dateYmd ?? days[0].ymd)
  const [clubName, setClubName] = useState<string | null>(null)
  const [clubLogo, setClubLogo] = useState<string | null>(null)
  const [clubBookingFee, setClubBookingFee] = useState<number>(DEFAULT_BOOKING_FEE)
  const [venues, setVenues] = useState<Venue[]>([])
  // A club page can open this screen on one of its venues and courts.
  const [venueId, setVenueId] = useState(() => {
    if (savedIntent?.venueId) return savedIntent.venueId
    const paramVenue = searchParams.get('venue')
    if (paramVenue) return paramVenue
    const requested = (location.state as { venueId?: unknown } | null)?.venueId
    return typeof requested === 'string' ? requested : ''
  })
  const [hours, setHours] = useState(() => savedIntent?.hours ?? 1)
  const [courtId, setCourtId] = useState<string | null>(() => {
    if (savedIntent?.courtId) return savedIntent.courtId
    const paramCourt = searchParams.get('court')
    if (paramCourt) return paramCourt
    const requested = (location.state as { courtId?: unknown } | null)?.courtId
    return typeof requested === 'string' ? requested : null
  })
  const [startHour, setStartHour] = useState<number | null>(() => savedIntent?.startHour ?? null)
  const [availableAddons, setAvailableAddons] = useState<ClubAddonAvailability[]>([])
  const [selectedAddonQty, setSelectedAddonQty] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {}
    for (const item of savedIntent?.addons ?? []) {
      if (item.addonId && item.quantity > 0) initial[item.addonId] = item.quantity
    }
    return initial
  })
  const [expectedAddonMeta, setExpectedAddonMeta] = useState<Record<string, { price: number; name: string; unit: AddonUnit }>>(() => {
    const initial: Record<string, { price: number; name: string; unit: AddonUnit }> = {}
    for (const item of savedIntent?.addons ?? []) {
      if (item.addonId) initial[item.addonId] = { price: item.expectedPrice, name: item.name, unit: item.unit }
    }
    return initial
  })
  const [addonChangeNotice, setAddonChangeNotice] = useState<string[] | null>(null)
  const [avail, setAvail] = useState<CourtDayAvailability[]>([])
  const [member, setMember] = useState<Member | null>(null)
  // All of the player's bookings at this club, whichever location the form is on.
  const [mine, setMine] = useState<Booking[]>([])
  const [mineLoaded, setMineLoaded] = useState(false)
  const [mineFailed, setMineFailed] = useState(false)
  // Whose list is on screen (null: nobody's), its read in progress, and a count of changes made here,
  // so an answer that left before a change is read again instead of undoing it.
  const mineOwner = useRef<string | null>(null)
  const mineRequest = useRef<{ owner: string; done: Promise<void> } | null>(null)
  const mineVersion = useRef(0)
  // Bookings this screen has seen waiting for the club, so its answer can be told and emailed.
  // One already confirmed when the list loads never gets in here, so it never gets an email.
  const seenWaiting = useRef<Set<string>>(new Set())
  const watching = useRef(false)
  const [decisions, setDecisions] = useState<Decision[]>([])
  const [loading, setLoading] = useState(true)
  const [step, setStep] = useState<Step>('pick')
  // The club's ways to be paid (null while loading); a club without one cannot take checkouts.
  const [payMethods, setPayMethods] = useState<CheckoutPaymentMethod[] | null>(null)
  const [payMethodsFailed, setPayMethodsFailed] = useState(false)
  const [pending, setPending] = useState<Booking | null>(null)
  const [confirmed, setConfirmed] = useState<Booking | null>(null)
  // The emailed receipt for a booking the club has confirmed.
  const [emailReceipt, setEmailReceipt] = useState<{ bookingId: string; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // When the held hours are let go, and why the player was sent back from checkout.
  const [holdEnds, setHoldEnds] = useState<number | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  // A lost reply or an expired timer needs a fresh answer before we can offer payment again.
  const [checkingHold, setCheckingHold] = useState(false)
  const [checkingRelease, setCheckingRelease] = useState(false)
  const [checkProblem, setCheckProblem] = useState<string | null>(null)
  const checkAgain = useRef<(() => void) | null>(null)
  const lookup = useRef<{ id: string; result: Promise<Booking | null> } | null>(null)
  // A checkout being reopened from Your bookings.
  const [resumingId, setResumingId] = useState<string | null>(null)
  // The reference number the player types after paying, and when the club should have checked it.
  const [reference, setReference] = useState('')
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const [confirmEnds, setConfirmEnds] = useState<number | null>(null)
  const referenceField = useRef<HTMLInputElement>(null)
  // Each checkout step's heading takes focus, so screen readers hear where the player is.
  const stepHeading = useRef<HTMLHeadingElement>(null)
  // Set on the way back to Your bookings, whose heading then takes the focus.
  const bookingsHeading = useRef<HTMLHeadingElement>(null)
  const goToBookings = useRef(false)
  const wantsBookings = searchParams.get('view') === 'bookings'
  // "My bookings" puts the list above the booking form; otherwise it sits below.
  const [bookingsFirst, setBookingsFirst] = useState(wantsBookings)
  // A visitor who tapped Continue signs in here; the checkout starts once their account is ready.
  const [authDialogOpen, setAuthDialogOpen] = useState(false)
  // Once a visitor reaches the log-in step, the steps keep showing it (ticked) after they log in,
  // so the count stays "of 4" instead of jumping to "of 3".
  const [loggedInHere, setLoggedInHere] = useState(false)
  useEffect(() => {
    if (!user && authDialogOpen) setLoggedInHere(true)
  }, [user, authDialogOpen])
  const [autoCheckoutPending, setAutoCheckoutPending] = useState(() => Boolean(savedIntent?.autoCheckout))
  // The club this screen joined the player to (the app also switches to it).
  const [joinedClubSlug, setJoinedClubSlug] = useState<string | null>(null)
  // The club link names no club taking bookings, so there is nothing to choose from.
  const [clubMissing, setClubMissing] = useState(false)
  // The club's phone, read from its public profile once it turns down a payment.
  const [clubPhone, setClubPhone] = useState<string | null>(null)
  const availCacheRef = useRef<Map<string, CourtDayAvailability[]>>(new Map())
  // Which club, venue and day the times on screen are for.
  const [availFor, setAvailFor] = useState<string | null>(null)
  // One read of a day at a time, and when each day was last read.
  const dayRequests = useRef<Map<string, Promise<CourtDayAvailability[]>>>(new Map())
  const dayReadAt = useRef<Map<string, number>>(new Map())
  const [timesError, setTimesError] = useState<string | null>(null)
  const [timesNote, setTimesNote] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Why the hours or the court the player had picked are gone.
  const [pickGone, setPickGone] = useState<string | null>(null)
  // When today has nothing left to book, the screen opens on the next day that has. A day the
  // player taps, or a pick saved before signing in, is never moved.
  const autoDateRef = useRef<'pending' | 'done'>(savedIntent ? 'done' : 'pending')
  const [autoMovedTo, setAutoMovedTo] = useState<string | null>(null)
  // Indoor or outdoor courts only, once the player picks one. The ref lets a newly loaded day
  // or venue choose its first court of that type.
  const [courtTypeFilter, setCourtTypeFilter] = useState<'' | CourtType>('')
  const courtTypeFilterRef = useRef<'' | CourtType>('')
  // A player can have paid before typing a reference.
  const [confirmLeave, setConfirmLeave] = useState(false)
  const stayButton = useRef<HTMLButtonElement>(null)
  const wideScreen = useWideScreen()
  const [bootstrappedKey, setBootstrappedKey] = useState<string | null>(null)
  const [bootstrapFailed, setBootstrapFailed] = useState(false)
  const [bootstrapTry, setBootstrapTry] = useState(0)
  // Bookings whose confirmation email was already asked for, so each is sent once.
  const emailedRef = useRef<Set<string>>(new Set())

  // Members and admins book as players; staff and platform superadmins cannot book online.
  const isPlayerUser = Boolean(user && (user.role === 'member' || user.role === 'admin'))
  // Staff are told so as soon as the screen opens. A platform superadmin is told on Continue.
  const staffCannotBook = Boolean(user && !isPlayerUser && user.role !== 'superadmin')
  const clubPageSlug = routeClubSlug ?? activeClub?.slug ?? null
  const clubReady = !routeClubSlug || activeClub?.slug === routeClubSlug || joinedClubSlug === routeClubSlug
  const publicBrowsingMode = Boolean(routeClubSlug && (!isPlayerUser || !clubReady))
  const checkoutReady = isPlayerUser && clubReady
  const expectedBootstrapKey = routeClubSlug
    ? `${routeClubSlug}:${user?.id ?? 'guest'}:${activeClub?.club_id ?? 'none'}`
    : user?.id ?? 'none'

  async function loadPayMethods() {
    setPayMethodsFailed(false)
    try {
      setPayMethods(await api.checkoutPaymentMethods())
    } catch {
      setPayMethods(null)
      setPayMethodsFailed(true)
    }
  }

  // The club's ways to pay are read once the player is signed in and in this club.
  useEffect(() => {
    if (checkoutReady) void loadPayMethods()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, checkoutReady])

  useEffect(() => {
    if (step !== 'pick') goToBookings.current = false
    if (!goToBookings.current) stepHeading.current?.focus()
  }, [step])

  // The list can show a moment after it was asked for, so this looks after every render.
  useEffect(() => {
    if (!goToBookings.current || step !== 'pick' || !bookingsHeading.current) return
    goToBookings.current = false
    bookingsHeading.current.focus()
  })

  /** Opens My bookings. A checkout on screen is left as it is: the list has the way back to it. */
  function openBookings() {
    goToBookings.current = true
    setBookingsFirst(true)
    if (step === 'pick') {
      bookingsHeading.current?.focus()
      return
    }
    if (pending) putMine(pending)
    // A payment whose status is unknown stays marked so, with its time, until it has been checked.
    if (step !== 'verify') {
      setPending(null)
      setHoldEnds(null)
    }
    setConfirmed(null)
    setEmailReceipt(null)
    setConfirmEnds(null)
    setConfirmLeave(false)
    setStartHour(null)
    setError(null)
    setStep('pick')
  }

  // "My bookings" in the account menu links here, also when this screen is already open.
  useEffect(() => {
    if (!wantsBookings) setBookingsFirst(false)
    else if (!busy) openBookings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])

  /** Shows a booking's hours as taken in the grid and in the saved days, without asking again. */
  function markSlotsBookedInState(booking: Booking) {
    const bookedYmd = ymdLocal(new Date(booking.start_at))
    const bookedStart = appHour(booking.start_at)
    const bookedEnd = bookedStart + booking.hours
    const applyBooked = (rows: CourtDayAvailability[]) =>
      rows.map((row) =>
        row.court.id !== booking.court_id
          ? row
          : {
              ...row,
              slots: row.slots.map((slot) =>
                slot.startHour >= bookedStart && slot.startHour < bookedEnd
                  ? { ...slot, available: false, blocked: 'booked' as const }
                  : slot,
              ),
            },
      )

    const cacheKey = `${clubKey}:${booking.venue_id ?? venueId}:${bookedYmd}`
    const cached = availCacheRef.current.get(cacheKey)
    if (cached) {
      availCacheRef.current.set(cacheKey, applyBooked(cached))
    }
    if (bookedYmd === dateYmd) {
      setAvail((prev) => applyBooked(prev))
    }
  }

  // Load club/venue/member context once per user or club context change.
  useEffect(() => {
    if (!routeClubSlug && !user) return
    let active = true
    setLoading(true)
    setError(null)
    setBootstrapFailed(false)
    setClubMissing(false)
    availCacheRef.current.clear()
    void (async () => {
      try {
        let joinedName: string | null = null
        if (routeClubSlug) {
          const needsJoin = isPlayerUser && activeClub?.slug !== routeClubSlug
          if (!isPlayerUser || (needsJoin && typeof joinClub !== 'function')) {
            // Visitors (and accounts that cannot book) see the club's public times.
            const [detail, fee] = await Promise.all([
              typeof api.publicClubDetail === 'function' ? api.publicClubDetail(routeClubSlug) : Promise.resolve(null),
              typeof api.clubBookingFee === 'function'
                ? api.clubBookingFee(routeClubSlug).catch(() => DEFAULT_BOOKING_FEE)
                : Promise.resolve(DEFAULT_BOOKING_FEE),
            ])
            if (!active) return
            if (!detail) {
              setClubMissing(true)
              setLoading(false)
              return
            }
            setClubName(detail.name)
            setClubLogo(detail.logo_url ?? null)
            setClubBookingFee(fee)
            const publicVenues: Venue[] = detail.venues.map((v) => ({
              id: v.id,
              club_id: routeClubSlug,
              slug: v.id,
              name: v.name,
              timezone: APP_TIME_ZONE,
              open_hour: v.open_hour,
              close_hour: v.close_hour,
              is_active: true,
              address: v.address ?? null,
              city: v.city ?? null,
              latitude: v.latitude ?? null,
              longitude: v.longitude ?? null,
            }))
            setMember(null)
            setVenues(publicVenues)
            setVenueId((current) =>
              current && publicVenues.some((venue) => venue.id === current)
                ? current
                : publicVenues[0]?.id ?? '',
            )
            setBootstrappedKey(expectedBootstrapKey)
            return
          }
          if (needsJoin) {
            // A player booking at another club joins it as a player, and the app switches to it.
            const joined = await joinClub(routeClubSlug, { asPlayer: true })
            if (!active) return
            joinedName = joined?.name ?? null
            setJoinedClubSlug(routeClubSlug)
          }
        }

        if (!user) return
        const feeSlug = routeClubSlug ?? activeClub?.slug ?? null
        const [m, accessibleVenues, fee] = await Promise.all([
          api.memberForUser(user.id),
          typeof api.listVenues === 'function' ? api.listVenues(user.id, user.role) : Promise.resolve([] as Venue[]),
          typeof api.clubBookingFee === 'function'
            ? api.clubBookingFee(feeSlug).catch(() => DEFAULT_BOOKING_FEE)
            : Promise.resolve(DEFAULT_BOOKING_FEE),
        ])
        if (!active) return
        setClubName((current) => joinedName ?? activeClub?.name ?? current)
        setClubBookingFee(fee)
        setMember(m)
        setVenues(accessibleVenues)
        setVenueId((current) =>
          current && accessibleVenues.some((venue) => venue.id === current)
            ? current
            : accessibleVenues[0]?.id ?? '',
        )
        setBootstrappedKey(expectedBootstrapKey)
      } catch (e) {
        if (active) {
          // A pick saved before signing in cannot carry on here, so it is not kept for later.
          clearBookingIntent()
          setAutoCheckoutPending(false)
          setError(e instanceof Error ? e.message : 'Failed to load availability')
          setBootstrapFailed(true)
          setLoading(false)
        }
      }
    })()
    return () => { active = false }
  }, [user, routeClubSlug, activeClub, isPlayerUser, joinClub, expectedBootstrapKey, bootstrapTry])

  const mineKey = user && member && !publicBrowsingMode && bootstrappedKey === expectedBootstrapKey
    ? `${expectedBootstrapKey}:${member.id}`
    : null

  // The player's bookings load once per player and club, not on every date or location tap.
  useEffect(() => {
    if (!mineKey) return
    mineOwner.current = mineKey
    seenWaiting.current.clear()
    setMine([])
    setMineLoaded(false)
    setMineFailed(false)
    setDecisions([])
    void loadMine()
    return () => { mineOwner.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mineKey])

  /** Shows a newer copy of one booking in the list. */
  function putMine(booking: Booking) {
    mineVersion.current += 1
    if (checkoutState(booking) === 'awaiting_confirmation') seenWaiting.current.add(booking.id)
    setMine((prev) => [booking, ...prev.filter((item) => item.id !== booking.id)])
  }

  /** Reads the whole list, one read at a time. `changed`: something was just booked or let go. */
  function loadMine(changed = false): Promise<void> {
    const owner = mineOwner.current
    if (!owner || !member) return Promise.resolve()
    if (changed) mineVersion.current += 1
    if (mineRequest.current?.owner === owner) return mineRequest.current.done
    const memberId = member.id
    const read = async () => {
      try {
        let rows: Booking[]
        let version: number
        do {
          version = mineVersion.current
          rows = (await api.myBookings(memberId)) ?? []
          if (mineOwner.current !== owner) return
        } while (version !== mineVersion.current)
        setMine(rows)
        setMineLoaded(true)
        setMineFailed(false)
        for (const row of rows) live.current.settle(row)
      } catch {
        // The rows already here stay; the list says it could not be read.
        if (mineOwner.current === owner) setMineFailed(true)
      } finally {
        if (mineRequest.current?.owner === owner) mineRequest.current = null
      }
    }
    const done = read()
    mineRequest.current = { owner, done }
    return done
  }

  /**
   * Takes in the latest word on a booking. One this screen saw waiting that now has an answer is told
   * to the player, and a confirmed one is emailed. Any other booking changes nothing here.
   */
  function settle(latest: Booking) {
    const state = checkoutState(latest)
    if (state === 'awaiting_confirmation') {
      seenWaiting.current.add(latest.id)
      return
    }
    // The checkout screens tell the news about the booking they are showing.
    if (state === 'holding' || checkId === latest.id || !seenWaiting.current.delete(latest.id)) return
    if (pending?.id === latest.id) setPending(null)
    const booked = state === 'booked'
    const decision: Decision = {
      bookingId: latest.id,
      booked,
      notifications: !booked,
      text: booked
        ? `The club confirmed your payment. ${courtNameOf(latest)}, ${fmtDate(latest.start_at)} · ${timeRange(latest)}, is booked for you.`
        : rejectedText(latest.payment_reference),
    }
    setDecisions((prev) => [...prev.filter((item) => item.bookingId !== latest.id), decision])
    if (booked) {
      markSlotsBookedInState(latest)
      void sendConfirmationEmail(latest)
    } else {
      loadClubPhone()
      if (step === 'pick') void loadAvailability('refresh')
    }
  }

  /** Asks about each booking waiting for the club, one request at a time, while the tab is visible. */
  async function checkWaiting() {
    const owner = mineOwner.current
    if (!owner || watching.current || seenWaiting.current.size === 0 || document.visibilityState === 'hidden') return
    watching.current = true
    try {
      // A read already on its way may bring the answer.
      await Promise.allSettled([mineRequest.current?.done, lookup.current?.result])
      for (const id of [...seenWaiting.current]) {
        if (mineOwner.current !== owner || String(document.visibilityState) === 'hidden') return
        // The checkout screen is asking about this one itself, or the list just brought its answer.
        if (live.current.checkId === id || !seenWaiting.current.has(id)) continue
        const latest = await api.myBooking(id).catch(() => null)
        if (!latest || mineOwner.current !== owner || !seenWaiting.current.has(id) || live.current.checkId === id) continue
        if (checkoutState(latest) === 'awaiting_confirmation') continue
        mineVersion.current += 1
        setMine((prev) => prev.map((item) => (item.id === id ? withLatest(item, latest) : item)))
        live.current.settle(latest)
      }
    } finally {
      watching.current = false
    }
  }

  /** The club's phone from its public profile, if it lists one, for a player who wants to ring about a payment. */
  function loadClubPhone() {
    // Clear any number from an earlier rejection, which may have been at another club.
    setClubPhone(null)
    if (!clubPageSlug || typeof api.publicClubProfile !== 'function') return
    void api.publicClubProfile(clubPageSlug)
      .then((profile) => setClubPhone(profile?.phone?.trim() || null))
      .catch(() => setClubPhone(null))
  }

  const clubKey = `${expectedBootstrapKey}:${routeClubSlug ?? activeClub?.slug ?? 'default'}`
  const availKey = `${clubKey}:${venueId}:${dateYmd}`
  // The day on screen and the pick as they are now, for answers that arrive later.
  const shownKey = useRef(availKey)
  const pickedCourt = useRef<{ id: string | null; name: string | null }>({ id: courtId, name: null })
  useLayoutEffect(() => {
    shownKey.current = availKey
    pickedCourt.current = { id: courtId, name: avail.find((row) => row.court.id === courtId)?.court.name ?? null }
  })

  /**
   * Reads the times of the day on screen.
   * - `open`: a day was chosen. Times read before show at once and are then refreshed quietly.
   * - `changed`: hours were just taken or let go, so an answer already on its way is not enough.
   * - `refresh`: quiet; the player keeps choosing meanwhile.
   * An answer for a day, location or club no longer on screen is kept for later but never shown.
   */
  const loadAvailability = useCallback(async (mode: 'open' | 'changed' | 'refresh'): Promise<boolean> => {
    if (bootstrappedKey !== expectedBootstrapKey) return false
    const key = availKey
    /** Keeps the chosen court while it is open for booking; otherwise the first one that is. */
    const pickCourtId = (rows: CourtDayAvailability[], quiet: boolean) => {
      const pool = courtsOfType(rows, courtTypeFilterRef.current)
      const { id, name } = pickedCourt.current
      if (id && pool.some((row) => row.court.id === id && row.court.status !== 'maintenance')) return
      const firstBookable = pool.find((row) => row.court.status !== 'maintenance') ?? pool[0]
      setCourtId(firstBookable?.court.id ?? null)
      if (quiet && id && name) {
        setStartHour(null)
        setPickGone(`${name} is no longer open for booking. Choose another court, then your hours.`)
      }
    }
    const cached = availCacheRef.current.get(key)
    const quiet = mode === 'refresh' || (mode === 'open' && cached != null)
    if (mode === 'open') setTimesNote(null)
    if (mode === 'open' && cached) {
      setAvail(cached)
      setAvailFor(key)
      setTimesError(null)
      setLoading(false)
      pickCourtId(cached, false)
    } else if (!quiet) {
      setLoading(true)
      setError(null)
      setTimesError(null)
    }
    try {
      const running = dayRequests.current.get(key)
      if (running && mode === 'changed') await running.catch(() => undefined)
      let request = dayRequests.current.get(key)
      if (!request) {
        const read = async () => {
          try {
            const rows = routeClubSlug && publicBrowsingMode && typeof api.publicClubAvailability === 'function'
              ? await api.publicClubAvailability(routeClubSlug, dateYmd, venueId || undefined)
              : await api.availability(dateYmd, venueId || undefined)
            availCacheRef.current.set(key, rows)
            return rows
          } finally {
            dayReadAt.current.set(key, Date.now())
            dayRequests.current.delete(key)
          }
        }
        request = read()
        dayRequests.current.set(key, request)
      }
      const rows = await request
      if (shownKey.current !== key) return false
      setAvail(rows)
      setAvailFor(key)
      setTimesError(null)
      setTimesNote(null)
      setLoading(false)
      pickCourtId(rows, quiet)
      return true
    } catch (e) {
      if (shownKey.current !== key) return false
      if (quiet && availCacheRef.current.has(key)) {
        setTimesNote('We could not refresh the times, so they may be out of date.')
        return false
      }
      // Never another day's times under this day's name.
      setAvail(availCacheRef.current.get(key) ?? [])
      setTimesError(e instanceof Error ? e.message : 'Failed to load availability')
      setLoading(false)
      return false
    }
  }, [bootstrappedKey, expectedBootstrapKey, availKey, routeClubSlug, publicBrowsingMode, venueId, dateYmd])

  useEffect(() => {
    setPickGone(null)
    void loadAvailability('open')
  }, [loadAvailability])

  /** The Refresh button: the same quiet read, and it says when it is done. */
  async function refreshTimes() {
    if (refreshing) return
    setRefreshing(true)
    const key = shownKey.current
    const updated = await loadAvailability('refresh')
    setRefreshing(false)
    if (updated && shownKey.current === key) setTimesNote('Times updated.')
  }

  /** Asks again for the day's times and the player's bookings, after hours were taken or let go. */
  async function refreshAfterChange() {
    await Promise.all([loadAvailability('changed'), loadMine(true)])
  }

  // What the timers below run, always as of the latest render.
  const checkId = step === 'verify' || step === 'waiting' ? pending?.id ?? null : null
  const live = useRef({ settle, checkWaiting, loadMine, loadAvailability, checkId })
  useLayoutEffect(() => {
    live.current = { settle, checkWaiting, loadMine, loadAvailability, checkId }
  })

  // While the player is choosing: fresh times every 30 seconds, on return to the tab and back online.
  // Not while hours are being held or the player is logging in, so a pick on its way is left alone.
  const choosing = step === 'pick' && !busy && !authDialogOpen && !autoCheckoutPending
  useEffect(() => {
    if (!choosing) return
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void live.current.loadAvailability('refresh')
    }
    const readAt = dayReadAt.current.get(availKey)
    if (readAt != null && Date.now() - readAt >= TIMES_REFRESH_MS) refresh()
    const timer = window.setInterval(refresh, TIMES_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [choosing, availKey])

  // While this screen is open, whatever it shows, payments waiting for the club are checked.
  // On return to the tab the list itself is read again where it is showing, which brings the same news.
  const listShowing = step === 'pick'
  useEffect(() => {
    if (!mineKey) return
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return
      if (listShowing) void live.current.loadMine()
      else void live.current.checkWaiting()
    }
    const timer = window.setInterval(() => void live.current.checkWaiting(), PAYMENT_CHECK_MS)
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('online', onReturn)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('online', onReturn)
    }
  }, [mineKey, listShowing])

  /**
   * Emails the receipt once the club has confirmed a booking. Each booking is sent once, and
   * a failure never undoes the booking. The email service reads the booking itself (club,
   * location, GCash reference) and sends it only to this account's own address.
   */
  async function sendConfirmationEmail(done: Booking) {
    if (!user?.email || emailedRef.current.has(done.id)) return
    emailedRef.current.add(done.id)
    if (typeof api.sendBookingConfirmationEmail !== 'function') return
    try {
      const receipt = await api.sendBookingConfirmationEmail({ booking: done, recipientEmail: user.email })
      if (receipt?.sent && receipt.preview) setEmailReceipt({ bookingId: done.id, text: receipt.preview })
    } catch {
      // Email receipt failures never roll back a confirmed booking.
    }
  }

  /** Return to the times only once the hours are released or the unpaid hold has expired. */
  async function leaveCheckout(reason: 'released' | 'expired') {
    setConfirmLeave(false)
    setStep('pick')
    setPending(null)
    setHoldEnds(null)
    setNotice(reason === 'expired' ? { text: HOLD_RAN_OUT } : null)
    // Already let go, so the list must not keep the hours as this player's while it is read again.
    if (pending) {
      const released = pending.id
      setMine((prev) => prev.map((item) => (item.id === released ? { ...item, status: 'cancelled' } : item)))
    }
    if (reason === 'expired') {
      setStartHour(null)
      // Clean up a lapsed hold unless the player already requested its release.
      if (pending && !checkingRelease) await api.releaseBookingHold(pending.id).catch(() => undefined)
    }
    await refreshAfterChange()
  }

  async function releaseHours() {
    if (!pending || !confirmLeave || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.releaseBookingHold(pending.id)
    } catch {
      // The reply may have been lost, or a payment may have arrived first.
      verifyPayment({ release: true })
      return
    } finally {
      setBusy(false)
    }
    await leaveCheckout('released')
  }

  /** The waiting screen for a payment the player has sent; the club's time to check ends at `endsAt`. */
  function openWaiting(sent: Booking, endsAt: number) {
    // From here the hold no longer runs out; the club has its own time to check.
    setHoldEnds(null)
    setConfirmLeave(false)
    setPending(sent)
    setConfirmEnds(endsAt)
    setReference('')
    setReferenceError(null)
    setError(null)
    setNotice(null)
    setStep('waiting')
  }

  function verifyPayment({ submitError, release = false }: { submitError?: string; release?: boolean } = {}) {
    setError(submitError ?? null)
    setCheckingRelease(release)
    setCheckProblem(null)
    setConfirmLeave(false)
    setStep('verify')
  }

  // Let a submission or release finish before checking whether the hold expired unpaid.
  useEffect(() => {
    if (step !== 'pay' || !pending || holdEnds == null || busy) return
    const timer = window.setTimeout(() => verifyPayment(), Math.max(0, holdEnds - Date.now()))
    return () => window.clearTimeout(timer)
  }, [step, pending, holdEnds, busy])

  // All triggers share one check. Once payment is sent, only the club can decide it.
  useEffect(() => {
    if (!checkId || !pending) return
    const shown = pending
    const verifying = step === 'verify'
    let active = true
    let checking = false
    const check = async () => {
      if (!active || checking) return
      checking = true
      if (verifying) setCheckingHold(true)
      try {
        // Reopening from Your bookings can happen before the previous check returns.
        if (lookup.current?.id !== checkId) {
          lookup.current = { id: checkId, result: api.myBooking(checkId) }
        }
        const latest = await lookup.current.result
        if (!active) return
        // No visible row in this club (live or demo) does not establish that it was unpaid.
        if (!latest) {
          if (verifying) setCheckProblem('We could not find this booking. Please check with the club.')
          return
        }
        const state = checkoutState(latest)
        const current = withLatest(shown, latest)
        if (verifying && state === 'awaiting_confirmation') {
          openWaiting(current, confirmDeadline(current))
        } else if (verifying && state === 'holding') {
          if (!current.hold_expires_at) {
            setCheckProblem('Please check this booking with the club.')
            return
          }
          setPending(current)
          if (holdEnds == null || holdEnds <= Date.now()) setHoldEnds(new Date(current.hold_expires_at).getTime())
          if (checkingRelease) setError('We could not release these hours. They are still held for you. Try again or enter your payment reference.')
          setStep('pay')
        } else if (state === 'booked') {
          active = false
          seenWaiting.current.delete(current.id)
          setConfirmed(current)
          setStep('done')
          setPending(null)
          setHoldEnds(null)
          setError(null)
          setConfirmEnds(null)
          setStartHour(null)
          // The hours now read as the player's own booking, without asking for the day again.
          putMine(current)
          markSlotsBookedInState(current)
          await sendConfirmationEmail(current)
        } else if (verifying && state === 'released' && !latest.payment_submitted_at) {
          active = false
          const released = checkingRelease && latest.status === 'cancelled'
          await leaveCheckout(released ? 'released' : 'expired')
        } else if (state === 'released') {
          active = false
          seenWaiting.current.delete(latest.id)
          setStep('pick')
          setPending(null)
          setConfirmEnds(null)
          setStartHour(null)
          loadClubPhone()
          setNotice({ text: rejectedText(latest.payment_reference ?? shown.payment_reference), notifications: true })
          await refreshAfterChange()
        }
      } catch {
        if (!active || !verifying) return
        // A definite refusal still belongs beside the editable reference.
        if (error && /already used for another booking|account at this club is on hold/i.test(error)) {
          setStep('pay')
        } else {
          setCheckProblem('We could not check your payment. We’ll keep trying.')
        }
      } finally {
        if (lookup.current?.id === checkId) lookup.current = null
        checking = false
        if (active && verifying) setCheckingHold(false)
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    if (verifying) {
      checkAgain.current = check
      window.addEventListener('online', check)
      document.addEventListener('visibilitychange', onVisible)
    }
    void check()
    const timer = window.setInterval(() => void check(), PAYMENT_CHECK_MS)
    return () => {
      active = false
      checkAgain.current = null
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkId, step])

  const selectedCourt = avail.find((c) => c.court.id === courtId)
  // Members with an active membership pay the court's member rate; players pay the regular rate.
  const rate = selectedCourt ? courtRateFor(selectedCourt.court, member) : 0
  const isMember = hasActiveMembership(member)
  const selectedAddonItems: BookingAddonItem[] = useMemo(() => {
    const items: BookingAddonItem[] = []
    for (const addon of availableAddons) {
      const qty = selectedAddonQty[addon.addon_id] ?? 0
      if (qty <= 0) continue
      items.push({
        addon_id: addon.addon_id,
        name: addon.name,
        unit: addon.unit,
        unit_price: addon.price,
        quantity: qty,
        hours: addon.unit === 'per_hour' ? hours : 1,
        line_total: addonLineTotal(addon, qty, hours),
      })
    }
    return items
  }, [availableAddons, selectedAddonQty, hours])
  const quote = quoteBookingFees(rate * hours, selectedCourt ? clubBookingFee : 0, selectedAddonItems)
  const total = quote.total

  // The player's own booked or held hours on the chosen court and day, so the grid says they are theirs.
  const unknownId = step === 'pick' ? pending?.id : undefined
  const myHoursOnCourt = useMemo(() => {
    const map = new Map<number, OwnHour>()
    if (!courtId) return map
    for (const b of mine) {
      if (b.court_id !== courtId) continue
      if (ymdLocal(new Date(b.start_at)) !== dateYmd) continue
      const state = b.id === unknownId ? 'unknown' : checkoutState(b)
      if (state === 'released') continue
      const own: OwnHour = state === 'holding' || state === 'awaiting_confirmation' ? 'held' : state
      const start = appHour(b.start_at)
      for (let i = 0; i < b.hours; i++) map.set(start + i, own)
    }
    return map
    // `avail`: fresh times also re-read the clock, so a hold that ran out stops showing as the player's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, courtId, dateYmd, unknownId, avail])

  /** Free hours in a row from `h`, counted up to `cap` (the picked length by default). */
  const freeHoursFrom = (h: number, cap = hours) => {
    let run = 0
    while (
      run < cap
      && h + run < CLUB_CLOSE_HOUR
      && !myHoursOnCourt.has(h + run)
      && selectedCourt?.slots.find((s) => s.startHour === h + run)?.available
    ) run++
    return run
  }
  // A start time stops counting once its hours are taken (say, after a reload).
  const selectionOk = startHour != null && freeHoursFrom(startHour) === hours
  const resolvedClubId = activeClub?.club_id ?? selectedCourt?.court.club_id ?? venues[0]?.club_id ?? undefined
  const resolvedVenueId = venueId || selectedCourt?.court.venue_id || ''

  // Fetch online-bookable add-ons with current prices and rental stock for the chosen time window.
  useEffect(() => {
    if (step !== 'pick' || !selectionOk || !resolvedVenueId || startHour == null || typeof api.clubAddonAvailability !== 'function') {
      return
    }
    let active = true
    void api.clubAddonAvailability({
      clubId: resolvedClubId,
      venueId: resolvedVenueId,
      dateYmd,
      startHour,
      hours,
    }).then((list) => {
      if (!active) return
      setAvailableAddons(list)
      setExpectedAddonMeta((prev) => {
        const next = { ...prev }
        for (const item of list) {
          // Keep any pre-signin expected price until startCheckout compares it.
          if (!next[item.addon_id] || !(selectedAddonQty[item.addon_id] > 0)) {
            next[item.addon_id] = { price: item.price, name: item.name, unit: item.unit }
          }
        }
        return next
      })
    }).catch(() => {
      // Non-fatal: court booking still works if add-ons cannot be loaded.
    })
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, selectionOk, resolvedClubId, resolvedVenueId, dateYmd, startHour, hours])
  const selectionLabel = selectionOk
    ? `${hourLabel(startHour)} – ${hourLabel(startHour + hours)} · ${hoursWord(hours)}`
    : 'Tap the hours you want'

  // Fresh times can show that picked hours are gone. The whole pick goes, so nobody ends up booking
  // only part of what they chose, and the screen says so.
  const pickLost = step === 'pick' && startHour != null && !selectionOk && !loading && availFor === availKey
    && !busy && !authDialogOpen && !autoCheckoutPending
  useEffect(() => {
    if (!pickLost || startHour == null) return
    setStartHour(null)
    setHours(1)
    // A hold the club refused already says why.
    if (!error && selectedCourt) {
      setPickGone(
        `${compactRange(hourLabel(startHour), hourLabel(startHour + hours))} on ${selectedCourt.court.name} is no longer free, so your pick was removed. Choose your hours again.`,
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickLost])

  /**
   * The player builds a booking by tapping hours, as on other court apps: the hours picked are the length.
   * There is no maximum. A booking is one court and whole hours in a row (what the hold accepts), so:
   * tapping the free hour just before or after the pick adds it; tapping an end hour of the pick removes it;
   * tapping any other free hour starts a new pick there.
   */
  const pickSlot = (h: number) => {
    setNotice(null)
    setPickGone(null)
    if (startHour == null || !selectionOk) {
      setStartHour(h)
      setHours(1)
      return
    }
    const end = startHour + hours - 1
    if (h >= startHour && h <= end) {
      if (hours === 1) {
        setStartHour(null)
      } else if (h === startHour) {
        setStartHour(startHour + 1)
        setHours(hours - 1)
      } else {
        // The last hour, or the middle of three: keep the hours before it.
        setHours(h - startHour)
      }
      return
    }
    const adjacent = h === startHour - 1 || h === end + 1
    if (adjacent) {
      if (h < startHour) setStartHour(h)
      setHours(hours + 1)
      return
    }
    setStartHour(h)
    setHours(1)
  }
  // The app players pay with: the club's one method by name, or a neutral "your payment app" when the
  // club lists several (GCash, Maya, a bank, …), so the wording never names an app the club may not use.
  const singleMethod = payMethods?.length === 1
  const payApp = singleMethod ? payMethods[0].label : 'your payment app'
  const referenceLabel = singleMethod ? `${payApp} reference number` : 'Payment reference number'
  const hasQr = payMethods?.some((m) => m.qr_url) ?? false
  const hasNumber = payMethods?.some((m) => m.account_number) ?? false
  const payStepOne = hasQr
    ? `Open ${payApp} and scan the QR code${hasNumber ? ', or send the money to the number shown' : ''}.`
    : hasNumber
      ? `Open ${payApp} and send the money to the number shown.`
      : `Open ${payApp} and pay the club's account shown above.`
  const venueOf = (b: Booking) => venues.find((venue) => venue.id === b.venue_id) ?? null
  const courtNameOf = (b: Booking) => b.court?.name ?? avail.find((row) => row.court.id === b.court_id)?.court.name ?? 'Court'
  // A signed-in player needs their club record and the club's ways to pay before checking out.
  // Visitors can tap Continue: they sign in first, and the hold starts only after that.
  const continueBlocked = isPlayerUser && !publicBrowsingMode && (!member || !payMethods)

  function setAddonQty(addon: ClubAddonAvailability, nextQty: number) {
    const cap = addon.available_stock != null ? addon.available_stock : 20
    const clamped = Math.max(0, Math.min(cap, Math.floor(nextQty)))
    setAddonChangeNotice(null)
    setSelectedAddonQty((prev) => {
      if (clamped === 0) {
        const copy = { ...prev }
        delete copy[addon.addon_id]
        return copy
      }
      return { ...prev, [addon.addon_id]: clamped }
    })
    setExpectedAddonMeta((prev) => ({
      ...prev,
      [addon.addon_id]: { price: addon.price, name: addon.name, unit: addon.unit },
    }))
  }

  function skipAddons() {
    setSelectedAddonQty({})
    setAddonChangeNotice(null)
  }

  /** Holds the picked hours for BOOKING_HOLD_MINUTES and opens the pay step. */
  async function startCheckout(activeUser: Profile, activeMember: Member) {
    if (!courtId || startHour == null || !payMethods?.length) return
    setBusy(true)
    setError(null)
    setAddonChangeNotice(null)
    try {
      const chosenEntries = Object.entries(selectedAddonQty).filter(([, qty]) => qty > 0)
      let chosenSelections: BookingAddonSelection[] = chosenEntries.map(([addon_id, quantity]) => ({ addon_id, quantity }))

      // Re-check prices and rental stock right before starting the 15-minute hold.
      if (chosenEntries.length > 0 && typeof api.clubAddonAvailability === 'function' && resolvedVenueId) {
        const freshList = await api.clubAddonAvailability({
          clubId: resolvedClubId,
          venueId: resolvedVenueId,
          dateYmd,
          startHour,
          hours,
        })
        const freshById = new Map(freshList.map((item) => [item.addon_id, item]))
        const changes: string[] = []
        const updatedQty: Record<string, number> = {}
        const updatedMeta: Record<string, { price: number; name: string; unit: AddonUnit }> = {}
        for (const item of freshList) {
          updatedMeta[item.addon_id] = { price: item.price, name: item.name, unit: item.unit }
        }
        for (const [addonId, qty] of chosenEntries) {
          const fresh = freshById.get(addonId)
          const prior = expectedAddonMeta[addonId]
          const priorName = prior?.name ?? 'Selected add-on'
          if (!fresh) {
            changes.push(`${priorName} is no longer available online and was removed.`)
            continue
          }
          if (prior != null && fresh.price !== prior.price) {
            changes.push(`${fresh.name} price changed from ${peso(prior.price)} to ${peso(fresh.price)}.`)
          }
          if (fresh.available_stock != null && qty > fresh.available_stock) {
            if (fresh.available_stock === 0) {
              changes.push(`${fresh.name} is now out of stock for this time and was removed.`)
            } else {
              changes.push(`Only ${fresh.available_stock} ${fresh.name} left for this time (adjusted from ${qty}).`)
              updatedQty[addonId] = fresh.available_stock
            }
          } else {
            updatedQty[addonId] = qty
          }
        }
        setAvailableAddons(freshList)
        setExpectedAddonMeta(updatedMeta)
        if (changes.length > 0) {
          setSelectedAddonQty(updatedQty)
          setAddonChangeNotice(changes)
          clearBookingIntent()
          return
        }
        chosenSelections = Object.entries(updatedQty).map(([addon_id, quantity]) => ({ addon_id, quantity }))
      }

      const booking = await api.createBooking({
        court_id: courtId,
        venue_id: venueId || undefined,
        member_id: activeMember.id,
        dateYmd,
        startHour,
        hours,
        user_id: activeUser.id,
        ...(chosenSelections.length > 0 ? { addons: chosenSelections } : {}),
      })
      clearBookingIntent()
      setBookingsFirst(false)
      setDecisions([])
      setPending(booking)
      // Counted on this phone from when the hold came back, not from the server's time, so a
      // phone clock that runs fast cannot cut the minutes short.
      setHoldEnds(Date.now() + BOOKING_HOLD_MINUTES * 60000)
      setNotice(null)
      setReference('')
      setReferenceError(null)
      setConfirmLeave(false)
      setStep('pay')
    } catch (e) {
      clearBookingIntent()
      const message = e instanceof Error ? e.message : 'Could not hold slot'
      // Reloading clears messages, so show this one after it.
      await refreshAfterChange()
      setError(message)
    } finally {
      setBusy(false)
    }
  }

  async function goPay() {
    if (!courtId || startHour == null || !selectionOk) return
    setError(null)

    if (!user) {
      // Visitors sign in first. The pick (including add-ons) is kept, and prices/stock are re-checked before holding.
      if (routeClubSlug) {
        const savedAddons: SavedAddonChoice[] = Object.entries(selectedAddonQty)
          .filter(([, quantity]) => quantity > 0)
          .map(([addonId, quantity]) => {
            const live = availableAddons.find((a) => a.addon_id === addonId)
            const meta = expectedAddonMeta[addonId]
            return {
              addonId,
              quantity,
              expectedPrice: live?.price ?? meta?.price ?? 0,
              name: live?.name ?? meta?.name ?? 'Add-on',
              unit: live?.unit ?? meta?.unit ?? 'per_item',
            }
          })
        saveBookingIntent({
          clubSlug: routeClubSlug,
          venueId,
          courtId,
          dateYmd,
          startHour,
          hours,
          autoCheckout: true,
          ...(savedAddons.length > 0 ? { addons: savedAddons } : {}),
        })
      }
      setAuthDialogOpen(true)
      return
    }

    if (!isPlayerUser) {
      setError(NOT_A_PLAYER)
      return
    }

    if (!member) return
    await startCheckout(user, member)
  }

  function handleDialogAuthenticated(profile: Profile) {
    setAuthDialogOpen(false)
    if (profile.role !== 'member' && profile.role !== 'admin') {
      clearBookingIntent()
      setError(NOT_A_PLAYER)
      return
    }
    // Signing in can switch clubs and reload this screen, so the checkout starts from the effect
    // below, in whichever copy of the screen is showing once the account is ready.
    setAutoCheckoutPending(true)
  }

  // After signing in from this screen: once the player is in this club and its ways to pay are
  // known, carry on into checkout with the saved pick. This runs once.
  useEffect(() => {
    if (!autoCheckoutPending || !user) return
    if (!isPlayerUser) {
      setAutoCheckoutPending(false)
      clearBookingIntent()
      setError(NOT_A_PLAYER)
      return
    }
    if (!clubReady || bootstrappedKey !== expectedBootstrapKey) return
    if (!member) {
      setAutoCheckoutPending(false)
      clearBookingIntent()
      setError('Your club player profile is not ready yet. Please try again.')
      return
    }
    // Still finding out how this club is paid.
    if (payMethods == null && !payMethodsFailed) return
    setAutoCheckoutPending(false)
    clearBookingIntent()
    // Without a way to pay there is no checkout; the screen says why and keeps the pick.
    if (payMethods?.length) void startCheckout(user, member)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCheckoutPending, user, isPlayerUser, clubReady, bootstrappedKey, expectedBootstrapKey, member, payMethods, payMethodsFailed])

  /** The player says they paid: send the reference so the club can check it. */
  async function submitPayment(event: FormEvent) {
    event.preventDefault()
    if (!pending || busy || confirmLeave || step !== 'pay') return
    const cleaned = cleanReference(reference)
    const problem = referenceProblem(cleaned, payApp, singleMethod)
    setReferenceError(problem)
    if (problem) {
      referenceField.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const sent = await api.submitBookingPayment({ booking_id: pending.id, reference: cleaned })
      const waiting = { ...withLatest(pending, sent), payment_reference: sent.payment_reference ?? cleaned }
      // The club's time is counted on this phone from the reply, like the time to pay.
      openWaiting(waiting, clubConfirmDeadline(Date.now(), pending.start_at))
    } catch (e) {
      const message = e instanceof Error && e.message
        ? e.message
        : 'Could not send your reference number. Check your connection and try again.'
      // Unless the reference itself was refused, the club may have it anyway: the reply can be
      // lost on a weak connection, or it was sent before. Ask before showing the error.
      if (REFERENCE_REFUSED.test(message)) setError(message)
      else verifyPayment({ submitError: message })
    } finally {
      setBusy(false)
    }
  }

  /**
   * Reopen a checkout from Your bookings, as it stands now: pay for hours still held, or wait
   * for the club to check a payment already sent. Only one checkout shows at a time.
   */
  async function resumeCheckout(listed: Booking) {
    if (busy || resumingId) return
    setResumingId(listed.id)
    setError(null)
    // undefined: could not check, so go on with what the list showed. null: the booking is gone.
    const latest = await api.myBooking(listed.id).catch(() => undefined)
    setResumingId(null)
    const current = latest ? withLatest(listed, latest) : listed
    if (latest !== null && checkoutState(current) === 'holding' && current.hold_expires_at) {
      setPending(current)
      // The hold started on another visit, so only the server's time is known here.
      setHoldEnds(new Date(current.hold_expires_at).getTime())
      setReference('')
      setReferenceError(null)
      setConfirmLeave(false)
      setNotice(null)
      // The grid's pick has nothing to do with this checkout.
      setStartHour(null)
      setStep('pay')
    } else if (latest !== null && current.payment_submitted_at) {
      // Sent: the waiting screen checks at once and shows the club's answer.
      openWaiting(current, confirmDeadline(current))
    } else {
      setStartHour(null)
      setNotice({ text: 'Those hours are no longer held for you, so there is nothing to pay. Pick a time again.' })
      await refreshAfterChange()
    }
  }

  const pageTitle = clubName ? `Book at ${clubName}` : 'Book a court'
  const currentStep: BookingStep = step === 'done'
    ? 'confirmed'
    : step === 'pick'
      ? authDialogOpen ? 'login' : 'choose'
      : step === 'pay' ? 'pay' : 'checking'
  // The Continue buttons say what comes next: a visitor logs in first, a player goes straight to paying.
  const continueLabel = user ? 'Continue to payment' : 'Continue to log in'
  const homeLink = homeFor(user?.role ?? 'member')
  // Players and members have no home screen of their own: their way on is Find a court.
  const homeLabel = homeLink === '/clubs' ? 'Find another court' : 'Go to my home'
  const summaryClubName = clubName ?? activeClub?.name ?? null
  const selectedVenue = venues.find((venue) => venue.id === venueId) ?? null
  const dateLabel = fmtDate(`${dateYmd}T12:00:00+08:00`)
  // The times are in for this club and day, so an empty or closed list means just that.
  const availabilityReady = !loading && bootstrappedKey === expectedBootstrapKey
  const bookableRows = avail.filter((row) => row.court.status !== 'maintenance')
  const noCourts = availabilityReady && !error && !timesError && avail.length === 0
  const allOutOfService = availabilityReady && avail.length > 0 && bookableRows.length === 0
  // Every court that is open is full (or past) for the chosen day.
  const dayFull = bookableRows.length > 0 && bookableRows.every((row) =>
    row.slots.every((slot) => !slot.available || (row.court.id === courtId && myHoursOnCourt.has(slot.startHour))),
  )
  // Today's hours that are already over are folded into one line, so the grid starts at the
  // first hour someone could still book instead of a wall of "Passed".
  const courtSlots = selectedCourt?.slots ?? []
  const firstNotPassed = courtSlots.findIndex((slot) => slot.blocked !== 'passed')
  const passedBefore = firstNotPassed === -1 ? courtSlots.length : firstNotPassed
  const shownSlots = courtSlots.slice(passedBefore)
  const everyHourPassed = passedBefore > 0 && shownSlots.length === 0
  const dayIndex = days.findIndex((d) => d.ymd === dateYmd)
  const nextDay = dayIndex >= 0 ? days[dayIndex + 1] ?? null : null
  // The indoor/outdoor choice shows only when a court here has a type.
  const hasCourtTypes = avail.some((row) => row.court.court_type)
  const shownCourts = courtsOfType(avail, courtTypeFilter)
  const typeFilter = hasCourtTypes ? courtTypeFilter : ''
  // Players see both prices where a court has a member rate; members see only the one they pay.
  const showsMemberRates = !isMember && shownCourts.some(({ court }) =>
    court.status !== 'maintenance' && court.member_rate != null && court.member_rate < court.hourly_rate)
  const noShownCourtOpen = Boolean(typeFilter) && !shownCourts.some((row) => row.court.status !== 'maintenance')

  /** Shows only indoor or outdoor courts (or all again), moving the pick to a court that is shown. */
  function chooseCourtType(type: '' | CourtType) {
    courtTypeFilterRef.current = type
    setCourtTypeFilter(type)
    const pool = courtsOfType(avail, type)
    if (pool.some((row) => row.court.id === courtId && row.court.status !== 'maintenance')) return
    setCourtId(pool.find((row) => row.court.status !== 'maintenance')?.court.id ?? null)
    setNotice(null)
    setPickGone(null)
    setStartHour(null)
  }

  /** Shows another day's times, starting the pick again. */
  function chooseDay(ymd: string) {
    autoDateRef.current = 'done'
    setAutoMovedTo(null)
    setDateYmd(ymd)
    setNotice(null)
    setStartHour(null)
  }

  // Today with nothing left to book (every hour over or taken) opens on the next day with a free
  // hour. If no day this week has one, the screen stays on today and says so.
  useEffect(() => {
    if (autoDateRef.current !== 'pending' || step !== 'pick') return
    if (!availabilityReady || availFor !== availKey) return
    const open = avail.filter((row) => row.court.status !== 'maintenance')
    const nothingFree = open.length > 0 && open.every((row) => row.slots.every((slot) => !slot.available))
    if (error || timesError || !nothingFree || dayIndex < 0) {
      autoDateRef.current = 'done'
      if (!error && !timesError && !nothingFree && dayIndex > 0) setAutoMovedTo(dateYmd)
      return
    }
    if (dayIndex < days.length - 1) {
      setDateYmd(days[dayIndex + 1].ymd)
      return
    }
    autoDateRef.current = 'done'
    setDateYmd(days[0].ymd)
  }, [step, availabilityReady, availFor, availKey, avail, error, timesError, dayIndex, days, dateYmd])

  useEffect(() => {
    if (confirmLeave) stayButton.current?.focus()
  }, [confirmLeave])

  // Below `lg` the pick and Continue sit in a bar at the bottom of the screen; signed-in players
  // have the app's bottom menu there, so the bar sits on top of it.
  const inAppShell = Boolean(user) || !routeClubSlug
  const navHeight = useBottomNavHeight(inAppShell && !wideScreen)
  const showContinue = !staffCannotBook && !payMethodsFailed && !(payMethods && payMethods.length === 0)
  const continueDisabled = !selectionOk || busy || resumingId != null || continueBlocked
  // Until hours are picked there is no total, only the prices it will add up from.
  const pickHint = !selectionOk ? 'Choose your hours to see the total' : null
  const priceLine = selectedCourt
    ? `${peso(rate)} per hour${clubBookingFee > 0 ? ` + ${peso(clubBookingFee)} service fee` : ''}`
    : null
  const shownError = error ?? timesError
  const errorMessage = shownError && !(staffCannotBook && shownError === NOT_A_PLAYER)
    ? <p role="alert" className="text-sm text-red-700 font-semibold">{shownError}</p>
    : null
  // Always on the page while choosing, so screen readers hear a pick that had to be removed.
  const pickGoneMessage = (
    <div role="status">
      {pickGone ? <p className="mb-2 text-body font-semibold text-amber-900">{pickGone}</p> : null}
    </div>
  )
  const clubPageLink = clubPageSlug ? (
    <Link to={`/clubs/${clubPageSlug}`} className="text-link inline-flex min-h-12 items-center">
      Go to the club page
    </Link>
  ) : null

  /** One of the player's bookings in My bookings, with the way back into a checkout left open. */
  function renderBooking(b: Booking, group: 'attention' | 'upcoming' | 'past') {
    // An online checkout left open (another visit, or a reload) can be picked up again.
    // Desk bookings have no hold time and are paid at the desk.
    const state = b.status === 'pending_payment' ? checkoutState(b) : null
    const unknown = unknownId === b.id
    const canPay = !unknown && state === 'holding' && Boolean(b.hold_expires_at) && Boolean(payMethods?.length)
    const canCheck = unknown || state === 'awaiting_confirmation'
    const titleId = `my-booking-${b.id}`
    const opening = resumingId === b.id
    const isBooked = b.status === 'confirmed'
    const ref = b.payment_reference ?? b.payment_ref
    const rowFees = bookingFeeBreakdown(b)
    const rowVenue = venueOf(b)
    // Past ones are all grey, so a cancelled or played booking never looks like a game to come.
    const waiting = unknown || state === 'holding' || state === 'awaiting_confirmation'
    const tone = group === 'past' ? 'pill-muted' : isBooked ? 'pill-ok' : waiting ? 'pill-warn' : 'pill-muted'
    return (
      <div key={b.id} className="space-y-2 border-b border-line py-3 last:border-b-0 last:pb-0">
        <div className="space-y-0.5 text-body">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:justify-between">
            <p id={titleId} className="text-subtitle font-semibold break-words text-ink">{b.court?.name ?? 'Court'}</p>
            <span className={`pill ${tone}`}>{unknown ? 'Payment status unknown' : bookingStatusWord(b)}</span>
          </div>
          <p id={`${titleId}-when`} className="text-ink">
            {fmtDate(b.start_at)} · <span className="whitespace-nowrap">{timeRange(b)}</span>
          </p>
          {rowVenue ? (
            <p className="text-muted break-words">
              {rowVenue.name}
              {placeLine(rowVenue) ? ` · ${placeLine(rowVenue)}` : ''}
            </p>
          ) : b.venue_id && venues.length > 0 ? (
            <p className="text-muted">At a location the club no longer lists</p>
          ) : null}
          <p className="text-ink">
            <span className="font-bold whitespace-nowrap tabular-nums">{peso(b.amount)}</span> · {hoursWord(b.hours)}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
            {rowFees.addons.length > 0 || rowFees.serviceFee > 0 ? (
              <span className="tabular-nums">
                Court {peso(rowFees.courtFee)}
                {rowFees.addons.map((item) => ` + ${formatBookingAddonLabel(item)} ${peso(item.line_total)}`).join('')}
                {rowFees.serviceFee > 0 ? ` + ${peso(rowFees.serviceFee)} Platform fee` : ''}
              </span>
            ) : null}
            {isBooked ? <span className="font-semibold text-amber-900">No refund</span> : null}
            {ref ? <span className="break-all">Ref {ref}</span> : null}
          </div>
        </div>
        {canPay || canCheck ? (
          <button
            type="button"
            className={canPay ? 'btn-primary max-sm:w-full' : 'btn-secondary'}
            aria-describedby={`${titleId} ${titleId}-when`}
            disabled={busy || resumingId != null}
            aria-busy={opening}
            onClick={() => unknown ? verifyPayment({ release: checkingRelease }) : void resumeCheckout(b)}
          >
            {opening ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="animate-spin" size={18} aria-hidden /> Opening…
              </span>
            ) : canPay ? (
              'Continue to pay'
            ) : (
              'Check status'
            )}
          </button>
        ) : null}
      </div>
    )
  }

  const noticeBody = (news: Notice) => (
    <>
      <p>{news.text}</p>
      {news.notifications ? (
        <div className="mt-1 flex flex-wrap gap-x-6">
          <Link
            to="/member/notifications"
            className="inline-flex min-h-12 items-center font-extrabold text-amber-950 underline underline-offset-2"
          >
            Open your notifications
          </Link>
          {clubPhone ? (
            <a
              href={`tel:${clubPhone.replace(/[^\d+]/g, '')}`}
              className="inline-flex min-h-12 items-center font-extrabold text-amber-950 underline underline-offset-2"
            >
              Call the club: {clubPhone}
            </a>
          ) : null}
        </div>
      ) : null}
    </>
  )

  // The club's answers to payments that were waiting while the player did something else here.
  const decisionNews = (
    <div role="status">
      {decisions.map((decision) => (
        <div
          key={decision.bookingId}
          className={`notice mt-3 text-body font-semibold ${decision.booked ? 'text-brand-900' : 'notice-warn text-amber-950'}`}
        >
          {noticeBody(decision)}
        </div>
      ))}
    </div>
  )

  // Players see their list from the start, loading or not; visitors and staff have none here.
  const bookingsList = step === 'pick' && !clubMissing && isPlayerUser && !publicBrowsingMode && (member || loading || bootstrapFailed) ? (
    <MyBookings
      bookings={mine}
      loaded={mineLoaded}
      failed={mineFailed || bootstrapFailed}
      onRetry={async () => {
        if (bootstrapFailed) setBootstrapTry((count) => count + 1)
        else await loadMine()
        bookingsHeading.current?.focus()
      }}
      clubName={summaryClubName}
      severalClubs={(clubs?.length ?? 0) > 1}
      unknownId={unknownId}
      headingRef={bookingsHeading}
      renderRow={renderBooking}
    >
      {decisionNews}
    </MyBookings>
  ) : null

  // The log-in sheet repeats what the visitor picked, so they do not lose track mid-booking.
  const loginSummary = selectionOk && startHour != null && selectedCourt
    ? `${selectedCourt.court.name}${selectedVenue ? ` · ${selectedVenue.name}` : ''} · ${dateLabel} · ${hourLabel(startHour)}–${hourLabel(startHour + hours)} · ${peso(total)}`
    : undefined
  const backToClub = routeClubSlug && step === 'pick' && !clubMissing ? (
    <Link
      to={`/clubs/${routeClubSlug}`}
      className="control-feedback inline-flex min-h-12 items-center gap-1 text-body font-semibold text-brand-800"
    >
      <ChevronLeft size={18} aria-hidden /> Back to {clubName ?? 'club'}
    </Link>
  ) : null
  // Visitors get the link above the page title (PublicFrame `back`); signed-in players keep it in the page.
  const visitorFrame = Boolean(routeClubSlug && !user)

  const content: ReactNode = (
    <>
      {authDialogOpen ? (
        <LoginPage
          dialog
          bookingSummary={loginSummary}
          clubName={clubName ?? activeClub?.name}
          clubLogoUrl={clubLogo ?? (!clubName || clubName === activeClub?.name ? activeClub?.logo_url : null)}
          clubSlug={routeClubSlug ?? activeClub?.slug}
          onClose={() => {
            setAuthDialogOpen(false)
            setAutoCheckoutPending(false)
            clearBookingIntent()
          }}
          onAuthenticated={handleDialogAuthenticated}
        />
      ) : null}

      {bookingsFirst ? bookingsList : null}
      {step !== 'pick' && decisions.length > 0 ? decisionNews : null}

      {clubMissing ? null : <BookingSteps current={currentStep} visitor={!user || loggedInHere} />}

      {visitorFrame ? null : backToClub}

      {user && !member && !loading && !publicBrowsingMode ? (
        <section className="card p-4">
          <p className="font-bold">No membership linked</p>
          <p className="text-sm text-muted mt-1">
            Ask the desk to link your account to a member profile before booking online.
          </p>
        </section>
      ) : null}

      {step === 'done' && confirmed ? (() => {
        const confirmedFees = bookingFeeBreakdown(confirmed)
        return (
        <section className="enter-rise card mx-auto w-full max-w-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-brand-700">
              <CheckCircle2 size={22} aria-hidden />
              <h2 ref={stepHeading} tabIndex={-1} className="outline-none font-extrabold text-lg">Booking confirmed</h2>
            </div>
            <span className="pill pill-ok">Booked · {hoursWord(confirmed.hours)}</span>
          </div>
          <p className="text-sm text-muted">
            {courtNameOf(confirmed)} · {fmtDateTime(confirmed.start_at)} – {fmtTime(confirmed.end_at)}
          </p>
          {confirmedFees.serviceFee > 0 || confirmedFees.addons.length > 0 ? (
            <div className="rounded-xl border border-line bg-canvas p-3">
              <FeeBreakdownList
                courtFee={confirmedFees.courtFee}
                addons={confirmedFees.addons}
                serviceFee={confirmedFees.serviceFee}
                total={confirmedFees.total}
                courtDetail={hoursWord(confirmed.hours)}
                totalLabel="Total paid"
              />
            </div>
          ) : (
            <p className="text-sm font-bold">{peso(confirmed.amount)}</p>
          )}
          <p className="text-sm text-ink">
            {confirmed.hours === 1 ? 'This hour now shows' : `These ${confirmed.hours} hours now show`} as Booked.
            No refunds.
          </p>
          {confirmed.payment_reference ?? confirmed.payment_ref ? (
            <p className="text-sm text-ink">
              Payment reference <span className="font-bold tabular-nums">{confirmed.payment_reference ?? confirmed.payment_ref}</span>
            </p>
          ) : null}
          {emailReceipt && emailReceipt.bookingId === confirmed.id ? (
            <p className="flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-800">
              <MailCheck size={18} className="shrink-0" aria-hidden />
              <span>{emailReceipt.text}</span>
            </p>
          ) : null}
          {venueOf(confirmed) ? <VenueWhere venue={venueOf(confirmed)!} directions /> : null}
          <p className="text-sm text-muted">Show this at the desk when you arrive.</p>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setConfirmed(null)
              setEmailReceipt(null)
              setBookingsFirst(false)
              setStep('pick')
            }}
          >
            Book another
          </button>
          <Link to={homeLink} className="text-link inline-flex min-h-12 items-center">
            {homeLabel}
          </Link>
        </section>
        )
      })() : null}

      {step === 'verify' && pending ? (
        <section className="enter-rise card mx-auto w-full max-w-2xl p-4 space-y-4">
          <h2 ref={stepHeading} tabIndex={-1} className="outline-none text-title font-semibold text-ink">Checkout</h2>
          {checkProblem ? (
            <p role="alert" className="notice notice-warn font-semibold">{checkProblem} Do not pay again.</p>
          ) : (
            <p role="status">Checking your payment… Do not pay again.</p>
          )}
          <div>
            <p className="font-bold text-ink">{courtNameOf(pending)} · {fmtDate(pending.start_at)}</p>
            <p className="text-sm text-ink">{timeRange(pending)} · {peso(pending.amount)}</p>
          </div>
          {venueOf(pending) ? <VenueWhere venue={venueOf(pending)!} /> : null}
          {reference ? <p className="break-all">Your reference number <strong>{reference}</strong></p> : null}
          <button
            type="button"
            className="btn-primary"
            disabled={checkingHold}
            aria-busy={checkingHold}
            onClick={() => checkAgain.current?.()}
          >
            {checkingHold ? <Loader2 className="animate-spin" size={18} aria-hidden /> : null}
            Check again
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={openBookings}
          >
            Back to my bookings
          </button>
        </section>
      ) : null}

      {step === 'pay' && pending ? (() => {
        const pendingFees = bookingFeeBreakdown(pending)
        return (
        <section className="enter-rise card mx-auto w-full max-w-2xl p-4 space-y-3">
          {confirmLeave ? (
            <div role="group" aria-labelledby="leave-checkout-question" className="notice notice-warn space-y-3">
              <p id="leave-checkout-question" className="text-body font-semibold text-ink">
                Have you already paid?
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  ref={stayButton}
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => {
                    setConfirmLeave(false)
                    referenceField.current?.focus()
                  }}
                >
                  I have paid. Keep these hours
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void releaseHours()}
                  disabled={busy}
                  aria-busy={busy}
                >
                  {busy ? 'Releasing hours…' : 'I have not paid. Release these hours'}
                </button>
              </div>
            </div>
          ) : null}
          <div className={confirmLeave ? undefined : '-mt-2 mb-1 flex items-center justify-between gap-3'}>
            {confirmLeave ? null : (
              <button
                type="button"
                className="min-h-12 text-body font-semibold text-brand-700 inline-flex items-center gap-1"
                onClick={() => setConfirmLeave(true)}
                disabled={busy}
              >
                <ChevronLeft size={18} aria-hidden /> Change time
              </button>
            )}
            <p className="text-body font-semibold text-muted">Checkout</p>
          </div>
          <h2 ref={stepHeading} tabIndex={-1} className="outline-none text-ink">
            <span className="block text-title font-semibold break-words">{courtNameOf(pending)}</span>{' '}
            <span className="block text-subtitle">
              {fmtDate(pending.start_at)} · <span className="whitespace-nowrap">{timeRange(pending)}</span>
            </span>
          </h2>
          {venueOf(pending) ? <VenueWhere venue={venueOf(pending)!} /> : null}

          <div className="border-t border-line pt-3">
            <FeeBreakdownList
              courtFee={pendingFees.courtFee}
              addons={pendingFees.addons}
              serviceFee={pendingFees.serviceFee}
              total={pendingFees.total}
              courtDetail={hoursWord(pending.hours)}
              totalLabel="Amount to pay"
              totalClassName="text-heading-2 font-extrabold text-ok"
            />
          </div>

          {holdEnds != null ? <HoldCountdown endsAt={holdEnds} /> : null}

          <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-body text-amber-950">
            <span className="font-extrabold">Bookings are non-refundable</span> and cannot be cancelled.
          </p>

          <div className="space-y-2">
            <h3 className="text-title font-extrabold text-ink">Who to pay</h3>
            {/* Paying a QR code shown on a website is a common scam pattern: say who gets the money. */}
            <p className="text-body text-ink">
              You pay <span className="font-extrabold">{summaryClubName ?? 'the club'}</span> directly. bRineLy never receives
              your money. Check that the account name below is the club’s before you send.
            </p>
            {(payMethods ?? []).map((m) => <PayMethodCard key={m.id} method={m} amount={pending.amount} />)}
          </div>

          <div className="space-y-2">
            <h3 className="text-title font-extrabold text-ink">How to pay</h3>
            <ol className="list-decimal space-y-1 pl-6 text-body text-ink marker:font-extrabold">
              <li>{payStepOne}</li>
              <li>
                Pay exactly <span className="font-extrabold">{peso(pending.amount)}</span>.
              </li>
              <li>Type the reference number {payApp} shows after you pay, then tap “I’ve paid”.</li>
            </ol>
            <p className="text-body text-muted">
              We hold these hours for {BOOKING_HOLD_MINUTES} minutes. If time runs out, they are released and you go back to the times.
              Once the club confirms your payment, {pending.hours === 1 ? 'this hour is' : `these ${pending.hours} hours are`} booked for you.
            </p>
          </div>

          <form className="space-y-3" noValidate onSubmit={(event) => void submitPayment(event)}>
            <div>
              <label className="label" htmlFor="checkout-reference">{referenceLabel}</label>
              <input
                ref={referenceField}
                id="checkout-reference"
                className="input text-lg tabular-nums tracking-wide sm:max-w-[400px]"
                value={reference}
                inputMode="numeric"
                placeholder="e.g. 1234 567 890123"
                onChange={(event) => {
                  setReference(event.target.value)
                  if (referenceError) setReferenceError(null)
                }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={60}
                aria-invalid={referenceError ? true : undefined}
                aria-describedby={referenceError ? 'checkout-reference-error checkout-reference-help' : 'checkout-reference-help'}
              />
              {referenceError ? (
                <p id="checkout-reference-error" className="mt-1 text-body font-semibold text-red-700">{referenceError}</p>
              ) : null}
              <p id="checkout-reference-help" className="mt-1 text-body text-muted">
                It is on your receipt in {payApp}, often called “Ref No.” Spaces are fine.
              </p>
            </div>

            {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}

            <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || confirmLeave} aria-busy={busy && !confirmLeave}>
              {busy && !confirmLeave ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="animate-spin" size={18} aria-hidden /> Sending…
                </span>
              ) : (
                'I’ve paid'
              )}
            </button>
          </form>
        </section>
        )
      })() : null}

      {step === 'waiting' && pending ? (() => {
        const waitingFees = bookingFeeBreakdown(pending)
        return (
        <section className="enter-rise card mx-auto w-full max-w-2xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-brand-800">
            <Hourglass size={22} className="shrink-0" aria-hidden />
            <h2 ref={stepHeading} tabIndex={-1} className="outline-none font-extrabold text-lg">Waiting for the club to confirm</h2>
          </div>
          <p className="text-subtitle text-ink">
            <span className="font-bold">Reference sent.</span> {summaryClubName ?? 'The club'} is checking your payment.
            You do not need to pay again.
          </p>
          {confirmEnds != null ? <ConfirmCountdown endsAt={confirmEnds} /> : null}
          {pending.payment_reference ? (
            <div>
              <p className="text-body text-muted">Your reference number</p>
              <p className="text-heading-3 font-extrabold tabular-nums tracking-wide break-all text-ink">{pending.payment_reference}</p>
            </div>
          ) : null}
          <div className="space-y-2 border-y border-line py-3">
            <div>
              <p className="text-subtitle font-bold break-words text-ink">{courtNameOf(pending)}</p>
              <p className="text-body text-ink">
                {fmtDate(pending.start_at)} · <span className="whitespace-nowrap">{timeRange(pending)}</span>
              </p>
            </div>
            {venueOf(pending) ? <VenueWhere venue={venueOf(pending)!} directions /> : null}
            <FeeBreakdownList
              courtFee={waitingFees.courtFee}
              addons={waitingFees.addons}
              serviceFee={waitingFees.serviceFee}
              total={waitingFees.total}
              courtDetail={hoursWord(pending.hours)}
              totalLabel="Amount sent"
            />
          </div>
          <p className="text-body text-muted">
            This screen updates by itself. You can leave this screen: your booking shows under My bookings as “Waiting for the club to confirm”.
          </p>
          <button
            type="button"
            className="btn-primary max-sm:w-full"
            onClick={openBookings}
          >
            See my bookings
          </button>
          <div className="flex flex-wrap gap-x-6">
            <Link to={homeLink} className="text-link inline-flex min-h-12 items-center">
              {homeLabel}
            </Link>
            <Link to="/member/notifications" className="text-link inline-flex min-h-12 items-center">
              Open notifications
            </Link>
          </div>
        </section>
        )
      })() : null}

      {step === 'pick' && clubMissing ? (
        <section className="card p-5 space-y-2">
          <h2 className="text-title font-semibold text-ink">This club is not taking bookings.</h2>
          <Link to="/clubs" className="text-link inline-flex min-h-12 items-center">
            See all clubs
          </Link>
        </section>
      ) : null}

      {step === 'pick' && !clubMissing ? (
        <>
          {notice ? (
            <section role="alert" className="notice notice-warn text-sm font-semibold text-amber-950">
              {noticeBody(notice)}
            </section>
          ) : null}
          {staffCannotBook ? (
            <p className="notice notice-warn text-body font-semibold">{NOT_A_PLAYER}</p>
          ) : null}
          <div className="px-1">
            <Link to="/clubs" className="inline-flex min-h-12 items-center font-semibold text-brand-800 underline underline-offset-2">
              Book at another club
            </Link>
          </div>

          {noCourts ? (
            <section className="enter-fade card p-5 space-y-2">
              <h2 className="text-title font-semibold text-ink">This club has not listed courts yet.</h2>
              <div className="flex flex-wrap gap-x-6">
                {clubPageLink}
                <Link to="/clubs" className="text-link inline-flex min-h-12 items-center">
                  See all clubs
                </Link>
              </div>
            </section>
          ) : (
            <div className="space-y-3 sm:space-y-4 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-6 lg:space-y-0">
              <div className="min-w-0 space-y-3 sm:space-y-4">
                {venues.length > 1 || selectedVenue ? (
                  <section className="card space-y-2 p-3" aria-label="Location">
                    {venues.length > 1 ? (
                      <div>
                        <label className="label px-1" htmlFor="member-book-venue">Venue</label>
                        <select
                          id="member-book-venue"
                          className="input"
                          value={venueId}
                          onChange={(event) => {
                            autoDateRef.current = 'done'
                            setVenueId(event.target.value)
                            setCourtId(null)
                            setStartHour(null)
                            setPickGone(null)
                          }}
                        >
                          {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
                        </select>
                      </div>
                    ) : null}
                    {selectedVenue ? <VenueWhere venue={selectedVenue} directions named={venues.length === 1} /> : null}
                  </section>
                ) : null}

                <section className="card p-3">
                  <p className="label px-1 mb-2">Date</p>
                  {/* A row of calendar days: phones scroll it sideways, wider screens share the row out. */}
                  <div className="day-strip" role="group" aria-label="Date">
                    {days.map((d) => (
                      <button
                        key={d.ymd}
                        type="button"
                        aria-label={d.label}
                        aria-pressed={dateYmd === d.ymd}
                        onClick={() => chooseDay(d.ymd)}
                        className="day-card"
                      >
                        <span className="day-card-name" aria-hidden="true">{d.name}</span>
                        <span className="day-card-date" aria-hidden="true">{d.date}</span>
                        <span className="day-card-month" aria-hidden="true">{d.month}</span>
                      </button>
                    ))}
                  </div>
                  {autoMovedTo === dateYmd && dayIndex > 0 ? (
                    <p role="status" className="mt-2 px-1 text-body text-muted">
                      No open hours are left today, so this shows {dayIndex === 1 ? 'tomorrow' : days[dayIndex].label}.
                    </p>
                  ) : null}
                </section>

                {/* The booking summary, which normally shows errors, is hidden in these two states. */}
                {loading || allOutOfService ? errorMessage : null}

                {loading ? (
                  <AvailabilityLoading />
                ) : allOutOfService ? (
                  <section className="enter-fade card p-5 space-y-2">
                    <h2 className="text-title font-semibold text-ink">No courts are open for booking right now.</h2>
                    <p className="text-body text-muted">Every court here is out of service. Check back later or try another club.</p>
                    <div className="flex flex-wrap gap-x-6">
                      {clubPageLink}
                      <Link to="/clubs" className="text-link inline-flex min-h-12 items-center">
                        See all clubs
                      </Link>
                    </div>
                  </section>
                ) : timesError && avail.length === 0 ? (
                  <section className="card p-4 space-y-3">
                    <p className="text-body font-semibold text-ink">We could not load the times for {dateLabel}.</p>
                    <button type="button" className="btn-secondary" onClick={() => void loadAvailability('changed')}>
                      Try again
                    </button>
                  </section>
                ) : (
                  <>
                    <section className="enter-fade card p-3 space-y-3">
                      <p className="label px-1">Court</p>
                      {hasCourtTypes ? (
                        <div role="group" aria-label="Indoor or outdoor courts" className="segmented">
                          {COURT_TYPE_CHOICES.map((choice) => (
                            <button
                              key={choice.value || 'all'}
                              type="button"
                              aria-pressed={typeFilter === choice.value}
                              onClick={() => chooseCourtType(choice.value)}
                            >
                              {choice.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {noShownCourtOpen ? (
                        <p role="status" className="px-1 text-body text-muted">
                          {shownCourts.length
                            ? `Every ${typeFilter} court here is out of service.`
                            : `No ${typeFilter} courts here.`}{' '}
                          Pick All to see every court.
                        </p>
                      ) : null}
                      {/* Two to a row only while one price fits; with a member rate too, each phone row is one court. */}
                      <div className={`grid grid-cols-1 gap-2 ${showsMemberRates ? 'sm:grid-cols-2' : 'min-[360px]:grid-cols-2'}`}>
                        {shownCourts.map(({ court }) => {
                          const outOfService = court.status === 'maintenance'
                          const chosen = !outOfService && courtId === court.id
                          return (
                            <button
                              key={court.id}
                              type="button"
                              disabled={outOfService}
                              aria-pressed={outOfService ? undefined : chosen}
                              onClick={() => {
                                setCourtId(court.id)
                                setNotice(null)
                                setPickGone(null)
                                setStartHour(null)
                              }}
                              className={`card relative flex min-h-14 flex-col justify-center py-3 pr-9 pl-3 text-left ${
                                outOfService
                                  ? 'bg-canvas! text-muted'
                                  : chosen
                                    ? 'border-brand-700! ring-1 ring-brand-700'
                                    : 'border-field!'
                              }`}
                            >
                              {chosen ? (
                                <Check size={18} className="absolute right-2 top-2 text-brand-700" aria-hidden />
                              ) : null}
                              <p className="font-semibold break-words text-ink">{court.name}</p>
                              {courtTypeLabel(court.court_type) ? (
                                <p className="text-body text-muted">{courtTypeLabel(court.court_type)}</p>
                              ) : null}
                              <p className={`text-body whitespace-nowrap tabular-nums ${outOfService ? 'text-muted' : 'text-ink'}`}>
                                {outOfService ? 'Out of service' : `${peso(courtRateFor(court, member))}/hr`}
                              </p>
                              {!outOfService && !isMember && court.member_rate != null && court.member_rate < court.hourly_rate ? (
                                <p className="text-body whitespace-nowrap tabular-nums text-brand-800">Members {peso(court.member_rate)}/hr</p>
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                    </section>

                    <section className="enter-fade card p-3">
                      <div className="mb-1 flex items-center justify-between gap-3 px-1">
                        <p className="min-w-0 text-subtitle font-semibold text-ink">
                          Available times · <span className="whitespace-nowrap">{dateLabel}</span>
                        </p>
                        <button
                          type="button"
                          className="btn-secondary shrink-0 gap-2"
                          aria-label="Refresh times"
                          aria-busy={refreshing}
                          onClick={() => void refreshTimes()}
                        >
                          <RefreshCw size={18} className={refreshing ? 'animate-spin' : undefined} aria-hidden />
                          Refresh
                        </button>
                      </div>
                      <p role="status" className={timesNote ? 'mb-1 px-1 text-body font-semibold text-ink' : undefined}>{timesNote}</p>
                      <p className="px-1 text-body text-muted">
                        Tap each hour you want, in a row. Tap a picked hour at either end to remove it.
                      </p>
                      {everyHourPassed ? (
                        <p className="mt-2 px-1 text-body text-muted">
                          {`Every hour on ${dateLabel} has passed. Try another day.`}
                        </p>
                      ) : dayFull ? (
                        <p className="notice notice-warn mt-2 text-body font-semibold">
                          No free hours on {dateLabel}. Try another day.
                        </p>
                      ) : passedBefore > 0 ? (
                        <p className="mt-2 px-1 text-body text-muted">
                          {`Hours before ${hourLabel(shownSlots[0].startHour)} have passed.`}
                        </p>
                      ) : null}
                      {(everyHourPassed || dayFull) && nextDay ? (
                        <button type="button" className="btn-secondary mt-3" onClick={() => chooseDay(nextDay.ymd)}>
                          {dayIndex === 0 ? 'See tomorrow' : `See ${nextDay.label}`}
                        </button>
                      ) : null}
                      {DAY_PARTS.map((part) => {
                        const partSlots = shownSlots.filter((slot) => slot.startHour >= part.from && slot.startHour < part.to)
                        if (partSlots.length === 0) return null
                        const headingId = `book-times-${part.id}`
                        return (
                          <div key={part.id} role="group" aria-labelledby={headingId} className="mt-3">
                            <h3 id={headingId} className="px-1 text-body font-semibold text-ink">
                              {part.name} <span className="font-normal text-muted">{part.range}</span>
                            </h3>
                            <div className="mt-2 grid grid-cols-3 sm:grid-cols-4 gap-2">
                              {partSlots.map((s) => {
                                const selected = selectionOk && s.startHour >= startHour && s.startHour < startHour + hours
                                const look = slotLook(s, {
                                  selected,
                                  // Any free hour can be tapped: the length comes from how many are picked.
                                  freeHours: freeHoursFrom(s.startHour, 1),
                                  wanted: 1,
                                  own: myHoursOnCourt.get(s.startHour) ?? null,
                                })
                                const face = (
                                  <>
                                    <span className="text-subtitle font-semibold tabular-nums">{hourLabel(s.startHour)}</span>
                                    {look.word ? (
                                      <span className="inline-flex items-center gap-1 text-sm">
                                        {look.Icon ? <look.Icon size={12} aria-hidden /> : null}
                                        {look.word}
                                      </span>
                                    ) : null}
                                  </>
                                )
                                const cellClass = `flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-xl border px-1 py-1.5 text-center ${look.tone}`
                                // Hours that cannot start a booking are plain text, not faded buttons,
                                // so "Booked" stays easy to read.
                                return look.pickable ? (
                                  <button
                                    key={s.startHour}
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => pickSlot(s.startHour)}
                                    className={cellClass}
                                  >
                                    {face}
                                  </button>
                                ) : (
                                  <div key={s.startHour} className={cellClass}>
                                    {face}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </section>
                    {selectionOk && (availableAddons.length > 0 || (addonChangeNotice && addonChangeNotice.length > 0)) ? (
                      <section aria-labelledby="booking-addons-title" className="enter-fade card p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h2 id="booking-addons-title" className="text-title font-semibold text-ink">Add-ons (optional)</h2>
                            <p className="text-body text-muted">Choose extras for your booking, or skip to pay for the court only.</p>
                          </div>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={skipAddons}
                          >
                            Skip
                          </button>
                        </div>
                        {addonChangeNotice && addonChangeNotice.length > 0 ? (
                          <div role="alert" className="notice notice-warn space-y-1">
                            <p className="font-semibold">Add-on prices or stock changed before your hold started:</p>
                            <ul className="list-disc pl-5 text-body space-y-0.5">
                              {addonChangeNotice.map((msg, i) => <li key={i}>{msg}</li>)}
                            </ul>
                            <p className="text-body font-semibold">Review your updated total below, then tap Continue to hold your slot.</p>
                          </div>
                        ) : null}
                        {availableAddons.length > 0 ? (
                          <ul className="divide-y divide-line border-y border-line">
                            {availableAddons.map((addon) => {
                              const qty = selectedAddonQty[addon.addon_id] ?? 0
                              const outOfStock = addon.available_stock != null && addon.available_stock <= 0
                              const maxQty = addon.available_stock != null ? addon.available_stock : 20
                              const lineTotal = qty > 0 ? addonLineTotal(addon, qty, hours) : 0
                              return (
                                <li key={addon.addon_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <p className="text-subtitle font-semibold text-ink">{addon.name}</p>
                                    <p className="text-body text-muted">
                                      {addonPriceLabel(addon.price, addon.unit)}
                                      {addon.unit === 'per_hour' ? ` · charged for ${hoursWord(hours)}` : ''}
                                    </p>
                                    {addon.description ? <p className="text-caption text-muted">{addon.description}</p> : null}
                                    {addon.stock_limit != null ? (
                                      <p className={`text-caption font-semibold ${outOfStock ? 'text-red-700' : 'text-brand-800'}`}>
                                        {outOfStock ? 'Out of stock for this time' : `${addon.available_stock} available for this time`}
                                      </p>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    {qty > 0 ? (
                                      <span className="mr-1 text-body font-semibold tabular-nums text-ink">{peso(lineTotal)}</span>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="btn-secondary min-h-10 min-w-10 px-3!"
                                      aria-label={`Decrease ${addon.name}`}
                                      disabled={qty <= 0 || busy}
                                      onClick={() => setAddonQty(addon, qty - 1)}
                                    >
                                      −
                                    </button>
                                    <span className="min-w-[2ch] text-center text-subtitle font-semibold tabular-nums text-ink" aria-live="polite">
                                      {qty}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn-secondary min-h-10 min-w-10 px-3!"
                                      aria-label={`Increase ${addon.name}`}
                                      disabled={outOfStock || qty >= maxQty || busy}
                                      onClick={() => setAddonQty(addon, qty + 1)}
                                    >
                                      +
                                    </button>
                                  </div>
                                </li>
                              )
                            })}
                          </ul>
                        ) : null}
                      </section>
                    ) : null}
                  </>
                )}
              </div>

              {loading || allOutOfService ? null : (
                <aside aria-labelledby="booking-summary-title" className="enter-fade card p-4 space-y-3 lg:sticky lg:top-28">
                  <h2 id="booking-summary-title" className="text-title font-semibold text-ink">Your booking</h2>
                  <dl className="space-y-2 text-body">
                    {summaryClubName ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Club</dt>
                        <dd className="text-right font-semibold text-ink">{summaryClubName}</dd>
                      </div>
                    ) : null}
                    {selectedVenue ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Location</dt>
                        <dd className="text-right">
                          <span className="block font-semibold text-ink">{selectedVenue.name}</span>
                          {placeLine(selectedVenue) ? (
                            <span className="block text-muted">{placeLine(selectedVenue)}</span>
                          ) : null}
                        </dd>
                      </div>
                    ) : null}
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Court</dt>
                      <dd className="text-right font-semibold text-ink">{selectedCourt?.court.name ?? 'Choose a court'}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Date</dt>
                      <dd className="text-right font-semibold text-ink">{dateLabel}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Time</dt>
                      <dd className="text-right font-semibold text-ink" aria-live={wideScreen ? 'polite' : undefined}>{selectionLabel}</dd>
                    </div>
                  </dl>
                  <div className="border-t border-line pt-2">
                    {selectionOk ? (
                      <FeeBreakdownList
                        courtFee={quote.courtFee}
                        addons={quote.addons}
                        serviceFee={quote.serviceFee}
                        total={quote.total}
                        courtDetail={selectedCourt ? `${peso(rate)} × ${hoursWord(hours)}` : undefined}
                        totalLabel="Total to pay"
                      />
                    ) : (
                      <>
                        {priceLine ? <p className="text-body tabular-nums text-ink">{priceLine}</p> : null}
                        <p id={wideScreen ? 'book-pick-hint' : undefined} className="text-body font-semibold text-ink">{pickHint}</p>
                      </>
                    )}
                  </div>
                  <p className="text-body text-muted">
                    {isMember ? 'You pay the member rate where a court has one.' : 'You pay the regular rate. Members pay less where a court has a member rate.'}
                  </p>
                  {selectionOk ? (
                    <p className="text-sm font-semibold text-amber-900">No refund once booked.</p>
                  ) : null}

                  {/* On phones these show in the bottom bar, next to the Continue button. */}
                  {wideScreen || !showContinue ? <>{pickGoneMessage}{errorMessage}</> : null}

                  {staffCannotBook ? null : payMethodsFailed ? (
                    <section role="alert" className="notice notice-error">
                      <p className="font-semibold">We could not load how to pay this club.</p>
                      <p className="mt-1 text-sm">Check your connection, then try again.</p>
                      <button type="button" className="btn-secondary mt-3" onClick={() => void loadPayMethods()}>
                        Try again
                      </button>
                    </section>
                  ) : payMethods && payMethods.length === 0 ? (
                    <p className="notice notice-warn font-semibold">This club hasn&apos;t set up online payment yet (GCash, Maya or a QR code). Ask the desk to reserve.</p>
                  ) : (
                    <>
                      {wideScreen ? (
                        <button
                          type="button"
                          className="btn-primary w-full"
                          disabled={continueDisabled}
                          aria-busy={busy}
                          aria-describedby={pickHint ? 'book-pick-hint' : undefined}
                          onClick={() => void goPay()}
                        >
                          {busy ? 'Holding slot…' : selectionOk ? `${continueLabel} · ${peso(total)}` : continueLabel}
                        </button>
                      ) : null}
                      {!user ? (
                        <p className="text-sm text-muted">
                          You log in before you pay. The {BOOKING_HOLD_MINUTES} minutes to pay start after that.
                        </p>
                      ) : null}
                    </>
                  )}
                </aside>
              )}

              {/* Phones: the pick and Continue stay in view at the bottom of the screen, above the
                  app's menu. The bar sticks within the times, so it never covers Your bookings. */}
              {!wideScreen && showContinue && !loading && !allOutOfService ? (
                <div
                  role="region"
                  aria-label="Your pick"
                  className={`sticky z-30 -mx-4 border-t border-line bg-white px-4 pt-3 md:-mx-6 md:px-6 ${
                    navHeight ? 'pb-3' : 'pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]'
                  }`}
                  style={{ bottom: navHeight }}
                >
                  {pickGoneMessage}
                  {errorMessage ? <div className="mb-2">{errorMessage}</div> : null}
                  {/* The pick has the whole width, so nothing is cut off; the total sits beside Continue. */}
                  <p className="text-body tabular-nums text-ink" aria-live="polite">
                    {selectionOk ? (
                      <>
                        {days[dayIndex]?.label ?? dateLabel} · {selectedCourt?.court.name ?? 'Court'} ·{' '}
                        <span className="font-semibold whitespace-nowrap">
                          {compactRange(hourLabel(startHour), hourLabel(startHour + hours))}
                        </span>
                      </>
                    ) : priceLine}
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <div className={selectionOk ? 'shrink-0' : 'min-w-0'} aria-live="polite">
                      {selectionOk ? (
                        <>
                          <p className="text-body text-muted">Total</p>
                          <p className="text-subtitle font-semibold whitespace-nowrap tabular-nums text-ink">{peso(total)}</p>
                        </>
                      ) : (
                        <p id="book-pick-hint" className="text-body font-semibold text-ink">{pickHint}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      className={`btn-primary ${selectionOk ? 'min-w-0' : 'shrink-0 max-[359px]:shrink'}`}
                      disabled={continueDisabled}
                      aria-busy={busy}
                      aria-describedby={selectionOk ? undefined : 'book-pick-hint'}
                      onClick={() => void goPay()}
                    >
                      {busy ? 'Holding slot…' : continueLabel}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {bookingsFirst ? null : bookingsList}
        </>
      ) : null}
    </>
  )

  if (visitorFrame) {
    return (
      <PublicFrame title={pageTitle} back={backToClub}>
        {content}
      </PublicFrame>
    )
  }

  return (
    <AppShell role={user?.role ?? 'member'}>
      <AppHeader title={pageTitle} right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-3 sm:space-y-4">
        {content}
      </main>
    </AppShell>
  )
}
