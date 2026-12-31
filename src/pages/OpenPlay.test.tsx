import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Member, OpenPlayRegistration, OpenPlaySession, OpenPlaySignup, Profile } from '../types'
import { api } from '../lib/api'
import { MemberOpenPlay, OpenPlayManage } from './OpenPlay'

const memberUser: Profile = {
  id: 'member-user',
  email: 'member@brinely.info',
  full_name: 'Jamie Player',
  phone: null,
  role: 'member',
  created_at: '2026-01-01T00:00:00.000Z',
}
const member: Member = {
  id: 'member-1', user_id: memberUser.id, member_code: 'RP-1001', full_name: 'Jamie Player',
  email: memberUser.email, phone: null, membership_type: 'standard', status: 'active',
  join_date: '2026-01-01', expiry_date: '2027-01-01', created_at: '2026-01-01T00:00:00.000Z',
}
const openPlay: OpenPlaySession = {
  id: 'open-play-1',
  title: 'Evening Open Play',
  court_id: 'court-a',
  court: { id: 'court-a', name: 'Court A', status: 'available', hourly_rate: 500 },
  start_at: '2026-09-19T18:00:00.000Z',
  end_at: '2026-09-19T20:00:00.000Z',
  capacity: 8,
  fee: 250,
  platform_fee_php: 0,
  skill_level: 'all',
  status: 'open',
  eligibility: 'everyone',
  is_published: true,
  waitlist_offer_minutes: 120,
  created_at: '2026-09-19T00:00:00.000Z',
  seats_taken: 2,
  occupied_seats: 2,
  club_slug: 'rally-point-gensan',
  signups: [],
}
const joinedSignup: OpenPlaySignup = {
  id: 'signup-1', open_play_id: openPlay.id, member_id: member.id,
  status: 'joined', created_at: '2026-09-19T00:00:00.000Z',
}
let currentUser = memberUser
const activeClub = { club_id: 'club-1', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' as const }
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: currentUser, activeClub, signOut: vi.fn() }),
}))

vi.mock('../lib/api', () => ({
  api: {
    listOpenPlays: vi.fn(),
    listManageOpenPlays: vi.fn(),
    listMemberOpenPlays: vi.fn(),
    listVenues: vi.fn(),
    listCourts: vi.fn(),
    saveOpenPlay: vi.fn(),
    decideOpenPlayRegistration: vi.fn(),
  },
}))

