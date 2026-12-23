/**
 * Dashboard and analytics figures for a club owner and for the platform superadmin.
 *
 * Everything here is pure: it takes rows the screens may already read and returns
 * one summary object. The same shapes come back from the server summary functions
 * (`admin_club_analytics`, `platform_analytics`), so a page renders either source.
 *
 * All periods and timestamps are computed in Philippine time (Asia/Manila, UTC+8
 * year-round, no DST), regardless of the user's device timezone.
 */
import type {
  Booking,
  BookingStatus,
  ClubStatus,
  Court,
  Member,
  OwnerCallRequest,
  OwnerCallStatus,
  PlatformClub,
  PlatformCommission,
  Transaction,
  TxType,
  Venue,
} from '../types'
import { appHour, ymdLocal } from '../types'

const PH_OFFSET_MS = 8 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export const ANALYTICS_PERIODS = [7, 30, 90] as const
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number]
export const DEFAULT_ANALYTICS_PERIOD: AnalyticsPeriod = 30

export const ANALYTICS_PRESETS = ['24h', '7d', 'mtd', '30d', '90d'] as const
export type AnalyticsPreset = (typeof ANALYTICS_PRESETS)[number]
export type AnalyticsPeriodKind = AnalyticsPreset | 'custom'
export const DEFAULT_ANALYTICS_PRESET: AnalyticsPreset = '30d'
export const MAX_CUSTOM_RANGE_DAYS = 366

export type AnalyticsSelection =
  | { kind: AnalyticsPreset }
  | { kind: 'custom'; from: string; to: string }

export const ANALYTICS_PRESET_LABELS: Record<AnalyticsPeriodKind, string> = {
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  mtd: 'Month to date',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  custom: 'Custom range',
}

/** Reads legacy numeric `?period=` values; anything else falls back to 30 days. */
export function parsePeriod(raw: string | null | undefined): AnalyticsPeriod {
  const n = Number(raw)
  return (ANALYTICS_PERIODS as readonly number[]).includes(n) ? (n as AnalyticsPeriod) : DEFAULT_ANALYTICS_PERIOD
}

/** Normalizes a preset/custom selection or legacy numeric period (7, 30, 90). */
export function normalizeSelection(input: AnalyticsSelection | AnalyticsPeriod): AnalyticsSelection {
  if (typeof input === 'number') {
    if (input === 7) return { kind: '7d' }
    if (input === 90) return { kind: '90d' }
    return { kind: '30d' }
  }
  return input
}

/** True when `raw` is a real YYYY-MM-DD calendar date. */
export function isValidYmd(raw: string | null | undefined): raw is string {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false
  const [y, m, d] = raw.split('-').map(Number)
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const check = new Date(Date.UTC(y, m - 1, d))
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d
}

/** Inclusive number of calendar days between two valid YYYY-MM-DD dates. */
export function inclusiveDaysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS) + 1
}

/** Validates a custom Philippine calendar date range. Returns an error message or null when valid. */
export function validateCustomRange(from: string | null | undefined, to: string | null | undefined): string | null {
  if (!from || !to) return 'Choose both a start date and an end date.'
  if (!isValidYmd(from) || !isValidYmd(to)) return 'Enter valid dates in YYYY-MM-DD format.'
  if (from > to) return 'Start date must be on or before end date.'
  const days = inclusiveDaysBetween(from, to)
  if (days > MAX_CUSTOM_RANGE_DAYS) {
    return `Choose a date range of ${MAX_CUSTOM_RANGE_DAYS} days or less.`
  }
  return null
}

/** Reads `?period=`, `?from=`, `?to=` from URL search params. */
export function parseAnalyticsSelection(params: URLSearchParams, now: Date = new Date()): AnalyticsSelection {
  const raw = params.get('period')?.trim().toLowerCase()
  if (raw === '24h') return { kind: '24h' }
  if (raw === '7d' || raw === '7') return { kind: '7d' }
  if (raw === 'mtd') return { kind: 'mtd' }
  if (raw === '30d' || raw === '30') return { kind: '30d' }
  if (raw === '90d' || raw === '90') return { kind: '90d' }
  if (raw === 'custom') {
    const from = params.get('from')?.trim() ?? ''
    const to = params.get('to')?.trim() ?? ''
    if (!validateCustomRange(from, to)) return { kind: 'custom', from, to }
    const today = phDay(now)
    return { kind: 'custom', from: addDays(today, -6), to: today }
  }
  return { kind: DEFAULT_ANALYTICS_PRESET }
}

/** Writes an AnalyticsSelection into a copy of URLSearchParams. */
export function selectionToSearchParams(selection: AnalyticsSelection, current: URLSearchParams): URLSearchParams {
  const copy = new URLSearchParams(current)
  copy.set('period', selection.kind)
  if (selection.kind === 'custom') {
    copy.set('from', selection.from)
    copy.set('to', selection.to)
  } else {
    copy.delete('from')
    copy.delete('to')
  }
  return copy
}

