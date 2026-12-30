import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemberBook } from './MemberBook'
import { PaymentConfirmations } from '../components/PaymentConfirmations'
import { timeSlot, type Booking, type ClubAddonAvailability, type Court, type CourtDayAvailability, type Member, type Profile, type Venue } from '../types'

const venue: Venue = {
  id: 'venue-1',
  club_id: 'club-1',
  slug: 'main-court',
  timezone: 'Asia/Manila',
  name: 'Main Court',
  address: '123 Court Ave',
  city: 'Gensan',
  is_active: true,
  open_hour: 6,
  close_hour: 22,
}

const court: Court = {
  id: 'court-1',
  club_id: 'club-1',
  venue_id: 'venue-1',
  name: 'Court 1',
  hourly_rate: 500,
  member_rate: null,
  status: 'available',
}

const memberUser: Profile = {
  id: 'user-1',
  email: 'player@example.com',
  full_name: 'Pat Player',
  role: 'member',
  created_at: '2026-09-01T00:00:00Z',
}

const memberRow: Member = {
  id: 'mem-1',
  club_id: 'club-1',
  user_id: 'user-1',
  member_code: 'M-1',
  full_name: 'Pat Player',
  email: 'player@example.com',
  membership_type: null,
  status: 'active',
  join_date: '2026-09-01',
  expiry_date: null,
  created_at: '2026-09-01T00:00:00Z',
}

const availability: CourtDayAvailability[] = [{
  court,
  slots: [
    timeSlot(12, { booked: false, outOfService: false, passed: false }),
    timeSlot(13, { booked: false, outOfService: false, passed: false }),
  ],
}]

const paddleAddon: ClubAddonAvailability = {
  addon_id: 'addon-paddle',
  name: 'Paddle rental',
  description: 'One carbon paddle',
  price: 150,
  unit: 'per_item',
  stock_limit: 2,
  reserved_quantity: 0,
  available_stock: 2,
}

const apiMock = vi.hoisted(() => ({
  venues: vi.fn(),
  memberForUser: vi.fn(),
  myBookings: vi.fn(),
  checkoutPaymentMethods: vi.fn(),
  clubBookingFee: vi.fn(),
  availability: vi.fn(),
  courtAvailability: vi.fn(),
  dayAvailability: vi.fn(),
  clubAddonAvailability: vi.fn(),
  createBooking: vi.fn(),
  paymentsToConfirm: vi.fn(),
  confirmBookingPayment: vi.fn(),
  rejectBookingPayment: vi.fn(),
  sendBookingEmail: vi.fn(),
}))

vi.mock('../lib/api', () => ({ api: apiMock }))
const stableClub = { club_id: 'club-1', slug: 'club-one', name: 'Club One', role: 'member' as const }
const stableClubs = [stableClub]
const stableJoinClub = vi.fn()
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: memberUser,
    activeClub: stableClub,
    clubs: stableClubs,
    joinClub: stableJoinClub,
  }),
}))

