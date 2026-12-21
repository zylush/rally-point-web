import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoStore } from '../lib/demoStore'
import type { CourtSession, Member } from '../types'
import { StaffCheckIn, StaffCourts, StaffHome, StaffMembers } from './staff'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'u-staff',
      email: 'staff@brinely.info',
      full_name: 'Sam Staff',
      role: 'staff',
    },
    signOut: vi.fn(),
  }),
}))

vi.mock('../lib/api', () => ({
  api: {
    listVenues: vi.fn(),
    playingSessions: vi.fn(),
    recentCheckins: vi.fn(),
    paymentsToConfirm: vi.fn(),
    coachMyProfiles: vi.fn(),
    listCourts: vi.fn(),
    listMembers: vi.fn(),
    memberRoster: vi.fn(),
    createRental: vi.fn(),
    extendSession: vi.fn(),
    endSession: vi.fn(),
    createWalkIn: vi.fn(),
    addMemberToSession: vi.fn(),
    checkIn: vi.fn(),
    checkInByQr: vi.fn(),
    membershipRequests: vi.fn(),
    approveMembershipRequest: vi.fn(),
    declineMembershipRequest: vi.fn(),
  },
}))

const { api } = await import('../lib/api')
const assignedVenueId = 'venue-assigned'
beforeEach(() => {
  vi.mocked(api.listVenues).mockResolvedValue([{
    id: assignedVenueId, club_id: 'rally', slug: 'assigned', name: 'Assigned venue',
    timezone: 'Asia/Manila', open_hour: 6, close_hour: 22, is_active: true,
  }])
  vi.mocked(api.membershipRequests).mockResolvedValue([])
})
const mia: Member = {
  id: 'mem_001', user_id: 'u-member-1', member_code: 'RP-1001', full_name: 'Mia Member',
  email: 'mia@example.com', phone: '09171234567', membership_type: 'standard', status: 'active',
  join_date: '2026-01-01', expiry_date: '2027-01-01', created_at: '2026-01-01T00:00:00.000Z',
}
const jonah: Member = {
  ...mia, id: 'mem_002', user_id: 'u-member-2', member_code: 'RP-1002',
  full_name: 'Jonah Cruz', email: 'jonah@example.com', phone: '09179876543', status: 'expired',
}