export function selectionKey(selection: AnalyticsSelection): string {
  return selection.kind === 'custom' ? `custom:${selection.from}:${selection.to}` : selection.kind
}

export function periodDescription(selection: AnalyticsSelection): string {
  if (selection.kind === 'custom') return `${selection.from} to ${selection.to}`
  return ANALYTICS_PRESET_LABELS[selection.kind]
}

// ---------------------------------------------------------------------------
// Philippine time helpers (UTC+8, independent of device timezone)
// ---------------------------------------------------------------------------

export interface PhDateTimeParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  ms: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Breaks an instant into Philippine (UTC+8) calendar and clock parts. */
export function phParts(iso: string | Date): PhDateTimeParts {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  const shifted = new Date(d.getTime() + PH_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    ms: shifted.getUTCMilliseconds(),
  }
}

/** The Philippine calendar day (YYYY-MM-DD) of an instant. */
export function phDay(iso: string | Date): string {
  return ymdLocal(typeof iso === 'string' ? new Date(iso) : iso)
}

/** UTC instant corresponding to midnight (00:00:00.000) Philippine time on YYYY-MM-DD. */
export function phMidnightIso(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, -8)).toISOString()
}

/** "2026-12-16 10:30 PHT" for CSV metadata and audit rows. */
export function formatPhTimestamp(iso: string | Date): string {
  const p = phParts(iso)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)} PHT`
}

/** "2026-12-16-1030" for timestamped CSV filenames in Philippine time. */
export function formatPhFilenameStamp(iso: string | Date): string {
  const p = phParts(iso)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}-${pad2(p.hour)}${pad2(p.minute)}`
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** "Dec 16, 2026, 10:30 AM" in Philippine time (device-timezone independent). */
export function formatPhDisplayDateTime(iso: string | Date, includeYear = true): string {
  const p = phParts(iso)
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  const ampm = p.hour < 12 ? 'AM' : 'PM'
  const datePart = includeYear ? `${MONTH_SHORT[p.month - 1]} ${p.day}, ${p.year}` : `${MONTH_SHORT[p.month - 1]} ${p.day}`
  return `${datePart}, ${hour12}:${pad2(p.minute)} ${ampm}`
}

/** "2026-12-15 10:30 – 11:30" (or with end date if it crosses midnight) for 24h hourly CSV rows. */
export function formatPhHourBucket(startIso: string, endIso: string): string {
  const s = phParts(startIso)
  const e = phParts(endIso)
  const startDate = `${s.year}-${pad2(s.month)}-${pad2(s.day)}`
  const endDate = `${e.year}-${pad2(e.month)}-${pad2(e.day)}`
  const startTime = `${pad2(s.hour)}:${pad2(s.minute)}`
  const endTime = `${pad2(e.hour)}:${pad2(e.minute)}`
  return startDate === endDate ? `${startDate} ${startTime} – ${endTime}` : `${startDate} ${startTime} – ${endDate} ${endTime}`
}

/** Short hour label for 24h bar charts, e.g. "10:30 AM". */
export function formatPhShortTime(iso: string): string {
  const p = phParts(iso)
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  const ampm = p.hour < 12 ? 'AM' : 'PM'
  return p.minute === 0 ? `${hour12} ${ampm}` : `${hour12}:${pad2(p.minute)} ${ampm}`
}

/** Adds whole days to a YYYY-MM-DD day key. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

/** Number of days in a calendar month (month is 1–12). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** Monday = 0 … Sunday = 6 for a YYYY-MM-DD day key. */
export function weekdayIndex(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
}

export interface DayRange {
  /** First Philippine calendar day, inclusive (YYYY-MM-DD). */
  from: string
  /** Last Philippine calendar day, inclusive (YYYY-MM-DD). */
  to: string
  days: number
  /** Exact ISO-8601 UTC start instant (inclusive). */
  start_at?: string
  /** Exact ISO-8601 UTC end instant (inclusive for 24h/mtd unless clamped, exclusive midnight for day ranges). */
  end_at?: string
  /** True when end_at is an exclusive upper bound (e.g. clamped month-end MTD previous period or whole-day range). */
  end_exclusive?: boolean
  kind?: AnalyticsPeriodKind
}

export interface AnalyticsWindow {
  current: DayRange
  previous: DayRange
}

/** The N days ending today (Philippine time), and the N days before them. */
export function analyticsWindow(days: number, now: Date = new Date()): AnalyticsWindow {
  const today = phDay(now)
  const from = addDays(today, -(days - 1))
  const prevFrom = addDays(from, -days)
  const prevTo = addDays(from, -1)
  const kind: AnalyticsPeriodKind | undefined = days === 7 ? '7d' : days === 30 ? '30d' : days === 90 ? '90d' : undefined
  return {
    current: {
      from,
      to: today,
      days,
      start_at: phMidnightIso(from),
      end_at: phMidnightIso(addDays(today, 1)),
      end_exclusive: true,
      kind,
    },
    previous: {
      from: prevFrom,
      to: prevTo,
      days,
      start_at: phMidnightIso(prevFrom),
      end_at: phMidnightIso(from),
      end_exclusive: true,
      kind,
    },
  }
}

