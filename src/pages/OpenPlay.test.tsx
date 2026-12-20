import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Member, OpenPlayAvailableCourt, OpenPlaySession, OpenPlaySignup, Profile } from '../types'
import { api } from '../lib/api'
import { MemberOpenPlay, OpenPlayManage } from './OpenPlay'
import { OpenPlayJoinPage, PublicOpenPlayDetailPage } from './OpenPlayJoin'

const memberUser: Profile = {
  id: 'member-user',
  email: 'member@brinely.info',
  full_name: 'Jamie Player',
  phone: null,
  role: 'member',
  created_at: '2026-01-01T00:00:00.000Z',
}
const adminUser: Profile = {
  id: 'admin-user',
  email: 'admin@brinely.info',
  full_name: 'Alex Admin',
  phone: null,
  role: 'admin',
  created_at: '2026-01-01T00:00:00.000Z',
}
const staffUser: Profile = {
  id: 'staff-user',
  email: 'staff@brinely.info',
  full_name: 'Sam Staff',
  phone: null,
  role: 'staff',
  created_at: '2026-01-01T00:00:00.000Z',
}
const member: Member = {
  id: 'member-1', user_id: memberUser.id, member_code: 'RP-1001', full_name: 'Jamie Player',
  email: memberUser.email, phone: null, membership_type: 'standard', status: 'active',
  join_date: '2026-01-01', expiry_date: '2027-01-01', created_at: '2026-01-01T00:00:00.000Z',
}
const openPlay: OpenPlaySession = {
  id: 'open-play-1',
  club_id: 'club-1',
  club_slug: 'rally-point-gensan',
  club_name: 'Rally Point Gensan',
  venue_id: 'venue-1',
  venue_name: 'Main Gym',
  title: 'Evening Open Play',
  court_id: 'court-a',
  court_ids: ['court-a', 'court-b'],
  courts: [
    { id: 'court-a', name: 'Court A', status: 'available', hourly_rate: 500 },
    { id: 'court-b', name: 'Court B', status: 'available', hourly_rate: 500 },
  ],
  court: { id: 'court-a', name: 'Court A', status: 'available', hourly_rate: 500 },
  start_at: '2026-09-19T10:00:00.000Z',
  end_at: '2026-09-19T12:00:00.000Z',
  capacity: 8,
  fee: 250,
  skill_level: 'all',
  skill_levels: ['beginner', 'novice'],
  status: 'open',
  is_draft: false,
  created_at: '2026-09-19T00:00:00.000Z',
  seats_taken: 2,
  signups: [],
  payment_methods: [
    { id: 'pm-1', label: 'GCash', account_name: 'Rally Point Club', account_number: '09171234567', qr_url: 'https://example.com/qr.png' },
  ],
}
const joinedSignup: OpenPlaySignup = {
  id: 'signup-1',
  open_play_id: openPlay.id,
  member_id: member.id,
  status: 'joined',
  payment_status: 'confirmed',
  fee_amount: 250,
  payment_reference: 'GCASH123456',
  created_at: '2026-09-19T00:00:00.000Z',
}

let currentUser: Profile | null = memberUser
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: currentUser, signOut: vi.fn() }),
}))

vi.mock('../lib/api', () => ({
  api: {
    listVenues: vi.fn(),
    listOpenPlays: vi.fn(),
    openPlayDetail: vi.fn(),
    openPlayAvailableCourts: vi.fn(),
    publicOpenPlayDetail: vi.fn(),
    memberForUser: vi.fn(),
    listCourts: vi.fn(),
    createOpenPlay: vi.fn(),
    publishOpenPlay: vi.fn(),
    deleteOpenPlayDraft: vi.fn(),
    cancelOpenPlay: vi.fn(),
    markOpenPlayRefunded: vi.fn(),
    joinOpenPlay: vi.fn(),
    submitOpenPlayPayment: vi.fn(),
    confirmOpenPlayPayment: vi.fn(),
    rejectOpenPlayPayment: vi.fn(),
    leaveOpenPlay: vi.fn(),
    platformOpenPlayOptions: vi.fn(),
    platformListOpenPlays: vi.fn(),
    platformCreateOpenPlay: vi.fn(),
  },
}))