describe('StaffHome', () => {
  beforeEach(() => {
    vi.mocked(api.playingSessions).mockResolvedValue([
      {
        id: 'session-1',
        court_id: 'court_a',
        court: { id: 'court_a', name: 'Court A', status: 'occupied', hourly_rate: 500 },
        start_at: '2026-08-12T18:00:00.000Z',
        end_at: '2026-08-12T19:00:00.000Z',
        status: 'playing',
        amount: 500,
        players: [
          { id: 'p-1', full_name: 'Mia Member' },
          { id: 'p-2', full_name: 'Jonah Cruz' },
        ],
      },
    ])
    vi.mocked(api.recentCheckins).mockResolvedValue([])
    vi.mocked(api.paymentsToConfirm).mockResolvedValue([])
    vi.mocked(api.coachMyProfiles).mockResolvedValue([])
  })

  it('puts payments for the assigned venue first and links to members on the desk', async () => {
    vi.mocked(api.paymentsToConfirm).mockResolvedValue([{
      id: 'booking-1', court_id: 'court_a', member_id: mia.id, status: 'pending_payment',
      start_at: '2026-08-12T18:00:00Z', end_at: '2026-08-12T19:00:00Z',
      hours: 1, amount: 500, created_at: '2026-08-12T17:00:00Z',
    }])
    render(<MemoryRouter><StaffHome /></MemoryRouter>)
    const home = within(screen.getByRole('main'))
    const first = home.getAllByRole('link')[0]
    expect(first).toHaveAttribute('href', '/staff/bookings')
    expect(home.getByRole('link', { name: 'Members' })).toHaveAttribute('href', '/staff/members')
    expect(await home.findByText('1 online payment waiting')).toBeInTheDocument()
    expect(first).toHaveAccessibleName(/Bookings and payments.*1 online payment waiting/)
    expect(api.paymentsToConfirm).toHaveBeenCalledWith(assignedVenueId)
    expect(home.queryByRole('link', { name: 'Coach tools' })).not.toBeInTheDocument()
  })

  it.each([100, 101])('shows the exact count for %i waiting payments', async (count) => {
    vi.mocked(api.paymentsToConfirm).mockResolvedValue(Array.from({ length: count }, (_, i) => ({
      id: `booking-${i}`, court_id: 'court_a', member_id: mia.id, status: 'pending_payment' as const,
      start_at: '2026-08-12T18:00:00Z', end_at: '2026-08-12T19:00:00Z', hours: 1, amount: 500, created_at: '2026-08-12T17:00:00Z',
    })))
    render(<MemoryRouter><StaffHome /></MemoryRouter>)
    expect(await screen.findByText(`${count} online payments waiting`)).toBeInTheDocument()
  })

  it('keeps the payments link without a false zero when the count fails', async () => {
    vi.mocked(api.paymentsToConfirm).mockRejectedValue(new Error('Timed out'))
    vi.mocked(api.coachMyProfiles).mockRejectedValue(new Error('Offline'))
    render(<MemoryRouter><StaffHome /></MemoryRouter>)
    const home = within(screen.getByRole('main'))
    await home.findByText('Court A')
    expect(api.paymentsToConfirm).toHaveBeenCalledWith(assignedVenueId)
    expect(home.getByRole('link', { name: 'Bookings and payments' })).toHaveAttribute('href', '/staff/bookings')
    expect(home.queryByText(/0 .*waiting/)).not.toBeInTheDocument()
    expect(home.queryByRole('link', { name: 'Coach tools' })).not.toBeInTheDocument()
  })

  it('links a staff member with a linked profile to Coach tools', async () => {
    vi.mocked(api.coachMyProfiles).mockResolvedValue([{
      coach_id: 'coach-1', club_id: 'rally', club_slug: 'rally', club_name: 'Rally', full_name: 'Sam Staff',
      headline: null, bio: null, hourly_rate: null, photo_path: null, is_active: true, booking_policy: null,
    }])
    render(<MemoryRouter><StaffHome /></MemoryRouter>)
    expect(await screen.findByRole('link', { name: 'Coach tools' })).toHaveAttribute('href', '/coach')
  })

  it('shows all players attached to a court in the currently playing list', async () => {
    render(
      <MemoryRouter>
        <StaffHome />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Court A')).not.toBeNull()
    expect(screen.getByText(/Mia Member, Jonah Cruz/i)).not.toBeNull()
  })

  it('shows the empty floor and only the five latest check-ins', async () => {
    vi.mocked(api.playingSessions).mockResolvedValue([])
    vi.mocked(api.recentCheckins).mockResolvedValue(Array.from({ length: 6 }, (_, i) => ({
      id: `check-${i}`, member_id: mia.id, checked_in_at: '2026-08-12T18:00:00.000Z',
      member: { ...mia, full_name: `Player ${i}` },
    })))
    render(<MemoryRouter><StaffHome /></MemoryRouter>)

    expect(await screen.findByText('No one is playing right now.')).toBeInTheDocument()
    expect(screen.getByText('Player 4')).toBeInTheDocument()
    expect(screen.queryByText('Player 5')).not.toBeInTheDocument()
  })

  describe('what is live', () => {
    // 6:00 PM in the Philippines, so these sessions stay within one day whenever the tests run.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-12T10:00:00.000Z') }) })
    afterEach(() => { vi.useRealTimers() })

    const at = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString()
    const onCourt = (id: string, name: string, status: CourtSession['status'], start: number, end: number): CourtSession => ({
      id, court_id: id, court: { id, name, status: 'occupied', hourly_rate: 500 }, guest_name: `${name} guest`,
      start_at: at(start), end_at: at(end), status, amount: 500,
    })

    it('counts and labels only sessions being played, and says when the others start', async () => {
      vi.mocked(api.playingSessions).mockResolvedValue([
        onCourt('later', 'Court C', 'scheduled', 3 * 24 * 60, 3 * 24 * 60 + 60),
        onCourt('next', 'Court B', 'scheduled', 5, 65),
        onCourt('live', 'Court A', 'playing', -20, 40),
        onCourt('over', 'Court D', 'playing', -90, -30),
        // Booked hours that have passed without anyone starting are no longer news.
        onCourt('passed', 'Court E', 'scheduled', -120, -60),
      ])
      render(<MemoryRouter><StaffHome /></MemoryRouter>)
      const playing = within((await screen.findByRole('heading', { name: 'Currently playing' })).closest('section')!)
      const live = within(playing.getByText('Court A').closest('.list-row') as HTMLElement)
      expect(live.getByText('Live')).toBeInTheDocument()
      expect(live.getByText(/· ends \d{1,2}:\d\d [AP]M$/)).toBeInTheDocument()
      // Still on court until the desk ends it, but plainly past its time.
      const over = within(playing.getByText('Court D').closest('.list-row') as HTMLElement)
      expect(over.getByText('Time is up')).toBeInTheDocument()
      expect(over.queryByText('Live')).not.toBeInTheDocument()
      expect(over.getByText(/was due to end/)).toBeInTheDocument()
      expect(screen.getByText('Playing now').nextElementSibling).toHaveTextContent('2')
      expect(screen.getAllByText('Live')).toHaveLength(1)

      const next = screen.getByRole('list', { name: 'Booked next' })
      const [first, second] = within(next).getAllByRole('listitem')
      expect(within(first).getByText('Court B')).toBeInTheDocument()
      expect(within(first).getByText(/· starts .*\d{1,2}:\d\d [AP]M$/)).toBeInTheDocument()
      expect(within(first).getByText('Not started')).toBeInTheDocument()
      expect(within(second).getByText(/· starts \w+ \d+, \d{4}/)).toBeInTheDocument()
      expect(screen.queryByText('Court E')).not.toBeInTheDocument()
    })

    it('adds the date when a late game ends after midnight', async () => {
      vi.setSystemTime(new Date('2026-12-12T15:30:00.000Z'))
      vi.mocked(api.playingSessions).mockResolvedValue([onCourt('live', 'Court A', 'playing', -20, 40)])
      render(<MemoryRouter><StaffHome /></MemoryRouter>)
      expect(await screen.findByText(/· ends Dec 13, 2026 · 12:10 AM$/)).toBeInTheDocument()
    })

    it('offers no Extend or End for a session that has not started', async () => {
      const user = userEvent.setup()
      vi.mocked(api.memberRoster).mockResolvedValue([mia])
      vi.mocked(api.listCourts).mockResolvedValue([{ id: 'court_a', name: 'Court A', status: 'occupied', hourly_rate: 500 }])
      vi.mocked(api.playingSessions).mockResolvedValue([
        onCourt('next', 'Court B', 'scheduled', 5, 65), onCourt('over', 'Court D', 'playing', -90, -30),
      ])
      render(<MemoryRouter><StaffCourts /></MemoryRouter>)
      const next = within(await screen.findByRole('list', { name: 'Booked next' }))
      expect(next.getByText(/· starts/)).toBeInTheDocument()
      expect(next.queryByRole('button')).not.toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: '+1h' })).toHaveLength(1)
      expect(screen.getByText('Time is up')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Extend' }))
      expect(screen.getAllByRole('button', { name: /\+1 hour/ })).toHaveLength(1)
      expect(screen.getByRole('button', { name: /Court D.*\+1 hour/ })).toBeInTheDocument()
    })

    it('changes Live to Time is up while the page stays open', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        vi.mocked(api.playingSessions).mockResolvedValue([onCourt('live', 'Court A', 'playing', -59, 1)])
        render(<MemoryRouter><StaffHome /></MemoryRouter>)
        expect(await screen.findByText('Live')).toBeInTheDocument()
        await act(async () => { await vi.advanceTimersByTimeAsync(90000) })
        expect(screen.getByText('Time is up')).toBeInTheDocument()
        expect(screen.queryByText('Live')).not.toBeInTheDocument()
        expect(api.endSession).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('uses a member or guest name when a session has no players array', async () => {
    vi.mocked(api.playingSessions).mockResolvedValue([
      { id: 'member-session', court_id: 'a', start_at: '2026-08-12T18:00:00.000Z', end_at: '2026-08-12T19:00:00.000Z', status: 'playing', amount: 500, member: mia },
      { id: 'guest-session', court_id: 'b', start_at: '2026-08-12T18:00:00.000Z', end_at: '2026-08-12T19:00:00.000Z', status: 'playing', amount: 500, guest_name: 'Walk-in Guest' },
    ])
    render(<MemoryRouter><StaffHome /></MemoryRouter>)

    expect(await screen.findByText(/Mia Member · was due to end/)).toBeInTheDocument()
    expect(screen.getByText(/Walk-in Guest · was due to end/)).toBeInTheDocument()
  })
})

describe('StaffMembers', () => {
  it('searches the limited roster by name and code and shows membership status', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberRoster).mockResolvedValue([mia, jonah])
    render(<MemoryRouter><StaffMembers /></MemoryRouter>)
    const search = screen.getByRole('searchbox', { name: 'Search members' })
    expect(await screen.findByText('Mia Member')).toBeInTheDocument()
    expect(screen.getByText('Expired')).toBeInTheDocument()

    for (const [term, visible, hidden] of [
      ['mia', 'Mia Member', 'Jonah Cruz'],
      ['RP-1002', 'Jonah Cruz', 'Mia Member'],
    ]) {
      await user.clear(search)
      await user.type(search, term)
      expect(screen.getByText(visible)).toBeInTheDocument()
      expect(screen.queryByText(hidden)).not.toBeInTheDocument()
    }
    await user.clear(search)
    await user.type(search, '09171234567')
    expect(screen.queryByText('Mia Member')).not.toBeInTheDocument()
    await user.clear(search)
    await user.type(search, 'JONAH@EXAMPLE.COM')
    expect(screen.queryByText('Jonah Cruz')).not.toBeInTheDocument()
  })
})