/** Computes the exact Philippine-time current and comparison windows for any preset or custom range. */
export function analyticsWindowForSelection(input: AnalyticsSelection | AnalyticsPeriod, now: Date = new Date()): AnalyticsWindow {
  const selection = normalizeSelection(input)
  if (selection.kind === '7d') return analyticsWindow(7, now)
  if (selection.kind === '30d') return analyticsWindow(30, now)
  if (selection.kind === '90d') return analyticsWindow(90, now)

  if (selection.kind === '24h') {
    const curEndMs = now.getTime()
    const curStartMs = curEndMs - DAY_MS
    const prevEndMs = curStartMs
    const prevStartMs = curStartMs - DAY_MS
    const curStartIso = new Date(curStartMs).toISOString()
    const curEndIso = new Date(curEndMs).toISOString()
    const prevStartIso = new Date(prevStartMs).toISOString()
    const prevEndIso = new Date(prevEndMs).toISOString()
    return {
      current: {
        from: phDay(curStartIso),
        to: phDay(curEndIso),
        days: 1,
        start_at: curStartIso,
        end_at: curEndIso,
        end_exclusive: false,
        kind: '24h',
      },
      previous: {
        from: phDay(prevStartIso),
        to: phDay(prevEndIso),
        days: 1,
        start_at: prevStartIso,
        end_at: prevEndIso,
        end_exclusive: true,
        kind: '24h',
      },
    }
  }

  if (selection.kind === 'mtd') {
    const p = phParts(now)
    const curFrom = `${p.year}-${pad2(p.month)}-01`
    const curTo = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
    const curStartIso = phMidnightIso(curFrom)
    const curEndIso = now.toISOString()
    const curStartMs = Date.parse(curStartIso)
    const elapsedMs = Math.max(0, now.getTime() - curStartMs)

    const prevYear = p.month === 1 ? p.year - 1 : p.year
    const prevMonth = p.month === 1 ? 12 : p.month - 1
    const prevFrom = `${prevYear}-${pad2(prevMonth)}-01`
    const prevStartIso = phMidnightIso(prevFrom)
    const prevStartMs = Date.parse(prevStartIso)
    const prevMonthDays = daysInMonth(prevYear, prevMonth)

    // Compare against the same elapsed span of last month, clamped so it never enters the current month.
    const unclampedPrevEndMs = prevStartMs + elapsedMs
    if (unclampedPrevEndMs >= curStartMs) {
      const prevTo = `${prevYear}-${pad2(prevMonth)}-${pad2(prevMonthDays)}`
      return {
        current: {
          from: curFrom,
          to: curTo,
          days: p.day,
          start_at: curStartIso,
          end_at: curEndIso,
          end_exclusive: false,
          kind: 'mtd',
        },
        previous: {
          from: prevFrom,
          to: prevTo,
          days: prevMonthDays,
          start_at: prevStartIso,
          end_at: curStartIso,
          end_exclusive: true,
          kind: 'mtd',
        },
      }
    }

    const prevEndIso = new Date(unclampedPrevEndMs).toISOString()
    const prevTo = phDay(prevEndIso)
    return {
      current: {
        from: curFrom,
        to: curTo,
        days: p.day,
        start_at: curStartIso,
        end_at: curEndIso,
        end_exclusive: false,
        kind: 'mtd',
      },
      previous: {
        from: prevFrom,
        to: prevTo,
        days: inclusiveDaysBetween(prevFrom, prevTo),
        start_at: prevStartIso,
        end_at: prevEndIso,
        end_exclusive: false,
        kind: 'mtd',
      },
    }
  }

  // Custom date range
  if (selection.kind !== 'custom') return analyticsWindow(DEFAULT_ANALYTICS_PERIOD, now)
  const problem = validateCustomRange(selection.from, selection.to)
  if (problem) throw new Error(problem)
  const days = inclusiveDaysBetween(selection.from, selection.to)
  const prevFrom = addDays(selection.from, -days)
  const prevTo = addDays(selection.from, -1)
  return {
    current: {
      from: selection.from,
      to: selection.to,
      days,
      start_at: phMidnightIso(selection.from),
      end_at: phMidnightIso(addDays(selection.to, 1)),
      end_exclusive: true,
      kind: 'custom',
    },
    previous: {
      from: prevFrom,
      to: prevTo,
      days,
      start_at: phMidnightIso(prevFrom),
      end_at: phMidnightIso(selection.from),
      end_exclusive: true,
      kind: 'custom',
    },
  }
}

/** Every calendar day key from range.from through range.to, oldest first. */
export function daysIn(range: DayRange): string[] {
  const count = isValidYmd(range.from) && isValidYmd(range.to) && range.from <= range.to
    ? inclusiveDaysBetween(range.from, range.to)
    : range.days
  return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(range.from, i))
}