describe('MemberOpenPlay privacy-safe listing', () => {
  beforeEach(() => {
    currentUser = memberUser
    vi.mocked(api.listMemberOpenPlays).mockReset()
    vi.mocked(api.listVenues).mockReset()
    vi.mocked(api.listMemberOpenPlays).mockResolvedValue([])
    vi.mocked(api.listVenues).mockResolvedValue([])
  })

  afterEach(() => {
    currentUser = memberUser
  })

  it('lists published sessions before related links and links to the shareable page', async () => {
    vi.mocked(api.listMemberOpenPlays).mockResolvedValue([openPlay])
    render(<MemoryRouter><MemberOpenPlay /></MemoryRouter>)

    const session = await screen.findByRole('heading', { name: 'Evening Open Play' })
    expect(screen.getByText(/Court A · All levels · 6 of 8 left/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open & join' })).toHaveAttribute(
      'href',
      '/clubs/rally-point-gensan/open-play/open-play-1',
    )
    const related = screen.getByRole('navigation', { name: 'Related pages' })
    expect(session.compareDocumentPosition(related) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(related).getByRole('link', { name: 'Leaderboard' })).toHaveAttribute('href', '/member/leaderboard')
    expect(within(related).getByRole('link', { name: 'Tournaments' })).toHaveAttribute('href', '/member/tournaments')
  })

  it('shows waitlist CTA when full and status badge when the player has a registration', async () => {
    const myReg: OpenPlayRegistration = {
      id: 'reg-1',
      club_id: 'club-1',
      open_play_id: 'open-play-1',
      member_id: 'member-1',
      status: 'holding',
      fee_amount: 250,
      platform_fee_php: 0,
      hold_expires_at: new Date(Date.now() + 10 * 60000).toISOString(),
      created_at: new Date().toISOString(),
    }
    vi.mocked(api.listMemberOpenPlays).mockResolvedValue([
      { ...openPlay, occupied_seats: 8, seats_taken: 8, status: 'full' },
      { ...openPlay, id: 'open-play-2', title: 'Friday Held', my_registration: myReg },
    ])
    render(<MemoryRouter><MemberOpenPlay /></MemoryRouter>)

    expect(await screen.findByRole('link', { name: 'Join waitlist' })).toBeInTheDocument()
    expect(screen.getByText('Held (15 min)')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open payment / offer' })).toHaveAttribute(
      'href',
      '/clubs/rally-point-gensan/open-play/open-play-2',
    )
  })

  it('shows an error message when loading fails', async () => {
    vi.mocked(api.listMemberOpenPlays).mockRejectedValue(new Error('offline'))
    render(<MemoryRouter><MemberOpenPlay /></MemoryRouter>)
    expect(await screen.findByText(/Couldn't load open play games/i)).toBeInTheDocument()
  })
})

describe('OpenPlayManage role boundaries and share-link form', () => {
  beforeEach(() => {
    vi.mocked(api.listManageOpenPlays).mockReset()
    vi.mocked(api.listVenues).mockReset()
    vi.mocked(api.listCourts).mockReset()
    vi.mocked(api.saveOpenPlay).mockReset()
    vi.mocked(api.decideOpenPlayRegistration).mockReset()
    vi.mocked(api.listManageOpenPlays).mockResolvedValue([])
    vi.mocked(api.listVenues).mockResolvedValue([])
    vi.mocked(api.listCourts).mockResolvedValue([
      { id: 'court-a', name: 'Court A', status: 'available', hourly_rate: 500 },
      { id: 'court-b', name: 'Court B', status: 'available', hourly_rate: 500 },
    ])
    vi.mocked(api.saveOpenPlay).mockResolvedValue(openPlay)
  })

  it('hides session creation from staff and lets them confirm or reject payments', async () => {
    const user = userEvent.setup()
    const awaitingReg: OpenPlayRegistration = {
      id: 'opr-1',
      club_id: 'club-1',
      open_play_id: openPlay.id,
      member_id: member.id,
      member_name: 'Jamie Player',
      member_code: 'RP-1001',
      status: 'awaiting_confirmation',
      fee_amount: 265,
      platform_fee_php: 15,
      payment_reference: 'GCASH-112233',
      created_at: new Date().toISOString(),
    }
    vi.mocked(api.listManageOpenPlays).mockResolvedValue([
      { ...openPlay, registrations: [awaitingReg], pending_payment_count: 1 },
    ])
    vi.mocked(api.decideOpenPlayRegistration).mockResolvedValue({ ...awaitingReg, status: 'confirmed' })

    render(<MemoryRouter><OpenPlayManage role="staff" /></MemoryRouter>)

    expect(await screen.findByText('Evening Open Play')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /New session/i })).not.toBeInTheDocument()
    expect(screen.getByText('GCASH-112233')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Copy link/i })).toBeInTheDocument()
    expect(api.listManageOpenPlays).toHaveBeenCalledWith(true)

    await user.click(screen.getByRole('button', { name: /^Confirm$/i }))
    await waitFor(() => {
      expect(api.decideOpenPlayRegistration).toHaveBeenCalledWith('opr-1', 'confirm', null, 'rally-point-gensan')
    })
  })

  it('shows active legacy signups and hides cancelled ones for staff', async () => {
    vi.mocked(api.listManageOpenPlays).mockResolvedValue([{
      ...openPlay,
      signups: [
        { ...joinedSignup, id: 'joined', member },
        { ...joinedSignup, id: 'cancelled', member_id: 'former', status: 'cancelled', member: { ...member, full_name: 'Former Player' } },
      ],
    }])
    render(<MemoryRouter><OpenPlayManage role="staff" /></MemoryRouter>)

    expect(await screen.findByText('Evening Open Play')).toBeInTheDocument()
    expect(screen.getByText('Jamie Player', { selector: 'section li' })).toBeInTheDocument()
    expect(screen.queryByText('Former Player')).not.toBeInTheDocument()
  })

  it('preserves the selected court for admin and saves share settings in Philippine time', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)
    await waitFor(() => expect(api.listCourts).toHaveBeenCalledTimes(1))

    await user.click(screen.getByRole('button', { name: /New session/i }))
    expect(screen.getByLabelText('Start time (PH)')).toHaveDisplayValue('6:00 PM')
    expect(screen.getByLabelText('Duration')).toHaveDisplayValue('2 hours')
    expect(screen.getByLabelText('Player limit')).toHaveValue(8)
    expect(screen.getByLabelText('Fee per player (PHP)')).toHaveValue(250)
    expect(screen.getByLabelText('Platform fee (PHP)')).toHaveValue(0)
    expect(screen.getByLabelText('Who may join')).toHaveValue('everyone')
    expect(screen.getByLabelText('Waitlist offer time')).toHaveValue('120')

    // Multi-court picker: untick the default Court A, tick Court B.
    await user.click(screen.getByRole('checkbox', { name: 'Court B' }))
    await user.click(screen.getByRole('checkbox', { name: 'Court A' }))
    await user.selectOptions(screen.getByLabelText('Start time (PH)'), '7:00 AM')
    await user.selectOptions(screen.getByLabelText('Duration'), '3 hours')
    await user.selectOptions(screen.getByLabelText('Who may join'), 'members_only')
    fireEvent.change(screen.getByLabelText('Date (PH)'), { target: { value: '2026-12-20' } })
    await user.click(screen.getByRole('button', { name: 'Publish session' }))

    await waitFor(() => expect(api.listCourts).toHaveBeenCalledTimes(2))
    expect(api.saveOpenPlay).toHaveBeenCalledWith(expect.objectContaining({
      court_id: 'court-b',
      court_ids: ['court-b'],
      start_at: '2026-12-19T23:00:00.000Z',
      end_at: '2026-12-20T02:00:00.000Z',
      fee: 250,
      platform_fee_php: 0,
      capacity: 8,
      eligibility: 'members_only',
      is_published: true,
      waitlist_offer_minutes: 120,
    }), 'rally-point-gensan')

    await user.click(screen.getByRole('button', { name: /New session/i }))
    expect(screen.getByRole('checkbox', { name: 'Court B' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Court A' })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('button', { name: 'Publish session' })).not.toBeInTheDocument()
  })

  it.each(['America/New_York', 'Pacific/Auckland'])('publishes the chosen time as Philippine time on a device in %s', async (zone) => {
    const original = env.TZ
    env.TZ = zone
    try {
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone)
      const user = userEvent.setup()
      render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)
      await user.click(screen.getByRole('button', { name: /New session/i }))
      fireEvent.change(screen.getByLabelText('Date (PH)'), { target: { value: '2026-12-20' } })
      await user.click(screen.getByRole('button', { name: 'Publish session' }))

      await waitFor(() => expect(api.saveOpenPlay).toHaveBeenCalledWith(expect.objectContaining({
        start_at: '2026-12-20T10:00:00.000Z',
        end_at: '2026-12-20T12:00:00.000Z',
      }), 'rally-point-gensan'))
    } finally {
      if (original === undefined) delete env.TZ
      else env.TZ = original
    }
  })

  it('keeps the creation form open and shows the failure when publishing fails', async () => {
    const user = userEvent.setup()
    vi.mocked(api.saveOpenPlay).mockRejectedValue(new Error('Court unavailable'))
    render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: /New session/i }))
    await user.click(screen.getByRole('button', { name: 'Publish session' }))

    expect(await screen.findByText('Court unavailable')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publish session' })).toBeInTheDocument()
    expect(api.listManageOpenPlays).toHaveBeenCalledTimes(1)
  })

  it('syncs the − / + court stepper with Open floor and court checkboxes', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><OpenPlayManage role="admin" /></MemoryRouter>)
    await waitFor(() => expect(api.listCourts).toHaveBeenCalledTimes(1))

    await user.click(screen.getByRole('button', { name: /New session/i }))
    const openFloor = screen.getByRole('checkbox', { name: /Open floor/i })
    const courtA = screen.getByRole('checkbox', { name: 'Court A' })
    const courtB = screen.getByRole('checkbox', { name: 'Court B' })
    const decreaseBtn = screen.getByRole('button', { name: 'Decrease number of courts' })
    const increaseBtn = screen.getByRole('button', { name: 'Increase number of courts' })

    // Switch to Open floor (0)
    await user.click(openFloor)
    expect(openFloor).toBeChecked()
    expect(courtA).not.toBeChecked()
    expect(courtB).not.toBeChecked()
    expect(decreaseBtn).toBeDisabled()

    // Step 0 -> 1 -> 2
    await user.click(increaseBtn)
    expect(openFloor).not.toBeChecked()
    expect(courtA).toBeChecked()
    expect(courtB).not.toBeChecked()

    await user.click(increaseBtn)
    expect(courtA).toBeChecked()
    expect(courtB).toBeChecked()
    expect(increaseBtn).toBeDisabled()

    // Step 2 -> 1 -> 0 (returns to Open floor)
    await user.click(decreaseBtn)
    expect(courtA).toBeChecked()
    expect(courtB).not.toBeChecked()

    await user.click(decreaseBtn)
    expect(openFloor).toBeChecked()
    expect(courtA).not.toBeChecked()
    expect(decreaseBtn).toBeDisabled()
  })
})