describe('StaffCheckIn', () => {
  beforeEach(() => {
    vi.mocked(api.memberRoster).mockResolvedValue([mia, jonah])
    vi.mocked(api.checkIn).mockReset()
    vi.mocked(api.checkInByQr).mockReset()
  })

  it('trims a QR payload, confirms the member, and clears the input', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkInByQr).mockResolvedValue({
      checkin: { id: 'check-1', member_id: mia.id, checked_in_at: '2026-08-12T18:00:00.000Z', member: mia },
      member: { ...mia, is_active_member: true },
    })
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    const qr = screen.getByRole('textbox')
    expect(screen.getByRole('button', { name: 'Check in' })).toBeDisabled()
    await user.type(qr, '  RP-1001  ')
    await user.click(screen.getByRole('button', { name: 'Check in' }))

    expect(api.checkInByQr).toHaveBeenCalledWith('RP-1001', 'u-staff', assignedVenueId)
    expect(await screen.findByText('Checked in Mia Member')).toBeInTheDocument()
    expect(screen.getByText('Last check-in')).toBeInTheDocument()
    expect(qr).toHaveValue('')
  })

  it('shows the scanned member\'s photo, nickname and member status', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkInByQr).mockResolvedValue({
      checkin: { id: 'check-1', member_id: mia.id, checked_in_at: '2026-08-12T18:00:00.000Z', member: mia },
      member: { ...mia, nickname: 'Mimi', photo_url: 'https://example.invalid/mia.webp', is_active_member: true },
    })
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.type(screen.getByRole('textbox'), 'RP-1001')
    await user.click(screen.getByRole('button', { name: 'Check in' }))

    expect(await screen.findByText('Mia Member (Mimi)')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Photo of Mia Member' })).toHaveAttribute('src', 'https://example.invalid/mia.webp')
    expect(screen.getByText('Member until Jan 1, 2027')).toBeInTheDocument()
    expect(screen.queryByText('Player — regular rate')).not.toBeInTheDocument()
  })

  it('shows initials and the regular rate for a player without an active membership', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkInByQr).mockResolvedValue({
      checkin: { id: 'check-2', member_id: jonah.id, checked_in_at: '2026-08-12T18:00:00.000Z', member: jonah },
      member: { ...jonah, nickname: null, photo_url: null, is_active_member: false },
    })
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.type(screen.getByRole('textbox'), 'RP-1002')
    await user.click(screen.getByRole('button', { name: 'Check in' }))

    expect(await screen.findByText('Player — regular rate')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'No photo. Initials JC' })).toBeInTheDocument()
    expect(screen.getAllByText('Jonah Cruz').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Member until/)).not.toBeInTheDocument()
  })

  it('shows QR errors without marking a check-in complete', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkInByQr).mockRejectedValue(new Error('Invalid code'))
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.type(screen.getByRole('textbox'), 'bad-code')
    await user.click(screen.getByRole('button', { name: 'Check in' }))

    expect(await screen.findByText('Invalid code')).toBeInTheDocument()
    expect(screen.queryByText('Last check-in')).not.toBeInTheDocument()
  })

  it('lists active members only and sends an optional note for manual check-in', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkIn).mockResolvedValue({
      id: 'check-2', member_id: mia.id, checked_in_at: '2026-08-12T18:00:00.000Z', member: mia,
    })
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Member list' }))
    expect(await screen.findByRole('option', { name: /Mia Member/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Jonah Cruz/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm check-in' })).toBeDisabled()
    await user.selectOptions(await screen.findByLabelText('Member'), mia.id)
    await user.type(screen.getByPlaceholderText('Guest +1, etc.'), 'Guest +1')
    await user.click(screen.getByRole('button', { name: 'Confirm check-in' }))

    expect(api.checkIn).toHaveBeenCalledWith(mia.id, 'u-staff', 'Guest +1', assignedVenueId)
    expect(await screen.findByText('Checked in successfully')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Guest +1, etc.')).toHaveValue('')
  })

  it('disables manual check-in when no active member is available', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberRoster).mockResolvedValue([])
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Member list' }))
    expect(screen.getByRole('button', { name: 'Confirm check-in' })).toBeDisabled()
  })

  it('starts manual check-in with nobody picked, and again after each check-in', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberRoster).mockResolvedValue([jonah, mia])
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Member list' }))
    expect(await screen.findByRole('option', { name: /Mia Member/ })).toBeInTheDocument()
    expect(screen.getByLabelText('Member')).toHaveValue('')
    await user.selectOptions(await screen.findByLabelText('Member'), mia.id)
    await user.click(screen.getByRole('button', { name: 'Confirm check-in' }))

    expect(api.checkIn).toHaveBeenCalledWith(mia.id, 'u-staff', undefined, assignedVenueId)
    await waitFor(() => expect(screen.getByLabelText('Member')).toHaveValue(''))
  })

  it('keeps manual check-in available after a failed submission', async () => {
    const user = userEvent.setup()
    vi.mocked(api.checkIn).mockRejectedValue(new Error('Check-in unavailable'))
    render(<MemoryRouter><StaffCheckIn /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Member list' }))
    await screen.findByRole('option', { name: /Mia Member/ })
    await user.selectOptions(await screen.findByLabelText('Member'), mia.id)
    await user.click(screen.getByRole('button', { name: 'Confirm check-in' }))

    expect(await screen.findByText('Check-in unavailable')).toBeInTheDocument()
    expect(screen.queryByText('Last check-in')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm check-in' })).toBeEnabled()
  })
})