export function inRange(day: string, range: DayRange): boolean {
  return day >= range.from && day <= range.to
}

/** True when an instant falls inside a DayRange (using exact timestamps when present). */
export function instantInRange(iso: string, range: DayRange): boolean {
  if (range.start_at && range.end_at) {
    const ms = Date.parse(iso)
    const startMs = Date.parse(range.start_at)
    const endMs = Date.parse(range.end_at)
    if (Number.isNaN(ms) || Number.isNaN(startMs) || Number.isNaN(endMs)) return false
    const exclusive = range.end_exclusive ?? (range.kind !== '24h' && range.kind !== 'mtd')
    return ms >= startMs && (exclusive ? ms < endMs : ms <= endMs)
  }
  return inRange(phDay(iso), range)
}

/**
 * The instants that bound a range in Philippine time, for range-filtered reads.
 * When exact timestamps are present, returns them directly (adding 1ms when end_at is inclusive
 * so callers using `.lt(col, to)` still include events at the exact `end_at` instant).
 */
export function rangeInstants(range: DayRange): { from: string; to: string } {
  if (range.start_at && range.end_at) {
    const exclusive = range.end_exclusive ?? (range.kind !== '24h' && range.kind !== 'mtd')
    const to = exclusive ? range.end_at : new Date(Date.parse(range.end_at) + 1).toISOString()
    return { from: range.start_at, to }
  }
  return { from: phMidnightIso(range.from), to: phMidnightIso(addDays(range.to, 1)) }
}

/** True when the range should be shown with timestamps (24h and Month to date). */
export function isTimestampedRange(range: DayRange): boolean {
  return (range.kind === '24h' || range.kind === 'mtd') && Boolean(range.start_at && range.end_at)
}

/**
 * Human-readable range label in Philippine time.
 * - Calendar day ranges: "Nov 1 – Nov 30, 2026" (or "Dec 15, 2025 – Jan 13, 2026" across years)
 * - 24h / Month to date: "Dec 15, 2026, 10:30 AM – Dec 16, 2026, 10:30 AM PHT"
 */
export function rangeLabel(range: DayRange): string {
  if (isTimestampedRange(range) && range.start_at && range.end_at) {
    const endDisplayIso =
      range.end_exclusive && range.kind === 'mtd'
        ? new Date(Date.parse(range.end_at) - 60_000).toISOString()
        : range.end_at
    const s = phParts(range.start_at)
    const e = phParts(endDisplayIso)
    const sameYear = s.year === e.year
    return `${formatPhDisplayDateTime(range.start_at, !sameYear)} – ${formatPhDisplayDateTime(endDisplayIso, true)} PHT`
  }
  const fmt = (day: string, withYear: boolean) => {
    const [y, m, d] = day.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    })
  }
  const sameYear = range.from.slice(0, 4) === range.to.slice(0, 4)
  if (range.from === range.to) return fmt(range.to, true)
  return `${fmt(range.from, !sameYear)} – ${fmt(range.to, true)}`
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

export type TrendKind = 'up' | 'down' | 'same' | 'new' | 'none'

export interface Trend {
  kind: TrendKind
  /** Whole-percent change, always positive; 0 for same/new/none. */
  pct: number
}

/**
 * Change against the previous period. Nothing before and nothing now is "none";
 * nothing before but something now is "new"; under half a percent is "same".
 */
export function trend(current: number, previous: number): Trend {
  if (previous === 0) return current === 0 ? { kind: 'none', pct: 0 } : { kind: 'new', pct: 0 }
  const change = (current - previous) / Math.abs(previous)
  if (Math.abs(change) < 0.005) return { kind: 'same', pct: 0 }
  return { kind: change > 0 ? 'up' : 'down', pct: Math.round(Math.abs(change) * 100) }
}

/** A round axis maximum at or above `max`: 1, 2, 2.5, 5 or 10 times a power of ten. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(max))
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= max) return step * power
  }
  return 10 * power
}

export function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

// ---------------------------------------------------------------------------
// Club owner analytics
// ---------------------------------------------------------------------------

/** One day of a club's figures, for sparklines and the per-day chart. */
export interface ClubDay {
  day: string
  charges: number
  bookings: number
  hours: number
  new_members: number
  cancellations: number
  commission: number
}

/** One hour of a club's figures, for the Last 24 hours view and CSV. */
export interface ClubHour {
  hour_start: string
  hour_end: string
  charges: number
  bookings: number
  hours: number
  new_members: number
  cancellations: number
  commission: number
}

export interface ClubTotals {
  charges: number
  bookings: number
  hours: number
  /** Court hours the club was open for booking (in-service courts × venue hours × days). */
  open_hours: number
  new_members: number
  new_players: number
  /** Cancelled and no-show bookings. */
  cancellations: number
  /** Average amount of a booking that kept its hours. */
  avg_booking: number
  commission: number
}

