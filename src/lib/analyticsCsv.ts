import { slugPart, toCsv, type CsvCell } from './csv'
import {
  ANALYTICS_PRESET_LABELS,
  formatPhFilenameStamp,
  formatPhHourBucket,
  formatPhTimestamp,
  isTimestampedRange,
  phDay,
  type ClubAnalytics,
  type DayRange,
  type PlatformAnalytics,
} from './analytics'

/**
 * CSV text for what the analytics pages show. Dates and times are always Philippine time
 * (Asia/Manila, UTC+8) regardless of device timezone, and amounts are plain pesos with no
 * symbol so spreadsheets can sum them. Platform CSVs carry totals only (no member details).
 */

const peso = (n: number) => Math.round(n * 100) / 100

/** Today's Philippine date (YYYY-MM-DD). */
export function exportDay(now: Date = new Date()): string {
  return phDay(now)
}

/** Exact export date and time in Philippine time, e.g. "2026-12-16 10:30 PHT". */
export function exportTimestamp(now: Date = new Date()): string {
  return formatPhTimestamp(now)
}

function filenameBound(range: DayRange, bound: 'from' | 'to'): string {
  if (isTimestampedRange(range)) {
    const iso = bound === 'from' ? range.start_at : range.end_at
    if (iso) {
      const adjusted =
        bound === 'to' && range.end_exclusive && range.kind === 'mtd'
          ? new Date(Date.parse(iso) - 60_000)
          : iso
      return formatPhFilenameStamp(adjusted)
    }
  }
  return bound === 'from' ? range.from : range.to
}

function analyticsFilename(page: string, range: DayRange, now: Date = new Date()): string {
  const from = filenameBound(range, 'from')
  const to = filenameBound(range, 'to')
  const exported = formatPhFilenameStamp(now)
  return `brinely-${slugPart(page)}-${from}-to-${to}-exported-${exported}.csv`
}

/** `brinely-club-analytics-<from>-to-<to>-exported-<date-time>.csv` */
export function clubAnalyticsFilename(data: ClubAnalytics, now: Date = new Date()): string {
  return analyticsFilename('club-analytics', data.period, now)
}

/** `brinely-platform-analytics-<from>-to-<to>-exported-<date-time>.csv` */
export function platformAnalyticsFilename(data: PlatformAnalytics, now: Date = new Date()): string {
  return analyticsFilename('platform-analytics', data.period, now)
}

function rangeBoundText(range: DayRange, bound: 'from' | 'to'): string {
  if (isTimestampedRange(range)) {
    const iso = bound === 'from' ? range.start_at : range.end_at
    if (iso) {
      const adjusted =
        bound === 'to' && range.end_exclusive && range.kind === 'mtd'
          ? new Date(Date.parse(iso) - 60_000)
          : iso
      return formatPhTimestamp(adjusted)
    }
  }
  return bound === 'from' ? range.from : range.to
}

function periodTitle(range: DayRange): string {
  if (range.kind && range.kind in ANALYTICS_PRESET_LABELS) return ANALYTICS_PRESET_LABELS[range.kind]
  return `${range.days} days`
}

function comparisonText(range: DayRange): string {
  return `${rangeBoundText(range, 'from')} to ${rangeBoundText(range, 'to')}`
}

