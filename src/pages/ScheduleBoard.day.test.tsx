import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Court, PublicClubDetail, ScheduleBlock, Venue } from '../types'
import { localRangeISO } from '../types'
import { StaffBoard, TvBoard } from './ScheduleBoard'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, activeClub: null, clubs: [], switchClub: vi.fn(), signOut: vi.fn() }),
}))

vi.mock('../lib/api', () => ({
  api: {
    publicClub: vi.fn(), publicClubDetail: vi.fn(), publicDaySchedule: vi.fn(),
    daySchedule: vi.fn(), listVenues: vi.fn(), listCourts: vi.fn(),
  },
}))

import { api } from '../lib/api'

const DAY = '2026-12-14'
const NEXT_DAY = '2026-12-15'
/** An instant on DAY at a Philippine wall-clock time. */
const at = (hour: number, minute = 0) => new Date(new Date(localRangeISO(DAY, hour, 1).start_at).getTime() + minute * 60000)

const club: PublicClubDetail = {
  slug: 'rally-point-gensan', name: 'Rally Point Gensan', city: null, address: null,
  venues: [{
    id: 'v-main', name: 'Main Hall', open_hour: 0, close_hour: 24, address: null, city: null, latitude: null, longitude: null,
    courts: [{ id: 'c-a', name: 'Court A', hourly_rate: 500, member_rate: null, in_service: true }],
  }],
}
const venues = [
  { id: 'v-main', name: 'Main Hall', open_hour: 0, close_hour: 24 },
  { id: 'v-lagao', name: 'Lagao', open_hour: 0, close_hour: 24 },
] as Venue[]
const court = { id: 'c-a', venue_id: 'v-main', name: 'Court A', status: 'available', hourly_rate: 500 } as Court

function block(id: string, title: string, startHour: number, hours: number, extra: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return {
    id, kind: 'booking', court_id: 'c-a', court_name: 'Court A', venue_id: 'v-main', title,
    subtitle: 'online', status: 'confirmed', ...localRangeISO(DAY, startHour, hours), ...extra,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const renderTv = () => render(
  <MemoryRouter initialEntries={['/board/tv/rally-point-gensan']}>
    <Routes><Route path="/board/tv/:slug" element={<TvBoard />} /></Routes>
  </MemoryRouter>,
)
const renderDesk = () => render(<MemoryRouter><StaffBoard /></MemoryRouter>)
const grid = () => screen.getByRole('region', { name: 'Courts by hour' })
/** Let the promises behind a load settle while timers are faked. */
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env
const deviceZone = env.TZ

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(at(18, 20))
  vi.mocked(api.publicClub).mockReset().mockResolvedValue({ id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan' })
  vi.mocked(api.publicClubDetail).mockReset().mockResolvedValue(club)
  vi.mocked(api.publicDaySchedule).mockReset().mockResolvedValue([])
  vi.mocked(api.daySchedule).mockReset().mockResolvedValue([])
  vi.mocked(api.listVenues).mockReset().mockResolvedValue(venues)
  vi.mocked(api.listCourts).mockReset().mockResolvedValue([court])
})
afterEach(() => {
  vi.useRealTimers()
  if (deviceZone === undefined) delete env.TZ
  else env.TZ = deviceZone
})

describe('a booking of several hours', () => {
  it('is one entry that covers each of its hours', async () => {
    vi.mocked(api.daySchedule).mockResolvedValue([block('three', 'Mia Member', 19, 3), block('one', 'Jonah Cruz', 22, 1)])
    renderDesk()
    await settle()
    const three = within(grid()).getAllByText('Mia Member')
    expect(three).toHaveLength(1)
    const entry = three[0].closest<HTMLElement>('[data-block]')
    expect(entry).toHaveTextContent('7:00 PM – 10:00 PM')
    expect(entry?.dataset.hours).toBe('19-22')
    expect(within(grid()).getByText('Jonah Cruz').closest<HTMLElement>('[data-block]')?.dataset.hours).toBe('22-23')
  })

  it('stays on the TV board while it is under way, after its first hour has scrolled off', async () => {
    vi.mocked(api.publicDaySchedule).mockResolvedValue([block('long', 'Reserved', 14, 6), block('over', 'Earlier', 14, 2)])
    renderTv()
    await settle()
    expect(grid()).not.toHaveTextContent('4:00 PM')
    const entry = within(grid()).getByText('Reserved').closest<HTMLElement>('[data-block]')
    expect(entry).toHaveTextContent('2:00 PM – 8:00 PM')
    expect(entry?.dataset.hours).toBe('17-20')
    expect(within(grid()).queryByText('Earlier')).toBeNull()
  })

  it('that runs past midnight fills the rest of this day only', async () => {
    vi.mocked(api.daySchedule).mockResolvedValue([block('late', 'Late Guest', 23, 2), block('early', 'Early Guest', -1, 2)])
    renderDesk()
    await settle()
    expect(within(grid()).getByText('Late Guest').closest<HTMLElement>('[data-block]')?.dataset.hours).toBe('23-24')
    expect(within(grid()).getByText('Early Guest').closest<HTMLElement>('[data-block]')?.dataset.hours).toBe('0-1')
  })

  it('never hides another entry for the same court and time', async () => {
    vi.mocked(api.daySchedule).mockResolvedValue([block('a', 'First Guest', 19, 2), block('b', 'Second Guest', 20, 1)])
    renderDesk()
    await settle()
    const [a, b] = ['First Guest', 'Second Guest'].map((name) => within(grid()).getByText(name).closest<HTMLElement>('[data-block]')!)
    expect(a.style.left).not.toBe(b.style.left)
  })
})

describe('held hours', () => {
  it('read as held on the desk board, apart from confirmed ones', async () => {
    vi.mocked(api.daySchedule).mockResolvedValue([
      block('sure', 'Mia Member', 19, 1),
      block('held', 'Jonah Cruz', 20, 1, { status: 'pending_payment', subtitle: 'Payment sent · waiting for the club' }),
    ])
    renderDesk()
    await settle()
    const held = within(grid()).getByText('Jonah Cruz').closest('[data-block]')
    expect(held).toHaveTextContent('Held')
    expect(held).toHaveClass('schedule-held')
    const sure = within(grid()).getByText('Mia Member').closest('[data-block]')
    expect(sure).not.toHaveTextContent('Held')
    expect(sure).not.toHaveClass('schedule-held')
    expect(screen.getByText('Payment sent · waiting for the club')).toBeInTheDocument()
  })
})

describe('the board date', () => {
  it('moves on at Philippine midnight on the TV, whatever the device time zone', async () => {
    env.TZ = 'America/Los_Angeles'
    vi.setSystemTime(at(23, 59))
    vi.mocked(api.publicDaySchedule).mockImplementation(async (day) => [block(day, day === DAY ? 'Old day' : 'New day', day === DAY ? 23 : 24, 1)])
    renderTv()
    await settle()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Monday, December 14')
    expect(screen.getAllByText('Old day').length).toBeGreaterThan(0)
    await settle(61000)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tuesday, December 15')
    expect(vi.mocked(api.publicDaySchedule).mock.lastCall?.[0]).toBe(NEXT_DAY)
    expect(screen.queryByText('Old day')).toBeNull()
  })

  it('never shows the old day under the new date when the new day fails to load', async () => {
    vi.setSystemTime(at(23, 59))
    vi.mocked(api.publicDaySchedule).mockImplementation(async (day) => {
      if (day !== DAY) throw new Error('offline')
      return [block('old', 'Old day', 23, 1)]
    })
    renderTv()
    await settle()
    expect(screen.getAllByText('Old day').length).toBeGreaterThan(0)
    await settle(61000)
    expect(screen.queryByText('Old day')).toBeNull()
    expect(screen.getByText("Couldn't update. Trying again.")).toBeInTheDocument()
  })

  it('follows today on the desk until someone picks a date, then keeps the picked date', async () => {
    vi.setSystemTime(at(23, 59))
    renderDesk()
    await settle()
    expect(screen.getByLabelText('Date')).toHaveValue(DAY)
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-12-20' } })
    await settle(61000)
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-20')
    expect(vi.mocked(api.daySchedule).mock.lastCall).toEqual(['2026-12-20', 'v-main'])
  })

  it('keeps a hand-picked date even when it was today', async () => {
    vi.setSystemTime(at(23, 59))
    renderDesk()
    await settle()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-12-20' } })
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: DAY } })
    await settle(61000)
    expect(screen.getByLabelText('Date')).toHaveValue(DAY)
  })
})

