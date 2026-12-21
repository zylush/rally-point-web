import { csvFilename, toCsv, type CsvCell } from './csv'
import { phDay, type ClubAnalytics, type PlatformAnalytics } from './analytics'

/**
 * CSV text for what the analytics pages show. Dates are ISO (YYYY-MM-DD, Philippine calendar days)
 * and amounts are plain pesos with no symbol, so spreadsheets can sum them. Nothing here reads
 * anything the page does not already hold, and the platform file carries no member details.
 */

const peso = (n: number) => Math.round(n * 100) / 100

/** Today's Philippine date for the filename. */
export function exportDay(now: Date = new Date()): string {
  return phDay(now)
}

export function clubAnalyticsFilename(data: ClubAnalytics, now: Date = new Date()): string {
  return csvFilename('club-analytics', data.period.days, exportDay(now))
}

export function platformAnalyticsFilename(data: PlatformAnalytics, now: Date = new Date()): string {
  return csvFilename('platform-analytics', data.period.days, exportDay(now))
}

export function clubAnalyticsCsv(data: ClubAnalytics, clubName: string | undefined, now: Date = new Date()): string {
  const { current: cur, previous: prev } = data
  const rows: CsvCell[][] = [
    ['Club analytics'],
    ['Club', clubName ?? ''],
    ['From', data.period.from],
    ['To', data.period.to],
    ['Days', data.period.days],
    ['Exported on', exportDay(now)],
    ['Amounts are in PHP. Days are Philippine calendar days.'],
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
  ]
  return toCsv(rows)
}

export function platformAnalyticsCsv(data: PlatformAnalytics, now: Date = new Date()): string {
  const { current: cur, previous: prev } = data
  const rows: CsvCell[][] = [
    ['Platform analytics'],
    ['From', data.period.from],
    ['To', data.period.to],
    ['Days', data.period.days],
    ['Exported on', exportDay(now)],
    ['Amounts are in PHP. Days are Philippine calendar days. Totals only: no member or contact details.'],
    ...(data.ledger_capped ? [['Note', 'Only the latest 1,000 ledger lines were read, so the earliest days may be missing.']] : []),
    [],
    ['Summary', 'This period', 'Previous period'],
    ['Court charges recorded (PHP)', peso(cur.gross), peso(prev.gross)],
    ['Platform fees (PHP)', peso(cur.commission), peso(prev.commission)],
    ['Charge lines', cur.lines, prev.lines],
    ['New clubs', cur.new_clubs, prev.new_clubs],
    ['Owner requests', cur.requests, prev.requests],
    [],
    ['Date', 'Court charges recorded (PHP)', 'Platform fees (PHP)', 'Charge lines', 'New clubs', 'Owner requests'],
    ...data.by_day.map((day) => [day.day, peso(day.gross), peso(day.commission), day.lines, day.new_clubs, day.requests]),
    [],
    ['Club', 'Court charges recorded (PHP)', 'Platform fees (PHP)', 'Charge lines'],
    ...data.top_clubs.map((club) => [club.name, peso(club.gross), peso(club.commission), club.lines]),
  ]
  return toCsv(rows)
}