describe('MemberOpenPlay', () => {
  beforeEach(() => {
    currentUser = memberUser
    vi.clearAllMocks()
    vi.mocked(api.listVenues).mockResolvedValue([])
    vi.mocked(api.listOpenPlays).mockResolvedValue([])
    vi.mocked(api.memberForUser).mockResolvedValue(null)
  })

  afterEach(() => {
    currentUser = memberUser
  })

  it('loads once per user ID and refetches when that ID changes', async () => {
    const view = render(
      <MemoryRouter>
        <MemberOpenPlay />
      </MemoryRouter>,
    )
    await screen.findByText('No open play sessions right now.')
    expect(api.memberForUser).toHaveBeenCalledTimes(1)

    currentUser = { ...memberUser }
    await act(async () => view.rerender(
      <MemoryRouter>
        <MemberOpenPlay />
      </MemoryRouter>,
    ))
    expect(api.memberForUser).toHaveBeenCalledTimes(1)

    currentUser = { ...memberUser, id: 'another-member' }
    await act(async () => view.rerender(
      <MemoryRouter>
        <MemberOpenPlay />
      </MemoryRouter>,
    ))
    await waitFor(() => expect(api.memberForUser).toHaveBeenCalledWith('another-member'))
  })

  it('disables joining when membership is not linked or a session is cancelled', async () => {
    vi.mocked(api.listOpenPlays).mockResolvedValue([
      openPlay,
      { ...openPlay, id: 'cancelled', title: 'Cancelled Game', status: 'cancelled' },
    ])
    render(<MemoryRouter><MemberOpenPlay /></MemoryRouter>)

    expect(await screen.findByText('Evening Open Play')).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'Join game' })
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toBeDisabled()
    expect(buttons[1]).toBeDisabled()
  })

  it('shows multi-court and multi-level labels and navigates to the join page when Join game is tapped', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberForUser).mockResolvedValue(member)
    vi.mocked(api.listOpenPlays).mockResolvedValue([openPlay])
    vi.mocked(api.openPlayDetail).mockResolvedValue(openPlay)

    render(
      <MemoryRouter initialEntries={['/member/open']}>
        <Routes>
          <Route path="/member/open" element={<MemberOpenPlay />} />
          <Route path="/member/open/:openPlayId" element={<OpenPlayJoinPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Court A, Court B · Beginner, Novice · 2 of 8 joined')).toBeInTheDocument()
    const related = screen.getByRole('navigation', { name: 'Related pages' })
    expect(within(related).getByRole('link', { name: 'Leaderboard' })).toHaveAttribute('href', '/member/leaderboard')

    await user.click(screen.getByRole('button', { name: 'Join game' }))
    expect(await screen.findByRole('heading', { name: 'Fee breakdown' })).toBeInTheDocument()
    expect(screen.getByText('Platform fee')).toBeInTheDocument()
  })

  it('lets a member leave an existing signup', async () => {
    const user = userEvent.setup()
    vi.mocked(api.memberForUser).mockResolvedValue(member)
    vi.mocked(api.listOpenPlays)
      .mockResolvedValueOnce([{ ...openPlay, signups: [joinedSignup] }])
      .mockResolvedValueOnce([openPlay])
    vi.mocked(api.leaveOpenPlay).mockResolvedValue(undefined)

    render(<MemoryRouter><MemberOpenPlay /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: 'Leave' }))
    expect(api.leaveOpenPlay).toHaveBeenCalledWith(openPlay.id, member.id)
    expect(await screen.findByRole('button', { name: 'Join game' })).toBeInTheDocument()
  })
})