describe('late answers', () => {
  it('do not replace a newer date or venue', async () => {
    renderDesk()
    await settle()
    const slowDate = deferred<ScheduleBlock[]>()
    const slowVenue = deferred<ScheduleBlock[]>()
    vi.mocked(api.daySchedule).mockImplementation((day, venue) => {
      if (day === NEXT_DAY) return slowDate.promise
      if (venue === 'v-main') return slowVenue.promise
      return Promise.resolve([block('fresh', 'Fresh answer', 48 + 9, 1, { venue_id: 'v-lagao' })])
    })
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: NEXT_DAY } })
    await settle()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-12-16' } })
    await settle()
    fireEvent.change(screen.getByLabelText('Venue'), { target: { value: 'v-lagao' } })
    await settle()
    expect(screen.getAllByText('Fresh answer').length).toBeGreaterThan(0)
    slowDate.resolve([block('late-date', 'Late date', 33, 1)])
    slowVenue.resolve([block('late-venue', 'Late venue', 57, 1)])
    await settle()
    expect(screen.queryByText('Late date')).toBeNull()
    expect(screen.queryByText('Late venue')).toBeNull()
    expect(screen.getAllByText('Fresh answer').length).toBeGreaterThan(0)
  })
})

describe('the desk board today', () => {
  it('opens near the current hour with the whole day still in the grid', async () => {
    renderDesk()
    await settle()
    // One 64px row per hour; 6:20 PM opens with 5 PM at the top.
    expect(grid().scrollTop).toBe(17 * 64)
    expect(grid()).toHaveTextContent('12:00 AM')
    grid().scrollTop = 0
    await settle(30000)
    expect(grid().scrollTop).toBe(0)
  })

  it('opens another day from its first hour', async () => {
    renderDesk()
    await settle()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: NEXT_DAY } })
    await settle()
    expect(grid().scrollTop).toBe(0)
  })

  it('folds what is over into "Earlier today" on the phone list', async () => {
    vi.mocked(api.daySchedule).mockResolvedValue([block('done', 'Morning Guest', 8, 1), block('now', 'Now Guest', 18, 1), block('next', 'Next Guest', 20, 1)])
    renderDesk()
    await settle()
    const earlier = screen.getByText('Earlier today (1)').closest('details')!
    expect(earlier.open).toBe(false)
    expect(within(earlier).getByText('Morning Guest')).toBeInTheDocument()
    expect(within(earlier).queryByText('Now Guest')).toBeNull()
  })
})

it('says only "Reserved" on the public TV, for held and confirmed hours alike', async () => {
  vi.mocked(api.publicDaySchedule).mockResolvedValue([block('h', 'Reserved', 19, 1, { status: 'pending_payment', subtitle: 'pending_payment' })])
  renderTv()
  await settle()
  expect(within(grid()).getByText('Reserved')).toBeInTheDocument()
  expect(grid()).not.toHaveTextContent('Held')
})
