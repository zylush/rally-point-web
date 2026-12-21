import { describe, expect, it } from 'vitest'
import { buildPlatformAnalytics } from './analytics'
import type { ClubAnalytics } from './analytics'
import { clubAnalyticsCsv, clubAnalyticsFilename, platformAnalyticsCsv, platformAnalyticsFilename } from './analyticsCsv'

const NOW = new Date('2026-12-07T04:00:00Z')
const period = { from: '2026-12-01', to: '2026-12-02', days: 2 }
const totals = {
  charges: 1000, bookings: 2, hours: 3, open_hours: 40, new_members: 1, new_players: 2, cancellations: 0, avg_booking: 500, commission: 30,
}

const club: ClubAnalytics = {
  period,
  previous_period: { from: '2026-11-29', to: '2026-11-30', days: 2 },
  current: totals,
  previous: { ...totals, charges: 0, bookings: 0 },
  by_day: [
    { day: '2026-12-01', charges: 400, bookings: 1, hours: 1, new_members: 0, cancellations: 0, commission: 15 },
    { day: '2026-12-02', charges: 600.456, bookings: 1, hours: 2, new_members: 1, cancellations: 0, commission: 15 },
  ],
  charges_by_type: [],
  charges_by_venue: [],
  bookings_by_status: [],
  courts: [],
  busy_hours: [],
  payment_split: { online: 1, desk: 1 },
  members: { active_members: 0, ending_soon: 0, players: 0 },
  coaching: null,
  source: 'server',
}

describe('club analytics CSV', () => {
  it('has a header, ISO dates and one row per day', () => {
    const lines = clubAnalyticsCsv(club, 'Rally, "Point"', NOW).split('\r\n')
    expect(lines).toContain('Club,"Rally, ""Point"""')
    expect(lines).toContain('From,2026-12-01')
    expect(lines).toContain('Exported on,2026-12-07')
    const header = lines.indexOf('Date,Charges recorded (PHP),Bookings,Court hours booked,New members,Cancelled and no-shows,Platform fees (PHP)')
    expect(header).toBeGreaterThan(0)
    expect(lines.slice(header + 1)).toEqual(['2026-12-01,400,1,1,0,0,15', '2026-12-02,600.46,1,2,1,0,15'])
  })

  it('names the file by page, period and day', () => {
    expect(clubAnalyticsFilename(club, NOW)).toBe('brinely-club-analytics-2d-2026-12-07.csv')
  })
})

describe('platform analytics CSV', () => {
  const data = buildPlatformAnalytics({
    window: { current: period, previous: { from: '2026-11-29', to: '2026-11-30', days: 2 } },
    clubs: [{ club_id: 'c1', name: '=Evil Club', status: 'active', created_at: '2026-12-01T02:00:00Z' }],
    ledger: [{ club_id: 'c1', club_name: '=Evil Club', gross_amount: 500, commission_amount: 15, created_at: '2026-12-01T02:00:00Z' }],
    requests: [],
  })

  it('lists days and clubs, with formula text made safe and no member columns', () => {
    const csv = platformAnalyticsCsv(data, NOW)
    expect(csv).toContain('Date,Court charges recorded (PHP),Platform fees (PHP),Charge lines,New clubs,Owner requests')
    expect(csv).toContain('2026-12-01,500,15,1,1,0')
    expect(csv).toContain("'=Evil Club,500,15,1")
    expect(csv.toLowerCase()).not.toContain('email')
    expect(platformAnalyticsFilename(data, NOW)).toBe('brinely-platform-analytics-2d-2026-12-07.csv')
  })
})