describe('OpenPlayJoinPage & PublicOpenPlayDetailPage', () => {
  beforeEach(() => {
    currentUser = memberUser
    vi.clearAllMocks()
    vi.mocked(api.memberForUser).mockResolvedValue(member)
  })

  it('walks through fee breakdown, club QR, and payment reference submission', async () => {
    const user = userEvent.setup()
    const awaitingSignup: OpenPlaySignup = {
      id: 'su-pay-1',
      open_play_id: openPlay.id,
      member_id: member.id,
      status: 'joined',
      payment_status: 'awaiting_payment',
      fee_amount: 250,
      created_at: '2026-09-19T00:00:00.000Z',
    }
    const sentSignup: OpenPlaySignup = {
      ...awaitingSignup,
      payment_status: 'payment_sent',
      payment_reference: 'GCASH778899',
    }

    vi.mocked(api.openPlayDetail).mockResolvedValue(openPlay)
    vi.mocked(api.joinOpenPlay).mockResolvedValue({
      signup: awaitingSignup,
      session: { ...openPlay, seats_taken: 3, signups: [awaitingSignup] },
    })
    vi.mocked(api.submitOpenPlayPayment).mockResolvedValue({
      signup: sentSignup,
      session: { ...openPlay, seats_taken: 3, signups: [sentSignup] },
    })

    render(
      <MemoryRouter initialEntries={['/member/open/open-play-1']}>
        <Routes>
          <Route path="/member/open/:openPlayId" element={<OpenPlayJoinPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Fee breakdown' })).toBeInTheDocument()
    expect(screen.getByText('Platform fee')).toBeInTheDocument()
    expect(screen.getByText(/Skill levels are a guide only/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Reserve spot & pay/i }))
    expect(api.joinOpenPlay).toHaveBeenCalledWith(openPlay.id, member.id, memberUser.id)

    expect(await screen.findByText(/Rally Point Club/)).toBeInTheDocument()
    expect(screen.getByAltText('GCash QR code')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Payment reference number'), 'GCASH778899')
    await user.click(screen.getByRole('button', { name: "I've sent the payment" }))
    expect(api.submitOpenPlayPayment).toHaveBeenCalledWith('su-pay-1', 'GCASH778899', 'pm-1')
    expect(await screen.findByText(/GCASH778899/)).toBeInTheDocument()
  })

  it('offers waitlist when the session is full', async () => {
    const user = userEvent.setup()
    const fullOp: OpenPlaySession = { ...openPlay, seats_taken: 8, status: 'full' }
    const waitSignup: OpenPlaySignup = {
      id: 'su-wait-1',
      open_play_id: fullOp.id,
      member_id: member.id,
      status: 'waitlist',
      payment_status: 'free',
      created_at: '2026-09-19T00:00:00.000Z',
    }
    vi.mocked(api.openPlayDetail).mockResolvedValue(fullOp)
    vi.mocked(api.joinOpenPlay).mockResolvedValue({
      signup: waitSignup,
      session: { ...fullOp, signups: [waitSignup] },
    })

    render(
      <MemoryRouter initialEntries={['/member/open/open-play-1']}>
        <Routes>
          <Route path="/member/open/:openPlayId" element={<OpenPlayJoinPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: 'Join waitlist' }))
    expect(await screen.findByText('You are on the waitlist')).toBeInTheDocument()
  })

  it('renders the public share page for a published open play session', async () => {
    currentUser = null
    vi.mocked(api.publicOpenPlayDetail).mockResolvedValue(openPlay)

    render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/open/open-play-1']}>
        <Routes>
          <Route path="/clubs/:slug/open/:openPlayId" element={<PublicOpenPlayDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Evening Open Play', level: 2 })).toBeInTheDocument()
    expect(screen.getByText('Court A, Court B')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Join game' })).toBeInTheDocument()
  })
})

describe('OpenPlayManage permissions & workflows', () => {
  beforeEach(() => {
    currentUser = adminUser
    vi.clearAllMocks()
    vi.mocked(api.listVenues).mockResolvedValue([
      { id: 'venue-1', club_id: 'club-1', slug: 'main', name: 'Main Gym', timezone: 'Asia/Manila', open_hour: 6, close_hour: 22, is_active: true },
    ])
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court-a', venue_id: 'venue-1', name: 'Court A', status: 'available', hourly_rate: 500 },
      { id: 'court-b', venue_id: 'venue-1', name: 'Court B', status: 'available', hourly_rate: 500 },
      { id: 'court-c', venue_id: 'venue-1', name: 'Court C', status: 'available', hourly_rate: 500 },
    ])
    vi.mocked(api.openPlayAvailableCourts).mockResolvedValue([
      { id: 'court-a', venue_id: 'venue-1', name: 'Court A', status: 'available', hourly_rate: 500, is_available: true },
      { id: 'court-b', venue_id: 'venue-1', name: 'Court B', status: 'available', hourly_rate: 500, is_available: true },
      { id: 'court-c', venue_id: 'venue-1', name: 'Court C', status: 'available', hourly_rate: 500, is_available: false },
    ] as OpenPlayAvailableCourt[])
    vi.mocked(api.listOpenPlays).mockResolvedValue([])
    vi.mocked(api.createOpenPlay).mockResolvedValue(openPlay)
  })

  it('prevents club staff from creating/cancelling sessions while allowing staff to confirm payments', async () => {
    const user = userEvent.setup()
    currentUser = staffUser
    const pendingSignup: OpenPlaySignup = {
      id: 'su-pending-1',
      open_play_id: openPlay.id,
      member_id: member.id,
      member,
      status: 'joined',
      payment_status: 'payment_sent',
      fee_amount: 250,
      payment_reference: 'GCASH555666',
      created_at: '2026-09-19T00:00:00.000Z',
    }
    vi.mocked(api.listOpenPlays).mockResolvedValue([{ ...openPlay, signups: [pendingSignup] }])
    vi.mocked(api.confirmOpenPlayPayment).mockResolvedValue(openPlay)

    render(<MemoryRouter><OpenPlayManage role="staff" /></MemoryRouter>)

    expect(await screen.findByText(/Only club admins can create, publish, or cancel open play sessions/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New session' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel session' })).not.toBeInTheDocument()

    // Staff CAN confirm payment
    await user.click(screen.getByRole('button', { name: 'Payment received' }))
    expect(api.confirmOpenPlayPayment).toHaveBeenCalledWith('su-pending-1', undefined)
  })

  it('lets admin pick how many courts, offers only free courts, supports multiple/Other levels, and publishes in PH time', async () => {
    const user = userEvent.setup()
    const previousTz = env.TZ
    env.TZ = 'America/New_York'
    try {
      render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)
      await screen.findByText('No open play sessions yet.')

      await user.click(screen.getByRole('button', { name: 'New session' }))
      await screen.findByLabelText('How many courts?')

      // Court C is unavailable so it is NOT offered as a checkbox
      expect(screen.getByLabelText('Court A')).toBeInTheDocument()
      expect(screen.getByLabelText('Court B')).toBeInTheDocument()
      expect(screen.queryByLabelText('Court C')).not.toBeInTheDocument()
      expect(screen.getByText(/1 other court is already booked or out of service/i)).toBeInTheDocument()

      // Choose 2 courts -> both free courts selected
      await user.selectOptions(screen.getByLabelText('How many courts?'), '2')

      // Set date/start/length in PH time
      fireEvent.change(screen.getByLabelText('Date (PH time)'), { target: { value: '2026-12-25' } })
      await user.selectOptions(screen.getByLabelText('Start time (PH)'), '18')
      await user.selectOptions(screen.getByLabelText('Length'), '2')

      // Pick Novice + Other
      await user.click(screen.getByLabelText('Novice'))
      await user.click(screen.getByLabelText('Other'))
      await user.type(screen.getByLabelText(/Describe/i), '3.5+ DUPR')

      await user.click(screen.getByRole('button', { name: 'Publish session' }))

      await waitFor(() => expect(api.createOpenPlay).toHaveBeenCalledTimes(1))
      const payload = vi.mocked(api.createOpenPlay).mock.calls[0][0]
      expect(payload.court_ids).toEqual(['court-a', 'court-b'])
      expect(payload.skill_levels).toEqual(['novice', 'other'])
      expect(payload.skill_level_other).toBe('3.5+ DUPR')
      expect(payload.is_draft).toBe(false)
      // 18:00 PH (UTC+8) = 10:00 UTC
      expect(payload.start_at).toBe('2026-12-25T10:00:00.000Z')
      expect(payload.end_at).toBe('2026-12-25T12:00:00.000Z')
    } finally {
      if (previousTz === undefined) delete env.TZ
      else env.TZ = previousTz
    }
  })

  it('shows flagged manual refunds on cancelled sessions and lets admin mark them refunded', async () => {
    const user = userEvent.setup()
    const flaggedSignup: OpenPlaySignup = {
      id: 'su-refund-1',
      open_play_id: openPlay.id,
      member_id: member.id,
      member,
      status: 'cancelled',
      payment_status: 'confirmed',
      fee_amount: 250,
      payment_reference: 'GCASH888999',
      refund_status: 'manual_refund_required',
      created_at: '2026-09-19T00:00:00.000Z',
    }
    vi.mocked(api.listOpenPlays).mockResolvedValue([
      { ...openPlay, status: 'cancelled', manual_refund_count: 1, signups: [flaggedSignup] },
    ])
    vi.mocked(api.markOpenPlayRefunded).mockResolvedValue({ ...openPlay, status: 'cancelled', manual_refund_count: 0, signups: [] })

    render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)

    expect(await screen.findByText(/Manual refund required/i)).toBeInTheDocument()
    expect(screen.getByText(/GCASH888999/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Mark refunded' }))
    expect(api.markOpenPlayRefunded).toHaveBeenCalledWith('su-refund-1', undefined)
  })
})
