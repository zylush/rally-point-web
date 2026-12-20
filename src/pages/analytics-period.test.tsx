import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { selectionKey, type AnalyticsSelection, type ClubAnalytics, type PlatformAnalytics } from '../lib/analytics'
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

const moneyByKey: Record<string, number> = {
  '24h': 240,
  '7d': 700,
  mtd: 1200,
  '30d': 3000,
  '90d': 9000,
  'custom:2026-11-01:2026-11-10': 5500,
}

const rangeByKey: Record<string, { from: string; to: string; prevFrom: string; prevTo: string; days: number }> = {
  '24h': { from: '2026-12-11', to: '2026-12-12', prevFrom: '2026-12-10', prevTo: '2026-12-11', days: 1 },
  '7d': { from: '2026-12-06', to: '2026-12-12', prevFrom: '2026-11-29', prevTo: '2026-12-05', days: 7 },
  mtd: { from: '2026-12-01', to: '2026-12-12', prevFrom: '2026-11-01', prevTo: '2026-11-12', days: 12 },
  '30d': { from: '2026-11-13', to: '2026-12-12', prevFrom: '2026-10-14', prevTo: '2026-11-12', days: 30 },
  '90d': { from: '2026-09-14', to: '2026-12-12', prevFrom: '2026-06-16', prevTo: '2026-09-13', days: 90 },
  'custom:2026-11-01:2026-11-10': { from: '2026-11-01', to: '2026-11-10', prevFrom: '2026-10-22', prevTo: '2026-10-31', days: 10 },
}

function clubFigures(selection: AnalyticsSelection, incompleteNotes?: string[]): ClubAnalytics {
  const key = selectionKey(selection)
  const r = rangeByKey[key] ?? rangeByKey['30d']
  const amount = moneyByKey[key] ?? 1000
  const totals = {
    charges: amount, bookings: 1, hours: 1, open_hours: 10, avg_booking: 1, new_members: 0, new_players: 0, cancellations: 0, commission: 0,
  }
  return {
    period: { from: r.from, to: r.to, days: r.days, kind: selection.kind },
    previous_period: { from: r.prevFrom, to: r.prevTo, days: r.days, kind: selection.kind },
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
    ...(incompleteNotes ? { incomplete_notes: incompleteNotes } : {}),
    source: 'server',
  } as unknown as ClubAnalytics
}

function platformFigures(selection: AnalyticsSelection, incompleteNotes?: string[]): PlatformAnalytics {
  const key = selectionKey(selection)
  const r = rangeByKey[key] ?? rangeByKey['30d']
  const amount = moneyByKey[key] ?? 1000
  const totals = { commission: 0, gross: amount, lines: 0, new_clubs: 0, requests: 0 }
  return {
    period: { from: r.from, to: r.to, days: r.days, kind: selection.kind },
    previous_period: { from: r.prevFrom, to: r.prevTo, days: r.days, kind: selection.kind },
    current: totals,
    previous: totals,
    by_day: [],
    top_clubs: [],
    clubs_by_status: [],
    requests_by_status: [],
    requests_by_city: [],
    ledger_capped: false,
    ...(incompleteNotes ? { incomplete_notes: incompleteNotes } : {}),
    source: 'server',
  } as unknown as PlatformAnalytics
}

const pages = [
  {
    name: 'Club analytics',
    read: apiMock.clubAnalytics,
    figures: clubFigures as (selection: AnalyticsSelection, incompleteNotes?: string[]) => unknown,
    page: () => <AdminAnalytics />,
  },
  {
    name: 'Platform analytics',
    read: apiMock.platformAnalytics,
    figures: platformFigures as (selection: AnalyticsSelection, incompleteNotes?: string[]) => unknown,
    page: () => <SuperadminPage section="analytics" />,
  },
]

/** A read that answers only when told to, per selection key. */
function heldReads(read: typeof apiMock.clubAnalytics, figures: (selection: AnalyticsSelection) => unknown) {
  const held = new Map<string, { resolve: () => void; reject: (reason: Error) => void }>()
  read.mockImplementation((selection: AnalyticsSelection) => {
    const key = selectionKey(selection)
    return new Promise((resolve, reject) => {
      held.set(key, { resolve: () => resolve(figures(selection)), reject })
    })
  })
  return {
    finish: (key: string) => act(async () => held.get(key)!.resolve()),
    fail: (key: string) => act(async () => held.get(key)!.reject(new Error('Offline'))),
  }
}