describe('MemberBook add-ons flow and staff payment confirmation breakdown', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMock.venues.mockResolvedValue([venue])
    apiMock.memberForUser.mockResolvedValue(memberRow)
    apiMock.myBookings.mockResolvedValue([])
    apiMock.checkoutPaymentMethods.mockResolvedValue([{ id: 'pm-1', label: 'GCash', account_name: 'Club One', account_number: '09171234567', qr_url: null }])
    apiMock.clubBookingFee.mockResolvedValue(15)
    apiMock.availability.mockResolvedValue(availability)
    apiMock.courtAvailability.mockResolvedValue(availability)
    apiMock.dayAvailability.mockResolvedValue(availability)
    apiMock.clubAddonAvailability.mockResolvedValue([paddleAddon])
    apiMock.sendBookingEmail.mockResolvedValue({ sent: false })
  })

  it('lets a player choose add-ons, updates total live (500 + 150 + 15 = 665), and supports Skip', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/member/book']}><MemberBook /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: /^12:00 PM/ }))
    const addonsSection = await screen.findByRole('region', { name: 'Add-ons (optional)' })
    expect(within(addonsSection).getByText('Paddle rental')).toBeInTheDocument()
    expect(within(addonsSection).getByText('2 available for this time')).toBeInTheDocument()

    await user.click(within(addonsSection).getByRole('button', { name: 'Increase Paddle rental' }))
    const summary = within(screen.getByRole('complementary', { name: 'Your booking' }))
    expect(summary.getByText('Court booking fee (Php 500.00 × 1 hour)')).toBeInTheDocument()
    expect(summary.getByText('Paddle rental × 1')).toBeInTheDocument()
    expect(summary.getByText('Platform fee')).toBeInTheDocument()
    expect(summary.getByText('Php 150.00')).toBeInTheDocument()
    expect(summary.getByText('Php 15.00')).toBeInTheDocument()
    expect(summary.getByText('Php 665.00')).toBeInTheDocument()

    // Skip clears add-ons and brings total back to 515.
    await user.click(within(addonsSection).getByRole('button', { name: 'Skip' }))
    expect(summary.queryByText('Paddle rental × 1')).not.toBeInTheDocument()
    expect(summary.getByText('Php 515.00')).toBeInTheDocument()
  })

  it('re-checks add-on prices before starting the hold and pauses if a price changed', async () => {
    const user = userEvent.setup()
    // First load returns 150; re-check right before hold returns 200.
    apiMock.clubAddonAvailability
      .mockResolvedValueOnce([paddleAddon])
      .mockResolvedValueOnce([{ ...paddleAddon, price: 200 }])
    render(<MemoryRouter initialEntries={['/member/book']}><MemberBook /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: /^12:00 PM/ }))
    const addonsSection = await screen.findByRole('region', { name: 'Add-ons (optional)' })
    await user.click(within(addonsSection).getByRole('button', { name: 'Increase Paddle rental' }))

    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(await screen.findByText(/Paddle rental price changed from Php 150.00 to Php 200.00/i)).toBeInTheDocument()
    expect(apiMock.createBooking).not.toHaveBeenCalled()
    const summary = within(screen.getByRole('complementary', { name: 'Your booking' }))
    expect(summary.getByText('Php 715.00')).toBeInTheDocument()
  })

  it('shows selected add-on items and Platform fee to staff on PaymentConfirmations', async () => {
    const pendingWithAddon: Booking = {
      id: 'bk-addon-1',
      club_id: 'club-1',
      venue_id: 'venue-1',
      court_id: 'court-1',
      member_id: 'mem-1',
      start_at: '2026-12-22T04:00:00Z',
      end_at: '2026-12-22T05:00:00Z',
      hours: 1,
      amount: 665,
      court_amount: 500,
      addons_amount: 150,
      service_fee: 15,
      addons: [{ addon_id: 'addon-paddle', name: 'Paddle rental', unit: 'per_item', unit_price: 150, quantity: 1, hours: 1, line_total: 150 }],
      status: 'pending_payment',
      payment_reference: 'GCASH665000',
      payment_submitted_at: '2026-12-20T09:00:00Z',
      created_at: '2026-12-20T08:50:00Z',
      court,
      member: memberRow,
    }
    apiMock.paymentsToConfirm.mockResolvedValue([pendingWithAddon])
    render(<PaymentConfirmations venueId="venue-1" />)

    expect(await screen.findByText('Pat Player')).toBeInTheDocument()
    expect(screen.getByText('Php 665.00')).toBeInTheDocument()
    expect(screen.getByText('Court fee')).toBeInTheDocument()
    expect(screen.getByText('Php 500.00')).toBeInTheDocument()
    expect(screen.getByText('Paddle rental × 1')).toBeInTheDocument()
    expect(screen.getByText('Php 150.00')).toBeInTheDocument()
    expect(screen.getByText('Platform fee')).toBeInTheDocument()
    expect(screen.getByText('Php 15.00')).toBeInTheDocument()
  })
})
