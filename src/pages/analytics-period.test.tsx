import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClubAnalytics, PlatformAnalytics } from '../lib/analytics'
import { peso } from '../types'
import { AdminAnalytics } from './AdminAnalytics'
import { SuperadminPage } from './Superadmin'

const apiMock = vi.hoisted(() => ({
  clubAnalytics: vi.fn(),
  platformAnalytics: vi.fn(),
  downloadCsv: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', email: 'admin@example.com', full_name: 'Ada Admin', role: 'admin', created_at: '2026-09-01T00:00:00.000Z' },
    activeClub: { club_id: 'club-1', slug: 'club-one', name: 'Club One', role: 'admin' },
    clubs: [],
    switchClub: vi.fn(),
    signOut: vi.fn(),
  }),
}))

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: {
    clubAnalytics: apiMock.clubAnalytics,
    platformAnalytics: apiMock.platformAnalytics,
    platformClubs: async () => [], platformLedger: async () => [], platformRecentActions: async () => [],
    mySupportSessions: async () => [], platformOwnerCallRequests: async () => [], clubLogoLinks: async () => ({}),
    platformFeaturedClubs: async () => [],
  },
}))

vi.mock('../lib/csv', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/csv')>()),
  downloadCsv: apiMock.downloadCsv,
}))

// The first day tells the periods apart in the date range; the money figure tells them apart on the cards.
const firstDay: Record<number, string> = { 7: '2026-12-06', 30: '2026-11-13', 90: '2026-09-14' }
const money: Record<number, number> = { 7: 700, 30: 3000, 90: 9000 }

function clubFigures(days: number): ClubAnalytics {
  const totals = {
    charges: money[days], bookings: 1, hours: 1, open_hours: 10, avg_booking: 1, new_members: 0, new_players: 0, cancellations: 0, commission: 0,
  }
  return {
    period: { from: firstDay[days], to: '2026-12-12', days },
    previous_period: { from: firstDay[days], to: firstDay[days], days },
    current: totals,
    previous: totals,
    by_day: [],
    charges_by_type: [],
    charges_by_venue: [],
    bookings_by_status: [],
    payment_split: { online: 0, desk: 0 },
    busy_hours: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)),
    courts: [],
    members: { active_members: 0, ending_soon: 0, players: 0 },
    coaching: null,
    source: 'server',
  } as unknown as ClubAnalytics
}

function platformFigures(days: number): PlatformAnalytics {
  const totals = { commission: 0, gross: money[days], lines: 0, new_clubs: 0, requests: 0 }
  return {
    period: { from: firstDay[days], to: '2026-12-12', days },
    previous_period: { from: firstDay[days], to: firstDay[days], days },
    current: totals,
    previous: totals,
    by_day: [],
    top_clubs: [],
    clubs_by_status: [],
    requests_by_status: [],
    requests_by_city: [],
    ledger_capped: false,
    source: 'server',
  } as unknown as PlatformAnalytics
}

const pages = [
  {
    name: 'Club analytics',
    read: apiMock.clubAnalytics,
    figures: clubFigures as (days: number) => unknown,
    page: () => <AdminAnalytics />,
  },
  {
    name: 'Platform analytics',
    read: apiMock.platformAnalytics,
    figures: platformFigures as (days: number) => unknown,
    page: () => <SuperadminPage section="analytics" />,
  },
]

/** A read that answers only when told to, per period. */
function heldReads(read: typeof apiMock.clubAnalytics, figures: (days: number) => unknown) {
  const held = new Map<number, { resolve: () => void; reject: (reason: Error) => void }>()
  read.mockImplementation((days: number) => new Promise((resolve, reject) => {
    held.set(days, { resolve: () => resolve(figures(days)), reject })
  }))
  return {
    finish: (days: number) => act(async () => held.get(days)!.resolve()),
    fail: (days: number) => act(async () => held.get(days)!.reject(new Error('Offline'))),
  }
}

describe.each(pages)('$name period', ({ read, figures, page }) => {
  beforeEach(() => {
    apiMock.downloadCsv.mockReset()
    read.mockReset()
  })

  const open = () => render(<MemoryRouter>{page()}</MemoryRouter>)
  const csv = () => screen.getByRole('button', { name: 'Download CSV' })
  const shown = (days: number) => screen.queryByText(peso(money[days]), { collapseWhitespace: false })

  it('never shows or downloads the old period under the new one', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    expect(csv()).toBeDisabled()
    await reads.finish(30)
    expect(shown(30)).toBeInTheDocument()
    expect(csv()).toBeEnabled()

    await user.click(screen.getByRole('radio', { name: '7 days' }))
    expect(shown(30)).not.toBeInTheDocument()
    expect(screen.queryByText(/Nov 13/)).not.toBeInTheDocument()
    expect(csv()).toBeDisabled()
    await user.click(csv())
    expect(apiMock.downloadCsv).not.toHaveBeenCalled()

    await reads.finish(7)
    expect(shown(7)).toBeInTheDocument()
    await user.click(csv())
    expect(apiMock.downloadCsv).toHaveBeenCalledTimes(1)
    expect(apiMock.downloadCsv.mock.calls[0][0]).toContain('7')
    expect(apiMock.downloadCsv.mock.calls[0][1]).toContain('2026-12-06')
  })

  it('ignores a late answer for an earlier period', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    await user.click(screen.getByRole('radio', { name: '90 days' }))
    await user.click(screen.getByRole('radio', { name: '7 days' }))
    await reads.finish(7)
    expect(shown(7)).toBeInTheDocument()
    await reads.finish(90)
    await reads.finish(30)
    expect(shown(7)).toBeInTheDocument()
    expect(shown(90)).not.toBeInTheDocument()
    expect(shown(30)).not.toBeInTheDocument()
    expect(csv()).toBeEnabled()
  })

  it('says so when a new period fails, without the old figures, and can try again', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    await reads.finish(30)
    await user.click(screen.getByRole('radio', { name: '90 days' }))
    await reads.fail(90)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not load the last 90 days. Offline')
    expect(shown(30)).not.toBeInTheDocument()
    expect(csv()).toBeDisabled()

    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    await reads.finish(90)
    expect(shown(90)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('Platform analytics refresh', () => {
  it('keeps the figures of the same period but says when a refresh failed', async () => {
    const user = userEvent.setup()
    apiMock.platformAnalytics.mockReset().mockResolvedValueOnce(platformFigures(30)).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(platformFigures(30))
    render(<MemoryRouter><SuperadminPage section="analytics" /></MemoryRouter>)
    const figure = () => screen.queryByText(peso(money[30]), { collapseWhitespace: false })
    await waitFor(() => expect(figure()).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('These figures may be out of date. The refresh failed: Offline')
    expect(figure()).toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(figure()).toBeInTheDocument()
  })
})