describe.each(pages)('$name period', ({ read, figures, page }) => {
  beforeEach(() => {
    apiMock.downloadCsv.mockReset()
    read.mockReset()
  })

  const open = () => render(<MemoryRouter>{page()}</MemoryRouter>)
  const csv = () => screen.getByRole('button', { name: 'Download CSV' })
  const shown = (key: string) => screen.queryByText(peso(moneyByKey[key]), { collapseWhitespace: false })

  it('never shows or downloads the old period under the new one, and shows active + comparison ranges', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    expect(csv()).toBeDisabled()
    await reads.finish('30d')
    expect(shown('30d')).toBeInTheDocument()
    expect(screen.getByText(/Nov 13 – Dec 12, 2026/)).toBeInTheDocument()
    expect(screen.getByText(/Compared with Oct 14 – Nov 12, 2026/)).toBeInTheDocument()
    expect(csv()).toBeEnabled()

    await user.click(screen.getByRole('radio', { name: 'Last 7 days' }))
    expect(shown('30d')).not.toBeInTheDocument()
    expect(screen.queryByText(/Nov 13/)).not.toBeInTheDocument()
    expect(csv()).toBeDisabled()
    await user.click(csv())
    expect(apiMock.downloadCsv).not.toHaveBeenCalled()

    await reads.finish('7d')
    expect(shown('7d')).toBeInTheDocument()
    await user.click(csv())
    expect(apiMock.downloadCsv).toHaveBeenCalledTimes(1)
    expect(apiMock.downloadCsv.mock.calls[0][0]).toContain('2026-12-06-to-2026-12-12-exported-')
    expect(apiMock.downloadCsv.mock.calls[0][1]).toContain('2026-12-06')
  })

  it('ignores a late answer for an earlier period', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    await user.click(screen.getByRole('radio', { name: 'Last 90 days' }))
    await user.click(screen.getByRole('radio', { name: 'Last 7 days' }))
    await reads.finish('7d')
    expect(shown('7d')).toBeInTheDocument()
    await reads.finish('90d')
    await reads.finish('30d')
    expect(shown('7d')).toBeInTheDocument()
    expect(shown('90d')).not.toBeInTheDocument()
    expect(shown('30d')).not.toBeInTheDocument()
    expect(csv()).toBeEnabled()
  })

  it('says so when a new period fails, without the old figures, and can try again', async () => {
    const user = userEvent.setup()
    const reads = heldReads(read, figures)
    open()
    await reads.finish('30d')
    await user.click(screen.getByRole('radio', { name: 'Last 90 days' }))
    await reads.fail('90d')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not load Last 90 days. Offline')
    expect(shown('30d')).not.toBeInTheDocument()
    expect(csv()).toBeDisabled()

    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    await reads.finish('90d')
    expect(shown('90d')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('supports Custom date range selection and indicates incomplete data clearly', async () => {
    const user = userEvent.setup()
    read.mockImplementation(async (selection: AnalyticsSelection) =>
      figures(selection, selection.kind === 'custom' ? ['Some optional records could not be loaded.'] : undefined),
    )
    open()
    await waitFor(() => expect(shown('30d')).toBeInTheDocument())

    await user.click(screen.getByRole('radio', { name: 'Custom range' }))
    const fromInput = screen.getByLabelText('From (PH date)')
    const toInput = screen.getByLabelText('To (PH date)')
    fireEvent.change(fromInput, { target: { value: '2026-11-01' } })
    fireEvent.change(toInput, { target: { value: '2026-11-10' } })
    await user.click(screen.getByRole('button', { name: 'Apply range' }))

    await waitFor(() => expect(shown('custom:2026-11-01:2026-11-10')).toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('This report is built on incomplete data:')
    expect(screen.getByRole('status')).toHaveTextContent('Some optional records could not be loaded.')
  })
})

describe('Platform analytics refresh', () => {
  it('keeps the figures of the same period but says when a refresh failed', async () => {
    const user = userEvent.setup()
    apiMock.platformAnalytics
      .mockReset()
      .mockResolvedValueOnce(platformFigures({ kind: '30d' }))
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(platformFigures({ kind: '30d' }))
    render(<MemoryRouter><SuperadminPage section="analytics" /></MemoryRouter>)
    const figure = () => screen.queryByText(peso(moneyByKey['30d']), { collapseWhitespace: false })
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
