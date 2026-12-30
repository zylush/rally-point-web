import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClubFeeSummary } from '../lib/api'
import type { MyClub, PlatformFeeBill, PlatformFeeWeek, Profile } from '../types'
import { AdminHome } from './AdminHome'

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
  transactions: vi.fn(),
  clubAnalytics: vi.fn(),
  paymentsToConfirm: vi.fn(),
  bookingsBetween: vi.fn(),
  listCourts: vi.fn(),
  myClubFeeSummary: vi.fn(),
  coachMyProfiles: vi.fn(),
  currentWeek: vi.fn(),
  bills: vi.fn(),
}))

const adminUser: Profile = {
  id: 'user_admin',
  email: 'admin@brinely.info',
  full_name: 'Alex Admin',
  role: 'admin',
  phone: null,
  created_at: '2026-01-01T00:00:00.000Z',
}

const activeClub: MyClub = {
  club_id: 'club_1',
  slug: 'davao-club',
  name: 'Davao Pickleball Club',
  logo_url: null,
  role: 'admin',
}

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: adminUser,
    activeClub,
    clubs: [activeClub],
    switchClub: vi.fn(),
    signOut: vi.fn(),
  }),
}))

vi.mock('../lib/api', () => ({
  api: {
    stats: mocks.stats,
    transactions: mocks.transactions,
    clubAnalytics: mocks.clubAnalytics,
    paymentsToConfirm: mocks.paymentsToConfirm,
    bookingsBetween: mocks.bookingsBetween,
    listCourts: mocks.listCourts,
    myClubFeeSummary: mocks.myClubFeeSummary,
    coachMyProfiles: mocks.coachMyProfiles,
  },
}))

vi.mock('../lib/platformFeeApi', () => ({
  platformFeeApi: {
    currentWeek: mocks.currentWeek,
    bills: mocks.bills,
  },
}))

const baseFeeSummary: ClubFeeSummary = {
  total: 450,
  thisMonth: 180,
  bookingFee: 15,
  lines: 30,
}

const baseCurrentWeek: PlatformFeeWeek = {
  week_start: '2026-12-21',
  week_end: '2026-12-27',
  due_on: '2027-01-02',
  amount: 60,
  booking_count: 4,
}

function makeBill(overrides: Partial<PlatformFeeBill> = {}): PlatformFeeBill {
  return {
    id: 'bill_1',
    week_start: '2026-12-14',
    week_end: '2026-12-20',
    due_on: '2026-12-26',
    amount: 120,
    booking_count: 8,
    status: 'unpaid',
    is_closed: false,
    closed_at: null,
    close_reason: null,
    is_overdue: false,
    payment_id: null,
    payment_status: null,
    payment_reference: null,
    payment_submitted_at: null,
    payment_decision_reason: null,
    ...overrides,
  }
}

function renderAdminHome() {
  return render(
    <MemoryRouter>
      <AdminHome />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.stats.mockResolvedValue({
    revenue_today: 1500,
    active_now: 2,
    members: 42,
    bookings_today: 5,
  })
  mocks.transactions.mockResolvedValue([])
  mocks.clubAnalytics.mockResolvedValue(null)
  mocks.paymentsToConfirm.mockResolvedValue([])
  mocks.bookingsBetween.mockResolvedValue([])
  mocks.listCourts.mockResolvedValue([])
  mocks.myClubFeeSummary.mockResolvedValue(baseFeeSummary)
  mocks.coachMyProfiles.mockResolvedValue([])
  mocks.currentWeek.mockResolvedValue(baseCurrentWeek)
  mocks.bills.mockResolvedValue([makeBill()])
})

describe('AdminHome platform fee summary', () => {
  it('shows this week fees so far, due last-week bill, Saturday due date, and direct Pay link', async () => {
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('This week so far')).toBeInTheDocument()
    expect(within(section).getByText('Php 60.00')).toBeInTheDocument()
    expect(within(section).getByText(/4 online bookings/)).toBeInTheDocument()

    expect(within(section).getByText('Last week’s bill')).toBeInTheDocument()
    expect(within(section).getByText('Due')).toBeInTheDocument()
    expect(within(section).getByText('Php 120.00')).toBeInTheDocument()
    expect(within(section).getByText(/Due Sat, Dec 26/)).toBeInTheDocument()

    const payLink = within(section).getByRole('link', { name: 'Pay' })
    expect(payLink).toHaveAttribute('href', '/admin/platform-fee')
    expect(payLink).toHaveClass('btn-primary')
  })

  it('shows Overdue status, rejection reason, and earlier unpaid weeks count', async () => {
    mocks.bills.mockResolvedValue([
      makeBill({
        id: 'bill_recent',
        is_overdue: true,
        payment_status: 'rejected',
        payment_decision_reason: 'Reference not found',
      }),
      makeBill({
        id: 'bill_older',
        week_start: '2026-12-07',
        week_end: '2026-12-13',
        due_on: '2026-12-19',
        is_overdue: true,
      }),
    ])
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('Overdue')).toBeInTheDocument()
    expect(within(section).getByText('Not approved: Reference not found')).toBeInTheDocument()
    expect(within(section).getByText('Plus 1 earlier unpaid week')).toBeInTheDocument()
  })

  it('shows Awaiting verification status with reference number when payment was sent', async () => {
    mocks.bills.mockResolvedValue([
      makeBill({
        status: 'payment_sent',
        payment_status: 'pending',
        payment_reference: 'GCASH-998877',
      }),
    ])
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('Awaiting verification')).toBeInTheDocument()
    expect(within(section).getByText('Ref GCASH-998877 sent')).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Pay' })).toHaveClass('btn-secondary')
  })

  it('shows Paid status when last week bill is settled', async () => {
    mocks.bills.mockResolvedValue([
      makeBill({
        status: 'paid',
        is_closed: true,
      }),
    ])
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('Paid')).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Pay' })).toHaveAttribute('href', '/admin/platform-fee')
  })

  it('shows Closed, nothing owed status when last week bill is waived', async () => {
    mocks.bills.mockResolvedValue([
      makeBill({
        status: 'waived',
        is_closed: true,
      }),
    ])
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('Closed, nothing owed')).toBeInTheDocument()
  })

  it('handles no bills yet gracefully while still showing this week fees and Pay link', async () => {
    mocks.bills.mockResolvedValue([])
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getAllByText('No bill yet').length).toBeGreaterThanOrEqual(1)
    expect(within(section).getByText(/Bills are due every Saturday/)).toBeInTheDocument()
    expect(within(section).getByText('Php 60.00')).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Pay' })).toHaveAttribute('href', '/admin/platform-fee')
  })

  it('falls back gracefully when weekly bill endpoints fail to load', async () => {
    mocks.currentWeek.mockRejectedValue(new Error('Offline'))
    mocks.bills.mockRejectedValue(new Error('Offline'))
    renderAdminHome()
    const section = (await screen.findByRole('heading', { level: 2, name: 'Platform fee' })).closest('section')!

    expect(within(section).getByText('Recorded on bookings since you joined')).toBeInTheDocument()
    expect(within(section).getByText(/Weekly bill details could not load right now/)).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Pay' })).toHaveAttribute('href', '/admin/platform-fee')
  })
})