export interface ClubAnalytics {
  period: DayRange
  previous_period: DayRange
  current: ClubTotals
  previous: ClubTotals
  by_day: ClubDay[]
  /** 24 rolling 1-hour slices when period.kind === '24h'. */
  by_hour?: ClubHour[]
  charges_by_type: { type: TxType; amount: number }[]
  charges_by_venue: { venue_id: string | null; name: string; amount: number }[]
  bookings_by_status: { status: BookingStatus; count: number }[]
  /** Booked hours per court in the current period, with the hours it was open. */
  courts: { court_id: string; name: string; venue_name: string; hours: number; open_hours: number }[]
  /** Booked hours by weekday (Mon = 0) and hour of day (0–23), current period. */
  busy_hours: number[][]
  /** Bookings paid through the club's GCash QR, against bookings made at the desk. */
  payment_split: { online: number; desk: number }
  /** Not tied to the period: how things stand today. */
  members: { active_members: number; ending_soon: number; players: number }
  /**
   * Coach booking requests for the club's coaches. Only the server summary can count
   * them (the coach tables are closed to direct reads), so browser totals give null.
   */
  coaching: { requests: number; previous_requests: number; accepted: number } | null
  /** Non-empty when the report was built from incomplete data (e.g. a failed optional read). */
  incomplete_notes?: string[]
  /** Where the figures came from; 'browser' totals are added up from rows on this device. */
  source: 'server' | 'browser'
}

export interface ClubAnalyticsInput {
  window: AnalyticsWindow
  transactions: Pick<Transaction, 'amount' | 'type' | 'venue_id' | 'created_at'>[]
  bookings: Pick<Booking, 'court_id' | 'start_at' | 'hours' | 'amount' | 'status' | 'payment_reference' | 'created_at'>[]
  members: Pick<Member, 'membership_type' | 'status' | 'join_date' | 'expiry_date' | 'created_at'>[]
  courts: Pick<Court, 'id' | 'name' | 'status' | 'venue_id'>[]
  venues: Pick<Venue, 'id' | 'name' | 'open_hour' | 'close_hour' | 'is_active'>[]
  commissions: Pick<PlatformCommission, 'commission_amount' | 'created_at'>[]
  incompleteNotes?: string[]
  now?: Date
}

/** Statuses whose hours stay taken on the court. */
const HELD: BookingStatus[] = ['confirmed', 'completed', 'no_show']
const TX_TYPES: TxType[] = ['booking', 'court_rental', 'extension', 'membership', 'walk_in', 'other']
const BOOKING_STATUSES: BookingStatus[] = ['confirmed', 'completed', 'pending_payment', 'cancelled', 'no_show']

function emptyDay(day: string): ClubDay {
  return { day, charges: 0, bookings: 0, hours: 0, new_members: 0, cancellations: 0, commission: 0 }
}

function emptyClubHour(hourStart: string, hourEnd: string): ClubHour {
  return { hour_start: hourStart, hour_end: hourEnd, charges: 0, bookings: 0, hours: 0, new_members: 0, cancellations: 0, commission: 0 }
}

function emptyTotals(): ClubTotals {
  return { charges: 0, bookings: 0, hours: 0, open_hours: 0, new_members: 0, new_players: 0, cancellations: 0, avg_booking: 0, commission: 0 }
}

/** The day a member joined: their join date, or the day the row was made. */
function joinDay(member: ClubAnalyticsInput['members'][number]): string {
  return member.join_date ? member.join_date.slice(0, 10) : phDay(member.created_at)
}

function hourBucketIndex(iso: string, startMs: number): number {
  const idx = Math.floor((Date.parse(iso) - startMs) / HOUR_MS)
  return Math.max(0, Math.min(23, idx))
}