export function clubAnalyticsCsv(data: ClubAnalytics, clubName: string | undefined, now: Date = new Date()): string {
  const { current: cur, previous: prev } = data
  const isHourly = data.period.kind === '24h' && Array.isArray(data.by_hour) && data.by_hour.length > 0
  const notes = data.incomplete_notes ?? []

  const breakdownRows: CsvCell[][] = isHourly
    ? [
        ['Hour (PHT)', 'Charges recorded (PHP)', 'Bookings', 'Court hours booked', 'New members', 'Cancelled and no-shows', 'Platform fees (PHP)'],
        ...data.by_hour!.map((hour) => [
          formatPhHourBucket(hour.hour_start, hour.hour_end),
          peso(hour.charges),
          hour.bookings,
          hour.hours,
          hour.new_members,
          hour.cancellations,
          peso(hour.commission),
        ]),
        [
          'Total',
          peso(cur.charges),
          cur.bookings,
          cur.hours,
          cur.new_members + cur.new_players,
          cur.cancellations,
          peso(cur.commission),
        ],
      ]
    : [
        ['Date', 'Charges recorded (PHP)', 'Bookings', 'Court hours booked', 'New members', 'Cancelled and no-shows', 'Platform fees (PHP)'],
        ...data.by_day.map((day) => [
          day.day,
          peso(day.charges),
          day.bookings,
          day.hours,
          day.new_members,
          day.cancellations,
          peso(day.commission),
        ]),
        [
          'Total',
          peso(cur.charges),
          cur.bookings,
          cur.hours,
          cur.new_members + cur.new_players,
          cur.cancellations,
          peso(cur.commission),
        ],
      ]

  const rows: CsvCell[][] = [
    ['Club analytics'],
    ['Club', clubName ?? ''],
    ['Period', periodTitle(data.period)],
    ['From', rangeBoundText(data.period, 'from')],
    ['To', rangeBoundText(data.period, 'to')],
    ['Compared with', comparisonText(data.previous_period)],
    isHourly ? ['Hours', 24] : ['Days', data.period.days],
    ['Exported at', exportTimestamp(now)],
    ['Amounts are in PHP. Dates and times are Philippine time (Asia/Manila, UTC+8).'],
    ...notes.map((note) => ['Note', note]),
    [],
    ['Summary', 'This period', 'Previous period'],
    ['Charges recorded (PHP)', peso(cur.charges), peso(prev.charges)],
    ['Court hours booked', cur.hours, prev.hours],
    ['Open court hours', cur.open_hours, prev.open_hours],
    ['Bookings', cur.bookings, prev.bookings],
    ['Average booking (PHP)', peso(cur.avg_booking), peso(prev.avg_booking)],
    ['New members', cur.new_members, prev.new_members],
    ['New players', cur.new_players, prev.new_players],
    ['Cancelled and no-shows', cur.cancellations, prev.cancellations],
    ['Platform fees (PHP)', peso(cur.commission), peso(prev.commission)],
    [],
    ...breakdownRows,
  ]
  return toCsv(rows)
}

export function platformAnalyticsCsv(data: PlatformAnalytics, now: Date = new Date()): string {
  const { current: cur, previous: prev } = data
  const isHourly = data.period.kind === '24h' && Array.isArray(data.by_hour) && data.by_hour.length > 0
  const notes = data.incomplete_notes?.length
    ? data.incomplete_notes
    : data.ledger_capped
      ? ['Only the latest 1,000 ledger lines were read, so the earliest days may be missing.']
      : []

  const breakdownRows: CsvCell[][] = isHourly
    ? [
        ['Hour (PHT)', 'Court charges recorded (PHP)', 'Platform fees (PHP)', 'Charge lines', 'New clubs', 'Owner requests'],
        ...data.by_hour!.map((hour) => [
          formatPhHourBucket(hour.hour_start, hour.hour_end),
          peso(hour.gross),
          peso(hour.commission),
          hour.lines,
          hour.new_clubs,
          hour.requests,
        ]),
        ['Total', peso(cur.gross), peso(cur.commission), cur.lines, cur.new_clubs, cur.requests],
      ]
    : [
        ['Date', 'Court charges recorded (PHP)', 'Platform fees (PHP)', 'Charge lines', 'New clubs', 'Owner requests'],
        ...data.by_day.map((day) => [day.day, peso(day.gross), peso(day.commission), day.lines, day.new_clubs, day.requests]),
        ['Total', peso(cur.gross), peso(cur.commission), cur.lines, cur.new_clubs, cur.requests],
      ]

  const rows: CsvCell[][] = [
    ['Platform analytics'],
    ['Period', periodTitle(data.period)],
    ['From', rangeBoundText(data.period, 'from')],
    ['To', rangeBoundText(data.period, 'to')],
    ['Compared with', comparisonText(data.previous_period)],
    isHourly ? ['Hours', 24] : ['Days', data.period.days],
    ['Exported at', exportTimestamp(now)],
    ['Amounts are in PHP. Dates and times are Philippine time (Asia/Manila, UTC+8). Totals only: no member or contact details.'],
    ...notes.map((note) => ['Note', note]),
    [],
    ['Summary', 'This period', 'Previous period'],
    ['Court charges recorded (PHP)', peso(cur.gross), peso(prev.gross)],
    ['Platform fees (PHP)', peso(cur.commission), peso(prev.commission)],
    ['Charge lines', cur.lines, prev.lines],
    ['New clubs', cur.new_clubs, prev.new_clubs],
    ['Owner requests', cur.requests, prev.requests],
    [],
    ...breakdownRows,
    [],
    ['Club', 'Court charges recorded (PHP)', 'Platform fees (PHP)', 'Charge lines'],
    ...data.top_clubs.map((club) => [club.name, peso(club.gross), peso(club.commission), club.lines]),
  ]
  return toCsv(rows)
}
