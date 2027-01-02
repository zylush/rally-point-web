import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Booking } from '../types'
import { localRangeISO } from '../types'
import { api } from './api'
import { setActiveClubId } from './clubContext'

type Row = Record<string, unknown>

/** A small stand-in for PostgREST: it applies the filters, the order, the limit and its own row cap. */
const live = vi.hoisted(() => {
  const clubId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const tables = new Map<string, Record<string, unknown>[]>()
  const selects: { table: string; columns: string }[] = []
  const state = { rowCap: 1000, failTable: '' }

  const from = (table: string) => {
    let rows = [...(tables.get(table) ?? [])]
    const orders: [string, boolean][] = []
    let range: [number, number] = [0, Infinity]
    const query: Record<string, unknown> = {}
    const step = (name: string, run: (...args: never[]) => void) => {
      query[name] = (...args: never[]) => {
        run(...args)
        return query
      }
    }
    step('setHeader', () => {})
    step('select', (columns: string) => selects.push({ table, columns }))
    step('eq', (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value) })
    step('in', (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])) })
    step('lt', (column: string, value: string) => { rows = rows.filter((row) => String(row[column]) < value) })
    step('gt', (column: string, value: string) => { rows = rows.filter((row) => String(row[column]) > value) })
    step('order', (column: string, options?: { ascending?: boolean }) => { orders.push([column, options?.ascending !== false]) })
    step('limit', (count: number) => { range = [0, count - 1] })
    step('range', (first: number, last: number) => { range = [first, last] })
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
      if (state.failTable === table) return Promise.resolve({ data: null, error: new Error(`${table} failed`) }).then(resolve, reject)
      rows.sort((a, b) => {
        for (const [column, up] of orders) {
          const order = String(a[column]).localeCompare(String(b[column]))
          if (order) return up ? order : -order
        }
        return 0
      })
      const data = rows.slice(range[0], range[1] + 1).slice(0, state.rowCap)
      return Promise.resolve({ data, error: null }).then(resolve, reject)
    }
    query.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null })
    query.single = query.maybeSingle
    return query
  }
  return { clubId, tables, selects, state, from }
})

vi.mock('./supabase', () => ({ isDemoMode: false, supabase: { from: live.from, rpc: vi.fn(async () => ({ data: [], error: null })) } }))

const DAY = '2026-12-14'
const court = { id: 'court-a', club_id: live.clubId, venue_id: 'venue-1', name: 'Court A' }

function booking(id: string, startHour: number, hours: number, extra: Row = {}): Row {
  return {
    id, club_id: live.clubId, venue_id: 'venue-1', court_id: court.id, member_id: 'member-1', session_id: null,
    ...localRangeISO(DAY, startHour, hours), hours, amount: '500.00', status: 'confirmed',
    payment_submitted_at: null, hold_expires_at: null, confirm_by: null, court, ...extra,
  }
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id)
const minutes = (count: number) => new Date(Date.now() + count * 60000).toISOString()