/** Adds up a club's figures for the current and previous period from its rows. */
export function buildClubAnalytics(input: ClubAnalyticsInput): ClubAnalytics {
  const { window } = input
  const now = input.now ?? new Date()
  const today = phDay(now)
  const days = daysIn(window.current)
  const byDay = new Map(days.map((day) => [day, emptyDay(day)]))
  const cur = emptyTotals()
  const prev = emptyTotals()
  const useInstants = isTimestampedRange(window.current)
  const is24h = window.current.kind === '24h' && Boolean(window.current.start_at)
  const curStartMs = window.current.start_at ? Date.parse(window.current.start_at) : 0
  const byHour: ClubHour[] | undefined = is24h
    ? Array.from({ length: 24 }, (_, i) =>
        emptyClubHour(new Date(curStartMs + i * HOUR_MS).toISOString(), new Date(curStartMs + (i + 1) * HOUR_MS).toISOString()),
      )
    : undefined

  const periodOfInstant = (iso: string) => {
    if (useInstants) {
      if (instantInRange(iso, window.current)) return cur
      if (instantInRange(iso, window.previous)) return prev
      return null
    }
    const day = phDay(iso)
    return inRange(day, window.current) ? cur : inRange(day, window.previous) ? prev : null
  }
  const periodOfDay = (day: string) => (inRange(day, window.current) ? cur : inRange(day, window.previous) ? prev : null)

  const byType = new Map<TxType, number>()
  const venueNames = new Map(input.venues.map((venue) => [venue.id, venue.name]))
  const byVenue = new Map<string | null, number>()
  for (const tx of input.transactions) {
    const totals = periodOfInstant(tx.created_at)
    if (!totals) continue
    const amount = Number(tx.amount) || 0
    totals.charges += amount
    if (totals !== cur) continue
    const day = phDay(tx.created_at)
    const dayPoint = byDay.get(day)
    if (dayPoint) dayPoint.charges += amount
    if (byHour) byHour[hourBucketIndex(tx.created_at, curStartMs)].charges += amount
    byType.set(tx.type, (byType.get(tx.type) ?? 0) + amount)
    const venueKey = tx.venue_id ?? null
    byVenue.set(venueKey, (byVenue.get(venueKey) ?? 0) + amount)
  }

  const courtHours = new Map<string, number>()
  const busy = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  const byStatus = new Map<BookingStatus, number>()
  const heldAmount = { cur: 0, prev: 0 }
  const split = { online: 0, desk: 0 }
  for (const booking of input.bookings) {
    const totals = periodOfInstant(booking.start_at)
    if (!totals) continue
    const day = phDay(booking.start_at)
    const isCur = totals === cur
    if (isCur) byStatus.set(booking.status, (byStatus.get(booking.status) ?? 0) + 1)
    if (booking.status === 'cancelled' || booking.status === 'no_show') {
      totals.cancellations += 1
      if (isCur) {
        const dayPoint = byDay.get(day)
        if (dayPoint) dayPoint.cancellations += 1
        if (byHour) byHour[hourBucketIndex(booking.start_at, curStartMs)].cancellations += 1
      }
    }
    if (!HELD.includes(booking.status)) continue
    const hours = Number(booking.hours) || 0
    totals.bookings += 1
    totals.hours += hours
    if (isCur) heldAmount.cur += Number(booking.amount) || 0
    else heldAmount.prev += Number(booking.amount) || 0
    if (!isCur) continue
    const point = byDay.get(day)
    if (point) {
      point.bookings += 1
      point.hours += hours
    }
    if (byHour) {
      const hr = byHour[hourBucketIndex(booking.start_at, curStartMs)]
      hr.bookings += 1
      hr.hours += hours
    }
    courtHours.set(booking.court_id, (courtHours.get(booking.court_id) ?? 0) + hours)
    if (booking.payment_reference) split.online += 1
    else split.desk += 1
    const weekday = weekdayIndex(day)
    const startHour = appHour(booking.start_at)
    for (let h = 0; h < hours && startHour + h < 24; h++) busy[weekday][startHour + h] += 1
  }
  cur.avg_booking = cur.bookings ? Math.round((heldAmount.cur / cur.bookings) * 100) / 100 : 0
  prev.avg_booking = prev.bookings ? Math.round((heldAmount.prev / prev.bookings) * 100) / 100 : 0

  const venueHoursPerDay = new Map(
    input.venues.filter((venue) => venue.is_active).map((venue) => [venue.id, Math.max(0, venue.close_hour - venue.open_hour)]),
  )
  const inService = input.courts.filter((court) => court.status !== 'maintenance')
  const openPerDay = sum(inService.map((court) => venueHoursPerDay.get(court.venue_id ?? '') ?? 0))
  cur.open_hours = openPerDay * window.current.days
  prev.open_hours = openPerDay * window.previous.days

  let players = 0
  let activeMembers = 0
  let endingSoon = 0
  const soon = addDays(today, 7)
  for (const member of input.members) {
    const totals = is24h ? periodOfInstant(member.created_at) : periodOfDay(joinDay(member))
    if (totals) {
      if (member.membership_type) totals.new_members += 1
      else totals.new_players += 1
      if (totals === cur) {
        const day = is24h ? phDay(member.created_at) : joinDay(member)
        const dayPoint = byDay.get(day)
        if (dayPoint) dayPoint.new_members += 1
        if (byHour) byHour[hourBucketIndex(member.created_at, curStartMs)].new_members += 1
      }
    }
    if (!member.membership_type) {
      players += 1
      continue
    }
    const expiry = member.expiry_date?.slice(0, 10) ?? null
    if (member.status === 'active' && (!expiry || expiry >= today)) {
      activeMembers += 1
      if (expiry && expiry <= soon) endingSoon += 1
    }
  }

  for (const line of input.commissions) {
    const totals = periodOfInstant(line.created_at)
    if (!totals) continue
    const amount = Number(line.commission_amount) || 0
    totals.commission += amount
    if (totals === cur) {
      const dayPoint = byDay.get(phDay(line.created_at))
      if (dayPoint) dayPoint.commission += amount
      if (byHour) byHour[hourBucketIndex(line.created_at, curStartMs)].commission += amount
    }
  }

  const incomplete = input.incompleteNotes?.filter(Boolean) ?? []
  return {
    period: window.current,
    previous_period: window.previous,
    current: cur,
    previous: prev,
    by_day: days.map((day) => byDay.get(day)!),
    ...(byHour ? { by_hour: byHour } : {}),
    charges_by_type: TX_TYPES.filter((type) => byType.has(type)).map((type) => ({ type, amount: byType.get(type)! })),
    charges_by_venue: [...byVenue.entries()]
      .map(([venue_id, amount]) => ({ venue_id, name: venue_id ? venueNames.get(venue_id) ?? 'Other location' : 'No location', amount }))
      .sort((a, b) => b.amount - a.amount),
    bookings_by_status: BOOKING_STATUSES.filter((status) => byStatus.has(status)).map((status) => ({ status, count: byStatus.get(status)! })),
    courts: input.courts
      .map((court) => ({
        court_id: court.id,
        name: court.name,
        venue_name: venueNames.get(court.venue_id ?? '') ?? '',
        hours: courtHours.get(court.id) ?? 0,
        open_hours: court.status === 'maintenance' ? 0 : (venueHoursPerDay.get(court.venue_id ?? '') ?? 0) * window.current.days,
      }))
      .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name)),
    busy_hours: busy,
    payment_split: split,
    members: { active_members: activeMembers, ending_soon: endingSoon, players },
    coaching: null,
    ...(incomplete.length ? { incomplete_notes: incomplete } : {}),
    source: 'browser',
  }
}