describe('StaffCourts', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
  }

  const extended: CourtSession = {
    id: 'session-1', court_id: 'court_a', start_at: '2026-08-12T18:00:00.000Z',
    end_at: '2026-08-12T20:00:00.000Z', status: 'playing', amount: 1000,
  }

  beforeEach(() => {
    vi.mocked(api.createRental).mockReset()
    vi.mocked(api.extendSession).mockReset()
    vi.mocked(api.endSession).mockReset()
    vi.mocked(api.createWalkIn).mockReset()
    vi.mocked(api.addMemberToSession).mockReset()
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court_a', name: 'Court A', status: 'occupied', hourly_rate: 500 },
    ])
    vi.mocked(api.memberRoster).mockResolvedValue([
      { ...mia, phone: null },
      { ...jonah, phone: null, membership_type: 'basic', status: 'active' },
    ])
    vi.mocked(api.playingSessions).mockResolvedValue([
      {
        id: 'session-1',
        court_id: 'court_a',
        court: { id: 'court_a', name: 'Court A', status: 'occupied', hourly_rate: 500 },
        member_id: 'mem_001',
        member: { ...mia, phone: null },
        start_at: '2026-08-12T18:00:00.000Z',
        end_at: '2026-08-12T19:00:00.000Z',
        status: 'playing',
        amount: 500,
        players: [{ id: 'p-1', full_name: 'Mia Member', member_id: 'mem_001' }],
      },
    ])
    vi.mocked(api.addMemberToSession).mockImplementation(async () => {
      const updatedSession: CourtSession = {
        id: 'session-1',
        court_id: 'court_a',
        court: { id: 'court_a', name: 'Court A', status: 'occupied', hourly_rate: 500 },
        member_id: 'mem_001',
        start_at: '2026-08-12T18:00:00.000Z',
        end_at: '2026-08-12T19:00:00.000Z',
        status: 'playing',
        amount: 500,
        players: [
          { id: 'p-1', full_name: 'Mia Member', member_id: 'mem_001' },
          { id: 'p-2', full_name: 'Jonah Cruz', member_id: 'mem_002' },
        ],
      }
      vi.mocked(api.playingSessions).mockResolvedValue([updatedSession])
      return updatedSession
    })
  })

  it('blocks same-frame taps and both extension controls until the new times load, then allows another hour', async () => {
    const user = userEvent.setup()
    const extension = deferred<CourtSession>()
    const refresh = deferred<CourtSession[]>()
    vi.mocked(api.extendSession).mockReturnValueOnce(extension.promise)
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const extend = await screen.findByRole('button', { name: '+1h' })
    const end = screen.getByRole('button', { name: 'End' })
    vi.mocked(api.playingSessions).mockReturnValueOnce(refresh.promise)

    act(() => {
      extend.click()
      extend.click()
      end.click()
    })
    expect(api.extendSession).toHaveBeenCalledOnce()
    expect(api.extendSession).toHaveBeenCalledWith('session-1', 1, 'u-staff')
    expect(api.endSession).not.toHaveBeenCalled()
    expect(extend).toBeDisabled()
    expect(extend).toHaveAccessibleName('Extending…')
    expect(extend).toHaveAttribute('aria-busy', 'true')
    expect(end).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add member' })).toBeDisabled()

    await act(async () => { extension.resolve(extended) })
    expect(extend).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Extend' }))
    const row = screen.getByRole('button', { name: /Extending/ })
    expect(row).toBeDisabled()
    await user.click(row)
    expect(api.extendSession).toHaveBeenCalledOnce()

    await act(async () => { refresh.resolve([extended]) })
    const next = screen.getByRole('button', { name: /\+1 hour/ })
    next.focus()
    await user.keyboard('{Enter}')
    expect(api.extendSession).toHaveBeenCalledTimes(2)
  })

  it('lets another session act while keeping both locked until the latest refresh finishes', async () => {
    const second = { ...extended, id: 'session-2', court_id: 'court_b' }
    const firstRefresh = deferred<CourtSession[]>()
    const lastRefresh = deferred<CourtSession[]>()
    vi.mocked(api.playingSessions).mockResolvedValue([extended, second])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const [first, other] = await screen.findAllByRole('button', { name: '+1h' })
    vi.mocked(api.playingSessions).mockReturnValueOnce(firstRefresh.promise).mockReturnValueOnce(lastRefresh.promise)

    await act(async () => { first.click() })
    expect(other).toBeEnabled()
    await act(async () => { other.click() })
    expect(api.extendSession).toHaveBeenCalledWith('session-2', 1, 'u-staff')
    await act(async () => { firstRefresh.resolve([extended, second]) })
    expect(first).toBeDisabled()
    expect(other).toBeDisabled()
    await act(async () => { lastRefresh.resolve([extended, second]) })
    expect(first).toBeEnabled()
    expect(other).toBeEnabled()
  })

  it('restores controls and keeps an extension error past the previous success timer until dismissed', async () => {
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const extend = await screen.findByRole('button', { name: '+1h' })
    vi.useFakeTimers()
    try {
      await act(async () => { extend.click() })
      expect(screen.getByText('Extended +1 hour')).toBeInTheDocument()
      vi.mocked(api.extendSession).mockRejectedValueOnce(new Error('Cannot extend'))
      await act(async () => { extend.click() })
      expect(extend).toBeEnabled()
      expect(screen.getByRole('button', { name: 'End' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Add member' })).toBeEnabled()
      act(() => { vi.advanceTimersByTime(5000) })
      expect(screen.getByRole('alert')).toHaveTextContent('Cannot extend')
      act(() => { screen.getByRole('button', { name: 'Dismiss' }).click() })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still confirms the hour if another court supersedes the refresh and that refresh fails', async () => {
    const second = { ...extended, id: 'session-2', court_id: 'court_b' }
    const refresh = deferred<CourtSession[]>()
    vi.mocked(api.playingSessions).mockResolvedValue([extended, second])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const [extend] = await screen.findAllByRole('button', { name: '+1h' })
    vi.mocked(api.playingSessions).mockReturnValueOnce(refresh.promise).mockRejectedValueOnce(new Error('Offline'))
    await act(async () => { extend.click() })
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'End' })[1])
    await act(async () => { refresh.resolve([extended, second]) })

    expect(screen.getByRole('alert')).toHaveTextContent(/hour was added.*could not refresh/i)
    expect(screen.getByRole('alert')).toHaveTextContent('Session ended')
  })

  it('confirms the hour was added when refreshing the list fails', async () => {
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const extend = await screen.findByRole('button', { name: '+1h' })
    vi.mocked(api.playingSessions).mockRejectedValueOnce(new Error('Offline'))
    await userEvent.setup().click(extend)

    expect(await screen.findByRole('alert')).toHaveTextContent(/hour was added.*could not refresh/i)
    expect(api.extendSession).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: '+1h' })).not.toBeInTheDocument()
    expect(screen.queryByText('No one is playing right now.')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Extend' }))
    expect(screen.queryByText(/Tap \+1h/)).not.toBeInTheDocument()
  })

  it('guards saving a member and ending against other actions on the same session', async () => {
    const save = deferred<CourtSession>()
    const end = deferred<CourtSession>()
    vi.mocked(api.addMemberToSession).mockReturnValueOnce(save.promise)
    vi.mocked(api.endSession).mockReturnValueOnce(end.promise)
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    const extend = await screen.findByRole('button', { name: '+1h' })
    const finish = screen.getByRole('button', { name: 'End' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Add member' }))
    // Nobody is picked for the operator.
    expect(screen.getByRole('combobox', { name: 'Member' })).toHaveValue('')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Member' }), jonah.id)
    const submit = screen.getByRole('button', { name: 'Save member' })
    act(() => { submit.click(); submit.click(); extend.click() })
    expect(api.addMemberToSession).toHaveBeenCalledOnce()
    expect(submit).toHaveAccessibleName('Saving…')
    expect(submit).toBeDisabled()
    expect(finish).toBeDisabled()
    await act(async () => { save.resolve(extended) })

    act(() => { finish.click(); finish.click(); extend.click() })
    expect(api.endSession).toHaveBeenCalledOnce()
    expect(finish).toHaveAccessibleName('Ending…')
    expect(extend).toBeDisabled()
    expect(api.extendSession).not.toHaveBeenCalled()
    await act(async () => { end.resolve(extended) })
  })

  it('starts a rental only once through submission and refresh', async () => {
    const rental = deferred<CourtSession>()
    const refresh = deferred<CourtSession[]>()
    vi.mocked(api.createRental).mockReturnValueOnce(rental.promise)
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('button', { name: '+1h' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Rent' }))
    const start = screen.getByRole('button', { name: 'Start rental' })
    vi.mocked(api.playingSessions).mockReturnValueOnce(refresh.promise)
    act(() => { start.click(); start.click() })
    expect(api.createRental).toHaveBeenCalledOnce()
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleName('Starting…')
    await act(async () => { rental.resolve(extended) })
    expect(start).toBeDisabled()
    await act(async () => { refresh.resolve([extended]) })
    expect(screen.getByText('Court rental started')).toBeInTheDocument()
  })

  it('lets a staff member add a player to a live rented court', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <StaffCourts />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('button', { name: /add member/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /add member/i }))
    await user.selectOptions(screen.getByLabelText(/member/i), 'mem_002')
    await user.click(screen.getByRole('button', { name: /save member/i }))

    expect(api.addMemberToSession).toHaveBeenCalledWith('session-1', 'mem_002', 'u-staff')
    expect(await screen.findByText(/Mia Member, Jonah Cruz/i)).not.toBeNull()
  })

  it('keeps the chosen rental court after a live-session reload', async () => {
    const user = userEvent.setup()
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court_a', name: 'Court A', status: 'available', hourly_rate: 500 },
      { id: 'court_b', name: 'Court B', status: 'available', hourly_rate: 500 },
    ])
    vi.mocked(api.listCourts).mockClear()
    render(
      <MemoryRouter>
        <StaffCourts />
      </MemoryRouter>,
    )
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await waitFor(() => expect(api.listCourts).toHaveBeenCalledTimes(1))

    await user.click(screen.getByRole('button', { name: 'Rent' }))
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'court_b')
    await user.click(screen.getByRole('button', { name: 'Playing' }))
    await user.click(screen.getByRole('button', { name: '+1h' }))

    await waitFor(() => expect(api.listCourts).toHaveBeenCalledTimes(2))
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('court_b')
  })

  it('starts as a guest and clears the member when a guest name is entered', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    await screen.findByRole('option', { name: mia.full_name })
    const member = screen.getByLabelText(/Member/)
    expect(member).toHaveValue('')
    await user.selectOptions(member, mia.id)
    await user.type(screen.getByLabelText('Guest name'), 'Alex')
    expect(member).toHaveValue('')
    expect(screen.getByText(/Alex · Court A/)).toHaveTextContent('1 hour')
    expect(screen.getByText(/Regular rate/)).toHaveTextContent('Php 500.00')
    await user.click(screen.getByRole('button', { name: 'Start rental' }))
    expect(api.createRental).toHaveBeenCalledWith(expect.objectContaining({ guest_name: 'Alex', member_id: undefined }))
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    expect(screen.getByLabelText('Guest name')).toHaveValue('')
    expect(screen.getByLabelText(/Member/)).toHaveValue('')
  })

  it('previews the selected member rate, keeps a failed rental and resets on success', async () => {
    const user = userEvent.setup()
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court_a', name: 'Court A', status: 'available', hourly_rate: 500 },
      { id: 'court_b', name: 'Court B', status: 'available', hourly_rate: 500, member_rate: 400 },
    ])
    vi.mocked(api.memberRoster).mockResolvedValue([{ ...mia, expiry_date: '2099-01-01' }, jonah])
    vi.mocked(api.createRental).mockRejectedValueOnce(new Error('Court is occupied')).mockResolvedValueOnce(extended)
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    await user.selectOptions(screen.getByLabelText('Court'), 'court_b')
    await user.type(screen.getByLabelText('Guest name'), 'Alex')
    await user.selectOptions(screen.getByLabelText(/Member/), jonah.id)
    expect(screen.getByText(/Regular rate/)).toHaveTextContent('Php 500.00')
    await user.selectOptions(screen.getByLabelText(/Member/), mia.id)
    expect(screen.getByLabelText('Guest name')).toHaveValue('')
    const hours = screen.getByLabelText('Hours')
    await user.clear(hours)
    await user.type(hours, '2')
    expect(screen.getByText(/Mia Member · Court B/)).toHaveTextContent('2 hours')
    expect(screen.getByText(/Member rate/)).toHaveTextContent('Php 400.00')
    expect(screen.getByText(/Total/)).toHaveTextContent('Php 800.00')
    await user.click(screen.getByRole('button', { name: 'Start rental' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Court is occupied')
    expect(screen.getByLabelText('Court')).toHaveValue('court_b')
    expect(screen.getByLabelText(/Member/)).toHaveValue(mia.id)
    expect(hours).toHaveValue(2)
    await user.click(screen.getByRole('button', { name: 'Start rental' }))
    expect(api.createRental).toHaveBeenLastCalledWith(expect.objectContaining({
      court_id: 'court_b', member_id: mia.id, guest_name: undefined, hours: 2,
    }))
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    expect(screen.getByLabelText(/Member/)).toHaveValue('')
  })

  it('allows an unnamed guest for up to four hours', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    const hours = screen.getByLabelText('Hours')
    const start = screen.getByRole('button', { name: 'Start rental' })
    await user.clear(hours)
    await user.type(hours, '5')
    await user.click(start)
    expect(api.createRental).not.toHaveBeenCalled()
    await user.clear(hours)
    await user.type(hours, '4')
    await user.click(start)
    expect(api.createRental).toHaveBeenCalledWith(expect.objectContaining({ hours: 4, member_id: undefined, guest_name: undefined }))
  })

  it('starts a guest rental and returns to the live-session view', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    await user.selectOptions(screen.getAllByRole('combobox')[1], '')
    await user.type(screen.getByPlaceholderText('If no member'), 'Walk-in Guest')
    await user.click(screen.getByRole('button', { name: 'Start rental' }))

    expect(api.createRental).toHaveBeenCalledWith(expect.objectContaining({
      court_id: 'court_a', member_id: undefined, guest_name: 'Walk-in Guest', hours: 1, created_by: 'u-staff',
    }))
    expect(await screen.findByText('Court rental started')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Live court sessions' })).toBeInTheDocument()
  })

  it('keeps the rental form open and reports a rental failure', async () => {
    const user = userEvent.setup()
    vi.mocked(api.createRental).mockRejectedValue(new Error('Court is occupied'))
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Rent' }))
    await user.click(screen.getByRole('button', { name: 'Start rental' }))

    expect(await screen.findByText('Court is occupied')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start rental' })).toBeInTheDocument()
  })

  it('reports extension errors and ends a live session', async () => {
    const user = userEvent.setup()
    vi.mocked(api.extendSession).mockRejectedValue(new Error('Cannot extend'))
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('button', { name: '+1h' })
    await user.click(screen.getByRole('button', { name: '+1h' }))
    expect(await screen.findByText('Cannot extend')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'End' }))
    expect(api.endSession).toHaveBeenCalledWith('session-1')
    expect(await screen.findByText('Session ended')).toBeInTheDocument()
  })

  it('registers a walk-in and clears the entered name and phone', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Walk-in' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Register walk-in' })).toBeEnabled())
    const fields = screen.getAllByRole('textbox')
    await user.type(fields[0], 'Visitor One')
    await user.type(fields[1], '09170001111')
    await user.click(screen.getByRole('button', { name: 'Register walk-in' }))

    expect(api.createWalkIn).toHaveBeenCalledWith({
      full_name: 'Visitor One', phone: '09170001111', purpose: 'Day pass', amount: 350,
      venue_id: assignedVenueId, created_by: 'u-staff',
    })
    expect(await screen.findByText('Walk-in registered')).toBeInTheDocument()
    expect(fields[0]).toHaveValue('')
    expect(fields[1]).toHaveValue('')
  })

  it('records one walk-in charge however often the button is tapped', async () => {
    let finish!: () => void
    vi.mocked(api.createWalkIn).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never) }))
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Walk-in' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Register walk-in' })).toBeEnabled())
    await user.type(screen.getByLabelText('Full name'), 'Visitor One')
    const save = screen.getByRole('button', { name: 'Register walk-in' })
    act(() => { save.click(); save.click() })
    expect(api.createWalkIn).toHaveBeenCalledOnce()
    expect(save).toBeDisabled()
    await act(async () => finish())
    expect(save).toBeEnabled()
  })

  it('shows why a walk-in was refused, keeps what was typed, and records nothing', async () => {
    demoStore.reset()
    const before = demoStore.get()
    vi.mocked(api.createWalkIn).mockImplementation(async (input) => demoStore.createWalkIn(input))
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Walk-in' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Register walk-in' })).toBeEnabled())
    const fields = screen.getAllByRole('textbox')
    await user.click(fields[0])
    await user.paste('a'.repeat(90))
    await user.type(fields[1], '09170001111')
    await user.click(screen.getByRole('button', { name: 'Register walk-in' }))

    expect(await screen.findByText('Full name is limited to 80 characters')).toBeInTheDocument()
    expect(screen.queryByText('Walk-in registered')).not.toBeInTheDocument()
    expect(fields[0]).toHaveValue('a'.repeat(90))
    expect(fields[1]).toHaveValue('09170001111')
    expect(demoStore.get().walkins).toHaveLength(before.walkins.length)
    expect(demoStore.get().transactions).toHaveLength(before.transactions.length)
  })

  it('cancels adding a player without changing the court', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Add member' })
    await user.click(screen.getByRole('button', { name: 'Add member' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Add member' })).toBeInTheDocument()
    expect(api.addMemberToSession).not.toHaveBeenCalled()
  })

  it('keeps the add-member form open when the court update fails', async () => {
    const user = userEvent.setup()
    vi.mocked(api.addMemberToSession).mockRejectedValue(new Error('Court update failed'))
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Add member' })
    await user.click(screen.getByRole('button', { name: 'Add member' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Member' }), jonah.id)
    await user.click(screen.getByRole('button', { name: 'Save member' }))

    expect(await screen.findByText('Court update failed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save member' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Member' })).toHaveValue(jonah.id)
    expect(screen.getByText(/Mia Member.*was due to end/)).toBeInTheDocument()
  })

  it('shows a guest fallback for a live session without linked players', async () => {
    vi.mocked(api.playingSessions).mockResolvedValue([
      { id: 'guest-session', court_id: 'court_a', start_at: '2026-08-12T18:00:00.000Z',
        end_at: '2026-08-12T19:00:00.000Z', status: 'playing', amount: 500 },
    ])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)

    expect(await screen.findByText(/Guest.*was due to end/)).toBeInTheDocument()
  })

  it('prefers an available court over a maintenance court for a new rental', async () => {
    const user = userEvent.setup()
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court_a', name: 'Court A', status: 'maintenance', hourly_rate: 500 },
      { id: 'court_b', name: 'Court B', status: 'available', hourly_rate: 500 },
    ])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Live court sessions' })
    await user.click(screen.getByRole('button', { name: 'Rent' }))

    expect(screen.getAllByRole('combobox')[0]).toHaveValue('court_b')
    expect(screen.getByRole('option', { name: /Court A/ })).toBeDisabled()
  })

  it('shows whether each court is indoor or outdoor, and nothing for a court that is not set', async () => {
    const user = userEvent.setup()
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court_a', name: 'Court A', status: 'available', hourly_rate: 500, court_type: 'indoor' },
      { id: 'court_b', name: 'Court B', status: 'available', hourly_rate: 500, court_type: 'outdoor' },
      { id: 'court_c', name: 'Court C', status: 'available', hourly_rate: 500, court_type: null },
    ])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    expect(await screen.findByText('Indoor')).toBeInTheDocument()
    expect(screen.getByText('Outdoor')).toBeInTheDocument()
    expect(screen.getByText('Court C').parentElement).not.toHaveTextContent(/Indoor|Outdoor/)

    await user.click(screen.getByRole('button', { name: 'Rent' }))
    expect(screen.getByRole('option', { name: /Court A · Indoor · available/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Court C · available/ })).toBeInTheDocument()
  })

  it('shows an empty floor when no live sessions remain', async () => {
    vi.mocked(api.playingSessions).mockResolvedValue([])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    expect(await screen.findByText('No one is playing right now.')).toBeInTheDocument()
  })

  it('does not add a player without a selected member', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberRoster).mockResolvedValue([])
    vi.mocked(api.playingSessions).mockResolvedValue([
      { id: 'session-1', court_id: 'court_a', start_at: '2026-08-12T18:00:00.000Z',
        end_at: '2026-08-12T19:00:00.000Z', status: 'playing', amount: 500 },
    ])
    render(<MemoryRouter><StaffCourts /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: 'Add member' }))
    expect(screen.getByRole('combobox', { name: 'Member' })).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save member' }))

    expect(api.addMemberToSession).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save member' })).toBeInTheDocument()
  })
})