describe('live desk schedule for one day', () => {
  beforeEach(() => {
    live.tables.clear()
    live.selects.length = 0
    live.state.rowCap = 1000
    live.state.failTable = ''
    live.tables.set('clubs', [{ id: live.clubId, slug: 'club', name: 'Club', default_timezone: 'Asia/Manila', is_active: true }])
    live.tables.set('venues', [{ id: 'venue-1', club_id: live.clubId, name: 'Main Hall', is_active: true }, { id: 'venue-2', club_id: live.clubId, name: 'Lagao', is_active: true }])
    live.tables.set('member_roster', [{ id: 'member-1', club_id: live.clubId, full_name: 'Mia Member' }])
    setActiveClubId(live.clubId)
  })

  it('keeps today when the club has more than 100 later bookings', async () => {
    live.tables.set('bookings', [
      booking('today', 9, 1),
      ...Array.from({ length: 130 }, (_, i) => booking(`later-${i}`, 24 + i, 1)),
    ])
    const blocks = await api.daySchedule(DAY, 'venue-1')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ id: 'today', title: 'Mia Member', court_name: 'Court A', venue_name: 'Main Hall', status: 'confirmed', amount: 500 })
  })

  it('reads every page when a day has more rows than one answer holds', async () => {
    live.state.rowCap = 50
    live.tables.set('bookings', Array.from({ length: 120 }, (_, i) => booking(`b-${String(i).padStart(3, '0')}`, i % 24, 1)))
    expect(new Set(ids(await api.daySchedule(DAY))).size).toBe(120)
  })

  it('takes the Philippine day and the chosen venue only, with a booking that runs over midnight', async () => {
    live.tables.set('bookings', [
      booking('yesterday', -1, 1),
      booking('over-midnight', -1, 2),
      booking('first-hour', 0, 1),
      booking('last-hour', 23, 1),
      booking('tomorrow', 24, 1),
      booking('other-venue', 10, 1, { venue_id: 'venue-2' }),
      booking('other-club', 10, 1, { club_id: 'another-club' }),
    ])
    expect(ids(await api.daySchedule(DAY, 'venue-1'))).toEqual(['over-midnight', 'first-hour', 'last-hour'])
  })

  it('shows live holds and sent payments as held, and leaves out lapsed holds and cancelled bookings', async () => {
    live.tables.set('bookings', [
      booking('confirmed', 8, 1),
      booking('paying', 9, 1, { status: 'pending_payment', hold_expires_at: minutes(5) }),
      booking('sent', 10, 1, { status: 'pending_payment', hold_expires_at: minutes(-60), payment_submitted_at: minutes(-50), confirm_by: minutes(600) }),
      booking('unpaid-desk', 11, 1, { status: 'pending_payment' }),
      booking('lapsed', 12, 1, { status: 'pending_payment', hold_expires_at: minutes(-1) }),
      booking('cancelled', 13, 1, { status: 'cancelled' }),
      booking('played', 14, 1, { status: 'completed' }),
    ] satisfies Partial<Booking>[] as Row[])
    const blocks = await api.daySchedule(DAY)
    expect(blocks.map((block) => [block.id, block.status, block.subtitle])).toEqual([
      ['confirmed', 'confirmed', 'online'],
      ['paying', 'pending_payment', 'Held while the player pays'],
      ['sent', 'pending_payment', 'Payment sent · waiting for the club'],
      ['unpaid-desk', 'pending_payment', 'Not paid yet'],
      ['played', 'completed', 'online'],
    ])
  })

  it('shows a booking once when the player is already checked in to its session', async () => {
    live.tables.set('court_sessions', [{ ...booking('session-1', 9, 1), status: 'playing' }])
    live.tables.set('bookings', [booking('checked-in', 9, 1, { session_id: 'session-1' })])
    expect(ids(await api.daySchedule(DAY))).toEqual(['session-1'])
  })

  it('asks only for what the board shows, never payment references', async () => {
    live.tables.set('bookings', [booking('today', 9, 1, { payment_reference: 'SECRET-REF' })])
    const blocks = await api.daySchedule(DAY)
    const columns = live.selects.find((select) => select.table === 'bookings')?.columns ?? ''
    expect(columns).not.toMatch(/(^|,)\s*\*|payment_ref/)
    expect(JSON.stringify(blocks)).not.toContain('SECRET-REF')
  })

  it('shows an open play session on every court it reserves', async () => {
    const time = localRangeISO(DAY, 18, 2)
    const session = (id: string) => ({
      id, club_id: live.clubId, venue_id: 'venue-1', court_id: 'court-a', court, title: id, capacity: 8, fee: 0, status: 'open', ...time,
    })
    live.tables.set('open_plays', [session('two-courts'), { ...session('ended'), status: 'completed' }])
    live.tables.set('open_play_seat_counts', ['two-courts', 'ended'].map((id) => ({ open_play_id: id, club_id: live.clubId, seats_taken: 3 })))
    live.tables.set('public_schedule', ['a', 'b'].map((letter) => ({
      id: 'two-courts', club_id: live.clubId, venue_id: 'venue-1', kind: 'open_play',
      court_id: `court-${letter}`, court_name: `Court ${letter.toUpperCase()}`, ...time,
    })))
    const blocks = await api.daySchedule(DAY, 'venue-1')
    expect(blocks.map((block) => [block.id, block.court_id, block.court_name]).sort()).toEqual([
      ['ended', 'court-a', 'Court A'], ['two-courts', 'court-a', 'Court A'], ['two-courts', 'court-b', 'Court B'],
    ])
  })

  it('reports a failed read instead of an emptier day', async () => {
    live.state.failTable = 'bookings'
    await expect(api.daySchedule(DAY)).rejects.toThrow('bookings failed')
  })

  it('keeps a late rental on the public board after midnight, and no other day', async () => {
    const entry = (id: string, startHour: number, hours: number) => ({
      id, club_id: live.clubId, court_id: court.id, kind: 'session', title: 'In use', ...localRangeISO(DAY, startHour, hours),
    })
    live.tables.set('public_schedule', [entry('late-last-night', -1, 2), entry('yesterday', -3, 3), entry('today', 9, 1), entry('tomorrow', 24, 1)])
    expect(ids(await api.publicDaySchedule(DAY)).sort()).toEqual(['late-last-night', 'today'])
  })
})