/** Share of open court hours that were booked, 0–100, rounded. */
export function occupancyPct(hours: number, openHours: number): number {
  return openHours > 0 ? Math.round((hours / openHours) * 100) : 0
}

// ---------------------------------------------------------------------------
// Platform (superadmin) analytics — aggregates only, never member details
// ---------------------------------------------------------------------------

export interface PlatformDay {
  day: string
  gross: number
  commission: number
  lines: number
  new_clubs: number
  requests: number
}

export interface PlatformHour {
  hour_start: string
  hour_end: string
  gross: number
  commission: number
  lines: number
  new_clubs: number
  requests: number
}

export interface PlatformTotals {
  gross: number
  commission: number
  lines: number
  new_clubs: number
  requests: number
}

export interface PlatformAnalytics {
  period: DayRange
  previous_period: DayRange
  current: PlatformTotals
  previous: PlatformTotals
  by_day: PlatformDay[]
  /** 24 rolling 1-hour slices when period.kind === '24h'. */
  by_hour?: PlatformHour[]
  /** Clubs ranked by charges recorded in the current period. */
  top_clubs: { club_id: string; name: string; gross: number; commission: number; lines: number }[]
  clubs_by_status: { status: ClubStatus; count: number }[]
  /** Owner requests received in the current period, by where they stand now. */
  requests_by_status: { status: OwnerCallStatus; count: number }[]
  requests_by_city: { city: string; count: number }[]
  /** True when the ledger read was cut off, so older lines in the period may be missing. */
  ledger_capped: boolean
  /** Non-empty when the report was built from incomplete data. */
  incomplete_notes?: string[]
  source: 'server' | 'browser'
}

export interface PlatformAnalyticsInput {
  window: AnalyticsWindow
  clubs: Pick<PlatformClub, 'club_id' | 'name' | 'status' | 'created_at'>[]
  ledger: Pick<PlatformCommission, 'club_id' | 'club_name' | 'gross_amount' | 'commission_amount' | 'created_at'>[]
  requests: Pick<OwnerCallRequest, 'city' | 'status' | 'created_at'>[] | null
  ledgerLimit?: number
  incompleteNotes?: string[]
}

const CLUB_STATUSES: ClubStatus[] = ['active', 'provisioning', 'suspended']
const REQUEST_STATUSES: OwnerCallStatus[] = ['new', 'called', 'closed']

function emptyPlatformTotals(): PlatformTotals {
  return { gross: 0, commission: 0, lines: 0, new_clubs: 0, requests: 0 }
}

function emptyPlatformHour(hourStart: string, hourEnd: string): PlatformHour {
  return { hour_start: hourStart, hour_end: hourEnd, gross: 0, commission: 0, lines: 0, new_clubs: 0, requests: 0 }
}

