import { describe, expect, it } from 'vitest'
import { analyticsWindowForSelection, buildClubAnalytics, buildPlatformAnalytics } from './analytics'
import type { ClubAnalytics } from './analytics'
import { clubAnalyticsCsv, clubAnalyticsFilename, platformAnalyticsCsv, platformAnalyticsFilename } from './analyticsCsv'

const NOW = new Date('2026-12-07T04:15:00Z') // 2026-12-07 12:15 PHT
const period = { from: '2026-12-01', to: '2026-12-02', days: 2, kind: 'custom' as const }
const totals = {
  charges: 1000.46, bookings: 2, hours: 3, open_hours: 40, new_members: 1, new_players: 0, cancellations: 0, avg_booking: 500.23, commission: 30,
}

const club: ClubAnalytics = {
  period,
  previous_period: { from: '2026-11-29', to: '2026-11-30', days: 2, kind: 'custom' },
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
  it('has metadata, PH export timestamp, ISO dates, one row per day and a Total row', () => {
    const lines = clubAnalyticsCsv(club, 'Rally, "Point"', NOW).split('\r\n')
    expect(lines).toContain('Club,"Rally, ""Point"""')
    expect(lines).toContain('Period,Custom range')
    expect(lines).toContain('From,2026-12-01')
    expect(lines).toContain('To,2026-12-02')
    expect(lines).toContain('Compared with,2026-11-29 to 2026-11-30')
    expect(lines).toContain('Exported at,2026-12-07 12:15 PHT')
    const header = lines.indexOf('Date,Charges recorded (PHP),Bookings,Court hours booked,New members,Cancelled and no-shows,Platform fees (PHP)')
    expect(header).toBeGreaterThan(0)
    expect(lines.slice(header + 1)).toEqual([
      '2026-12-01,400,1,1,0,0,15',
      '2026-12-02,600.46,1,2,1,0,15',
      'Total,1000.46,2,3,1,0,30',
    ])
  })

  it('formats timestamped filename as brinely-club-analytics-<from>-to-<to>-exported-<date-time>.csv', () => {
    expect(clubAnalyticsFilename(club, NOW)).toBe('brinely-club-analytics-2026-12-01-to-2026-12-02-exported-2026-12-07-1215.csv')
  })

  it('exports 24 hourly rows plus a Total row for Last 24 hours with PH timestamps', () => {
    const now = new Date('2026-12-16T02:30:00Z') // 2026-12-16 10:30 PHT
    const window = analyticsWindowForSelection({ kind: '24h' }, now)
    const data = buildClubAnalytics({
      window,
      now,
      venues: [{ id: 'v1', name: 'Main', open_hour: 6, close_hour: 22, is_active: true }],
      courts: [{ id: 'c1', name: 'Court 1', status: 'available', venue_id: 'v1' }],
      transactions: [
        { amount: 500, type: 'booking', venue_id: 'v1', created_at: '2026-12-15T16:45:00Z' },
        { amount: 300, type: 'booking', venue_id: 'v1', created_at: '2026-12-16T02:15:00Z' },
      ],
      bookings: [],
      members: [],
      commissions: [{ commission_amount: 15, created_at: '2026-12-15T16:45:00Z' }],
      incompleteNotes: ['Platform fee records could not be loaded.'],
    })

    expect(clubAnalyticsFilename(data, now)).toBe(
      'brinely-club-analytics-2026-12-15-1030-to-2026-12-16-1030-exported-2026-12-16-1030.csv',
    )
    const lines = clubAnalyticsCsv(data, 'Club One', now).split('\r\n')
    expect(lines).toContain('From,2026-12-15 10:30 PHT')
    expect(lines).toContain('To,2026-12-16 10:30 PHT')
    expect(lines).toContain('Hours,24')
    expect(lines).toContain('Exported at,2026-12-16 10:30 PHT')
    expect(lines).toContain('Note,Platform fee records could not be loaded.')
    const header = lines.indexOf('Hour (PHT),Charges recorded (PHP),Bookings,Court hours booked,New members,Cancelled and no-shows,Platform fees (PHP)')
    expect(header).toBeGreaterThan(0)
    const body = lines.slice(header + 1)
    expect(body).toHaveLength(25) // 24 hourly rows + 1 Total row
    expect(body[24]).toBe('Total,800,0,0,0,0,15')
  })

  it('includes PH timestamps for Month to date in filename and metadata', () => {
    const now = new Date('2026-12-16T02:30:00Z') // 2026-12-16 10:30 PHT
    const window = analyticsWindowForSelection({ kind: 'mtd' }, now)
    const data = buildClubAnalytics({
      window,
      now,
      venues: [],
      courts: [],
      transactions: [],
      bookings: [],
      members: [],
      commissions: [],
    })
    expect(clubAnalyticsFilename(data, now)).toBe(
      'brinely-club-analytics-2026-12-01-0000-to-2026-12-16-1030-exported-2026-12-16-1030.csv',
    )
    const csv = clubAnalyticsCsv(data, 'Club One', now)
    expect(csv).toContain('From,2026-12-01 00:00 PHT')
    expect(csv).toContain('To,2026-12-16 10:30 PHT')
    expect(csv).toContain('Compared with,2026-11-01 00:00 PHT to 2026-11-16 10:30 PHT')
  })
})

describe('platform analytics CSV', () => {
  const data = buildPlatformAnalytics({
    window: { current: period, previous: { from: '2026-11-29', to: '2026-11-30', days: 2, kind: 'custom' } },
    clubs: [{ club_id: 'c1', name: '=Evil Club', status: 'active', created_at: '2026-12-01T02:00:00Z' }],
    ledger: [{ club_id: 'c1', club_name: '=Evil Club', gross_amount: 500, commission_amount: 15, created_at: '2026-12-01T02:00:00Z' }],
    requests: [],
  })

  it('lists days, total row and clubs, with formula text made safe and no member columns', () => {
    const csv = platformAnalyticsCsv(data, NOW)
    expect(csv).toContain('Exported at,2026-12-07 12:15 PHT')
    expect(csv).toContain('Date,Court charges recorded (PHP),Platform fees (PHP),Charge lines,New clubs,Owner requests')
    expect(csv).toContain('2026-12-01,500,15,1,1,0')
    expect(csv).toContain('Total,500,15,1,1,0')
    expect(csv).toContain("'=Evil Club,500,15,1")
    expect(csv.toLowerCase()).not.toContain('email')
    expect(platformAnalyticsFilename(data, NOW)).toBe('brinely-platform-analytics-2026-12-01-to-2026-12-02-exported-2026-12-07-1215.csv')
  })

  it('exports 24 hourly rows + Total row for platform Last 24 hours', () => {
    const now = new Date('2026-12-16T02:30:00Z')
    const window = analyticsWindowForSelection({ kind: '24h' }, now)
    const hourlyData = buildPlatformAnalytics({
      window,
      clubs: [],
      ledger: [{ club_id: 'c1', club_name: 'Alpha', gross_amount: 1200, commission_amount: 30, created_at: '2026-12-16T01:45:00Z' }],
      requests: [],
    })
    const lines = platformAnalyticsCsv(hourlyData, now).split('\r\n')
    const header = lines.indexOf('Hour (PHT),Court charges recorded (PHP),Platform fees (PHP),Charge lines,New clubs,Owner requests')
    expect(header).toBeGreaterThan(0)
    const blankAfter = lines.indexOf('', header)
    expect(blankAfter - (header + 1)).toBe(25) // 24 hourly rows + Total row
    expect(lines[blankAfter - 1]).toBe('Total,1200,30,1,0,0')
  })
})