export function buildPlatformAnalytics(input: PlatformAnalyticsInput): PlatformAnalytics {
  const { window } = input
  const days = daysIn(window.current)
  const byDay = new Map<string, PlatformDay>(
    days.map((day) => [day, { day, gross: 0, commission: 0, lines: 0, new_clubs: 0, requests: 0 }]),
  )
  const cur = emptyPlatformTotals()
  const prev = emptyPlatformTotals()
  const useInstants = isTimestampedRange(window.current)
  const is24h = window.current.kind === '24h' && Boolean(window.current.start_at)
  const curStartMs = window.current.start_at ? Date.parse(window.current.start_at) : 0
  const byHour: PlatformHour[] | undefined = is24h
    ? Array.from({ length: 24 }, (_, i) =>
        emptyPlatformHour(new Date(curStartMs + i * HOUR_MS).toISOString(), new Date(curStartMs + (i + 1) * HOUR_MS).toISOString()),
      )
    : undefined

  const periodOfInstant = (iso: string) => {
    if (useInstants) {
      if (instantInRange(iso, window.current)) return cur
      if (instantInRange(iso, window.previous)) return prev
      return null
    }
    const day = phDay(iso)
    return inRange(day, window.current) ? cur : inRange(day, window.previous) ? prev : null
  }

  const clubTotals = new Map<string, { club_id: string; name: string; gross: number; commission: number; lines: number }>()
  for (const line of input.ledger) {
    const totals = periodOfInstant(line.created_at)
    if (!totals) continue
    const gross = Number(line.gross_amount) || 0
    const commission = Number(line.commission_amount) || 0
    totals.gross += gross
    totals.commission += commission
    totals.lines += 1
    if (totals !== cur) continue
    const point = byDay.get(phDay(line.created_at))
    if (point) {
      point.gross += gross
      point.commission += commission
      point.lines += 1
    }
    if (byHour) {
      const hr = byHour[hourBucketIndex(line.created_at, curStartMs)]
      hr.gross += gross
      hr.commission += commission
      hr.lines += 1
    }
    const club = clubTotals.get(line.club_id) ?? { club_id: line.club_id, name: line.club_name, gross: 0, commission: 0, lines: 0 }
    club.gross += gross
    club.commission += commission
    club.lines += 1
    clubTotals.set(line.club_id, club)
  }

  const statusCounts = new Map<ClubStatus, number>()
  for (const club of input.clubs) {
    statusCounts.set(club.status, (statusCounts.get(club.status) ?? 0) + 1)
    const totals = periodOfInstant(club.created_at)
    if (!totals) continue
    totals.new_clubs += 1
    if (totals === cur) {
      const point = byDay.get(phDay(club.created_at))
      if (point) point.new_clubs += 1
      if (byHour) byHour[hourBucketIndex(club.created_at, curStartMs)].new_clubs += 1
    }
  }

  const requestStatus = new Map<OwnerCallStatus, number>()
  const requestCity = new Map<string, number>()
  for (const request of input.requests ?? []) {
    const totals = periodOfInstant(request.created_at)
    if (!totals) continue
    totals.requests += 1
    if (totals !== cur) continue
    const point = byDay.get(phDay(request.created_at))
    if (point) point.requests += 1
    if (byHour) byHour[hourBucketIndex(request.created_at, curStartMs)].requests += 1
    requestStatus.set(request.status, (requestStatus.get(request.status) ?? 0) + 1)
    const city = request.city?.trim() || 'Not given'
    requestCity.set(city, (requestCity.get(city) ?? 0) + 1)
  }

  const limit = input.ledgerLimit
  const ledgerCapped = limit != null && input.ledger.length >= limit
  const incomplete: string[] = [...(input.incompleteNotes?.filter(Boolean) ?? [])]
  if (ledgerCapped) {
    incomplete.push(`Only the latest ${limit.toLocaleString('en-PH')} ledger lines were read, so earlier entries in this period may be missing.`)
  }
  if (input.requests === null) {
    incomplete.push('Owner call requests could not be loaded, so owner request figures may be incomplete.')
  }

  return {
    period: window.current,
    previous_period: window.previous,
    current: cur,
    previous: prev,
    by_day: days.map((day) => byDay.get(day)!),
    ...(byHour ? { by_hour: byHour } : {}),
    top_clubs: [...clubTotals.values()].sort((a, b) => b.gross - a.gross || a.name.localeCompare(b.name)),
    clubs_by_status: CLUB_STATUSES.filter((status) => statusCounts.has(status)).map((status) => ({ status, count: statusCounts.get(status)! })),
    requests_by_status: REQUEST_STATUSES.filter((status) => requestStatus.has(status)).map((status) => ({ status, count: requestStatus.get(status)! })),
    requests_by_city: [...requestCity.entries()]
      .map(([city, count]) => ({ city, count }))
      .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city)),
    ledger_capped: ledgerCapped,
    ...(incomplete.length ? { incomplete_notes: incomplete } : {}),
    source: 'browser',
  }
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const txTypeLabel: Record<TxType, string> = {
  booking: 'Court bookings',
  court_rental: 'Desk court time',
  extension: 'Extensions',
  membership: 'Memberships',
  walk_in: 'Walk-ins',
  other: 'Other',
}

export const bookingStatusLabel: Record<BookingStatus, string> = {
  confirmed: 'Confirmed',
  completed: 'Played',
  pending_payment: 'Waiting for payment',
  cancelled: 'Cancelled',
  no_show: 'No-show',
}

export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
