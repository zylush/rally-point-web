import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthContext } from '../context/AuthContext'
import { api } from '../lib/api'
import { setActiveClubId } from '../lib/clubContext'
import { demoStore } from '../lib/demoStore'
import { load, save } from '../lib/demo/persistence'
import { setDemoPassword } from '../lib/demo/credentials'
import type { Profile } from '../types'
import { MemberOpenPlay, OpenPlayManage } from './OpenPlay'

function addMemberUser(id: string, name: string, email: string) {
  const db = load()
  db.profiles.push({ id, email, full_name: name, role: 'member', created_at: '2026-12-01T00:00:00Z' })
  db.members.push({
    id: `m_${id}`,
    club_id: db.clubs[0].id,
    user_id: id,
    member_code: `BR-${id}`,
    full_name: name,
    email,
    membership_type: 'standard',
    status: 'active',
    join_date: '2026-12-01',
    expiry_date: '2027-12-01',
    qr_token: `qr_${id}`,
    created_at: '2026-12-01T00:00:00Z',
  })
  save(db)
  setDemoPassword(email, 'password123')
}

describe('Phase 2 & 3 demo operations (walk-ins, recurring series, managers, chat)', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  it('adds guest walk-ins including over-capacity override, toggles check-in, and creates 2-26 week series', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()

    // Create weekly series of 4 weeks
    const series = demoStore.createOpenPlaySeries({
      title: 'Tuesday Ladder',
      start_at: start,
      end_at: end,
      capacity: 2,
      fee: 200,
      skill_level: 'all',
      repeat_weeks: 4,
    })
    expect(series.created_count).toBe(4)
    expect(series.session_ids).toHaveLength(4)

    const opId = series.session_ids[0]
    const w1 = demoStore.addOpenPlayWalkIn({
      open_play_id: opId,
      guest_name: 'Walk-in One',
      payment_method: 'cash',
      amount: 200,
    })
    expect(w1.is_walk_in).toBe(true)
    expect(w1.checked_in_at).toBeTruthy()
    expect(w1.is_over_capacity).toBe(false)

    demoStore.addOpenPlayWalkIn({
      open_play_id: opId,
      guest_name: 'Walk-in Two',
      payment_method: 'gcash',
      amount: 200,
    })

    // Full without override -> rejected
    expect(() => demoStore.addOpenPlayWalkIn({
      open_play_id: opId,
      guest_name: 'Walk-in Three',
      payment_method: 'cash',
    })).toThrow(/past capacity/i)

    // With override -> seated over capacity
    const w3 = demoStore.addOpenPlayWalkIn({
      open_play_id: opId,
      guest_name: 'Walk-in Three',
      payment_method: 'comped',
      allow_over_capacity: true,
    })
    expect(w3.is_over_capacity).toBe(true)
    expect(w3.fee_amount).toBe(0)

    // Toggle check-in off and cancel remaining series
    const unchecked = demoStore.toggleOpenPlayCheckIn(w1.id, false)
    expect(unchecked.checked_in_at).toBeNull()
    const cancelled = demoStore.cancelOpenPlaySeries(series.series_id)
    expect(cancelled.cancelled_count).toBe(4)
  })

  it('caps session managers at 5 and supports participant chat with announcements and moderation', () => {
    for (let i = 1; i <= 6; i += 1) {
      addMemberUser(`mgr_${i}`, `Host ${i}`, `host${i}@brinely.info`)
    }
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Friday Mixer',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })

    for (let i = 1; i <= 5; i += 1) {
      demoStore.setOpenPlayManager(op.id, `mgr_${i}`, true, i === 1)
    }
    expect(() => demoStore.setOpenPlayManager(op.id, 'mgr_6', true, false)).toThrow(/at most 5/i)

    // Assigned member sees managed session and can post pinned announcement
    demoStore.login('host1@brinely.info', 'password123')
    expect(demoStore.listMyManagedOpenPlays().some((s) => s.id === op.id)).toBe(true)
    const ann = demoStore.sendOpenPlayMessage(op.id, 'Courts open at 6 PM sharp!', true)
    const chat = demoStore.listOpenPlayMessages(op.id)
    expect(chat.can_moderate).toBe(true)
    expect(chat.messages[0].is_announcement).toBe(true)
    expect(chat.messages[0].is_pinned).toBe(true)

    // Delete message
    demoStore.moderateOpenPlayMessage(ann.id, 'delete')
    expect(demoStore.listOpenPlayMessages(op.id).messages[0].is_deleted).toBe(true)
  })

  it('masks sender_user_id for hidden players in chat while preserving is_mine and enforces club scoping on cancelOpenPlaySeries', () => {
    addMemberUser('hidden_player', 'Hidden Player', 'hidden@brinely.info')
    addMemberUser('viewer_player', 'Viewer Player', 'viewer@brinely.info')
    demoStore.login('hidden@brinely.info', 'password123')
    demoStore.setMyOpenPlayPrivacy('hidden_player', 'hidden')

    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const series = demoStore.createOpenPlaySeries({
      title: 'Scoped Series',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
      repeat_weeks: 2,
    })
    const opId = series.session_ids[0]
    demoStore.addOpenPlayWalkIn({ open_play_id: opId, member_id: 'm_hidden_player', payment_method: 'comped' })
    demoStore.addOpenPlayWalkIn({ open_play_id: opId, member_id: 'm_viewer_player', payment_method: 'comped' })

    demoStore.login('hidden@brinely.info', 'password123')
    demoStore.sendOpenPlayMessage(opId, 'Hello quietly!')
    const ownView = demoStore.listOpenPlayMessages(opId)
    expect(ownView.messages[0].is_mine).toBe(true)
    expect(ownView.messages[0].sender_user_id).toBe('hidden_player')

    demoStore.login('viewer@brinely.info', 'password123')
    const otherView = demoStore.listOpenPlayMessages(opId)
    expect(otherView.messages[0].is_mine).toBe(false)
    expect(otherView.messages[0].sender_user_id).toBeNull()
    expect(otherView.messages[0].sender_name).toBe('Anonymous player')

    // Foreign club admin cannot cancel another club's series
    demoStore.login('davao.admin@brinely.info', 'davao123')
    const davaoDb = load()
    const davaoClub = davaoDb.clubs.find((c) => c.slug === 'davao-smash-club') ?? davaoDb.clubs[1]
    if (davaoClub) {
      setActiveClubId(davaoClub.id)
      try {
        const res = demoStore.cancelOpenPlaySeries(series.series_id)
        expect(res.cancelled_count).toBe(0)
      } finally {
        setActiveClubId(null)
      }
    }
  })
})

function renderWithAuth(user: Profile, node: ReactNode) {
  const club = { club_id: 'club_1', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: user.role as 'member' | 'admin' }
  return render(
    <AuthContext.Provider
      value={{
        user,
        loading: false,
        demo: true,
        clubs: [club],
        activeClub: club,
        switchClub: vi.fn(),
        joinClub: vi.fn(),
        signIn: vi.fn(),
        signUpMember: vi.fn(),
        verifySignupCode: vi.fn(),
        resendSignupCode: vi.fn(),
        signOut: vi.fn(),
        resetDemo: vi.fn(),
        requestPasswordReset: vi.fn(),
        setNewPassword: vi.fn(),
        refreshProfile: vi.fn(),
        member: null,
      } as never}
    >
      <MemoryRouter>{node}</MemoryRouter>
    </AuthContext.Provider>,
  )
}

describe('Phase 2 & 3 review fix UI checks', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows confirmed roster and newly added walk-in immediately for a hosting member', async () => {
    const user = userEvent.setup()
    addMemberUser('host_ui', 'Mia Host', 'miahost@brinely.info')
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Hosted Open Play',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 200,
      skill_level: 'all',
    })
    demoStore.addOpenPlayWalkIn({
      open_play_id: op.id,
      guest_name: 'Early Bird',
      payment_method: 'cash',
      amount: 200,
    })
    demoStore.setOpenPlayManager(op.id, 'host_ui', true, false)

    const hostUser = demoStore.login('miahost@brinely.info', 'password123')
    renderWithAuth(hostUser, <MemberOpenPlay />)

    const hostingHeading = await screen.findByRole('heading', { name: /Sessions you're hosting/i })
    expect(hostingHeading).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Door & walk-ins/i }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Early Bird/)).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/Guest name/i), 'Late Arrival')
    await user.click(within(dialog).getByRole('button', { name: /Add & check in walk-in/i }))

    expect(await within(dialog).findByText(/Late Arrival/)).toBeInTheDocument()
    expect(within(dialog).getByText(/2 of 8 filled/i)).toBeInTheDocument()
  })

  it('calls cancelOpenPlaySeries and refreshes when admin confirms cancelling future sessions', async () => {
    const user = userEvent.setup()
    const adminUser = demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const series = demoStore.createOpenPlaySeries({
      title: 'Weekly Drill Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 200,
      skill_level: 'all',
      repeat_weeks: 3,
    })
    const cancelSpy = vi.spyOn(api, 'cancelOpenPlaySeries')

    renderWithAuth(adminUser, <OpenPlayManage role="admin" />)

    const buttons = await screen.findAllByRole('button', { name: 'Cancel future in series' })
    expect(buttons.length).toBeGreaterThanOrEqual(3)

    await user.click(buttons[0])
    await user.click(screen.getByRole('button', { name: 'Confirm cancel future' }))

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith(series.series_id, expect.any(String), 'rally-point-gensan')
    })
    expect(await screen.findByText(/Cancelled 3 upcoming sessions in series/i)).toBeInTheDocument()
  })

  it('lets admins delete empty sessions, cancel sessions with players, and guards staff/history', async () => {
    const user = userEvent.setup()
    const adminUser = demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()

    const emptyOp = demoStore.saveOpenPlay({
      title: 'Accidental Draft',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
      is_published: false,
    })
    const bookedOp = demoStore.saveOpenPlay({
      title: 'Saturday Booked Session',
      start_at: new Date(Date.now() + 2 * 86400000).toISOString(),
      end_at: new Date(Date.now() + 2 * 86400000 + 2 * 3600000).toISOString(),
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    demoStore.addOpenPlayWalkIn({
      open_play_id: bookedOp.id,
      guest_name: 'Walk In Player',
      payment_method: 'comped',
    })
    expect(() => demoStore.deleteOpenPlay(bookedOp.id)).toThrow(/Cancel it instead/i)

    const rallyOp = demoStore.saveOpenPlay({
      title: 'Rally History Session',
      start_at: new Date(Date.now() + 3 * 86400000).toISOString(),
      end_at: new Date(Date.now() + 3 * 86400000 + 2 * 3600000).toISOString(),
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    demoStore.addOpenPlayWalkIn({ open_play_id: rallyOp.id, guest_name: 'P1', payment_method: 'comped' })
    demoStore.addOpenPlayWalkIn({ open_play_id: rallyOp.id, guest_name: 'P2', payment_method: 'comped' })
    const rs = demoStore.startOrUpdateRally(rallyOp.id, {
      mode: 'fair_rotation',
      team_size: 1,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    demoStore.createRallyMatches(rallyOp.id, [
      { court_name: 'Court 1', team_a_player_ids: [rs.players[0].id], team_b_player_ids: [rs.players[1].id] },
    ])
    expect(() => demoStore.deleteOpenPlay(rallyOp.id)).toThrow(/Cancel it instead/i)

    demoStore.login('staff@brinely.info', 'staff123')
    expect(() => demoStore.deleteOpenPlay(emptyOp.id)).toThrow(/admin/i)
    expect(() => demoStore.cancelOpenPlay(emptyOp.id)).toThrow(/admin/i)

    demoStore.login('admin@brinely.info', 'admin123')
    renderWithAuth(adminUser, <OpenPlayManage role="admin" />)

    // Delete empty session via 2-step confirmation
    const emptyHeading = await screen.findByRole('heading', { name: 'Accidental Draft' })
    const emptyCard = emptyHeading.closest('section')!
    await user.click(within(emptyCard).getByRole('button', { name: /Delete/i }))
    await user.click(within(emptyCard).getByRole('button', { name: 'Confirm delete' }))
    expect(await screen.findByText('Open play session deleted')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Accidental Draft' })).not.toBeInTheDocument()

    // Cancel booked session via 2-step confirmation -> moves to Past & cancelled tab
    const bookedHeading = await screen.findByRole('heading', { name: 'Saturday Booked Session' })
    const bookedCard = bookedHeading.closest('section')!
    await user.click(within(bookedCard).getByRole('button', { name: 'Cancel session' }))
    await user.click(within(bookedCard).getByRole('button', { name: 'Confirm cancel' }))
    expect(await screen.findByText('Open play session cancelled')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Saturday Booked Session' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /Past & cancelled/i }))
    expect(await screen.findByRole('heading', { name: 'Saturday Booked Session' })).toBeInTheDocument()

    // A session that has ended cannot be cancelled, and its card offers no cancel button
    const endedDb = load()
    const ended = endedDb.openPlays.find((op) => op.id === rallyOp.id)!
    ended.start_at = new Date(Date.now() - 3 * 3600000).toISOString()
    ended.end_at = new Date(Date.now() - 3600000).toISOString()
    save(endedDb)
    expect(() => demoStore.cancelOpenPlay(rallyOp.id)).toThrow(/already ended/i)
    cleanup()
    renderWithAuth(adminUser, <OpenPlayManage role="admin" />)
    await user.click(await screen.findByRole('tab', { name: /Past & cancelled/i }))
    const endedCard = (await screen.findByRole('heading', { name: 'Rally History Session' })).closest('section')!
    expect(within(endedCard).queryByRole('button', { name: 'Cancel session' })).not.toBeInTheDocument()

    // Re-cancelling is idempotent, cancels waitlisted spots, and hides awaiting payments from desk queue
    const notifOp = demoStore.saveOpenPlay({
      title: 'Notify Once Session',
      start_at: new Date(Date.now() + 4 * 86400000).toISOString(),
      end_at: new Date(Date.now() + 4 * 86400000 + 2 * 3600000).toISOString(),
      capacity: 8,
      fee: 150,
      skill_level: 'all',
    })
    addMemberUser('wl_user', 'Waitlisted Player', 'wlplayer@brinely.info')
    addMemberUser('pay_user', 'Pending Player', 'payplayer@brinely.info')
    const db = load()
    db.openPlayRegistrations ??= []
    db.openPlayRegistrations.push(
      {
        id: 'reg_wl_cancel',
        club_id: db.clubs[0].id,
        open_play_id: notifOp.id,
        member_id: 'm_wl_user',
        status: 'waitlisted',
        fee_amount: 150,
        platform_fee_php: 0,
        waitlist_position: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: 'reg_pay_cancel',
        club_id: db.clubs[0].id,
        open_play_id: notifOp.id,
        member_id: 'm_pay_user',
        status: 'awaiting_confirmation',
        fee_amount: 150,
        platform_fee_php: 0,
        payment_reference: 'REF-CANCEL-1',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    )
    save(db)

    expect(demoStore.listPendingEventPayments().some((p) => p.registration_id === 'reg_pay_cancel')).toBe(true)
    demoStore.cancelOpenPlay(notifOp.id)
    demoStore.cancelOpenPlay(notifOp.id)

    const after = load()
    expect(after.openPlayRegistrations?.find((r) => r.id === 'reg_wl_cancel')?.status).toBe('cancelled')
    expect(
      after.notifications.filter((n) => n.user_id === 'wl_user' && n.title === 'Open play cancelled'),
    ).toHaveLength(1)
    expect(demoStore.listPendingEventPayments().some((p) => p.registration_id === 'reg_pay_cancel')).toBe(false)
  })

  it('paginates OpenPlayManage with Upcoming / Past tabs and Show more button', async () => {
    const user = userEvent.setup()
    const adminUser = demoStore.login('admin@brinely.info', 'admin123')
    for (let i = 1; i <= 12; i += 1) {
      demoStore.saveOpenPlay({
        title: `Upcoming Session ${i}`,
        start_at: new Date(Date.now() + (i + 10) * 86400000).toISOString(),
        end_at: new Date(Date.now() + (i + 10) * 86400000 + 2 * 3600000).toISOString(),
        capacity: 8,
        fee: 0,
        skill_level: 'all',
      })
    }

    renderWithAuth(adminUser, <OpenPlayManage role="admin" />)
    expect(await screen.findByRole('tab', { name: /Upcoming/i })).toHaveAttribute('aria-selected', 'true')
    const showMore = await screen.findByRole('button', { name: /Show more sessions/i })
    await user.click(showMore)
    expect(await screen.findByRole('heading', { name: 'Upcoming Session 12' })).toBeInTheDocument()
  })

  it('supports multi-select skill levels including Novice and required Others text', async () => {
    const user = userEvent.setup()
    const adminUser = demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 3 * 86400000).toISOString()
    const end = new Date(Date.now() + 3 * 86400000 + 2 * 3600000).toISOString()

    expect(() =>
      demoStore.saveOpenPlay({
        title: 'Invalid Other Level',
        start_at: start,
        end_at: end,
        capacity: 8,
        fee: 0,
        skill_level: 'all',
        skill_levels: ['beginner', 'other'],
        skill_level_other: '   ',
      }),
    ).toThrow(/specify the other skill level/i)

    renderWithAuth(adminUser, <OpenPlayManage role="admin" />)
    await user.click(await screen.findByRole('button', { name: /New session/i }))

    const titleInput = screen.getByLabelText('Title')
    await user.clear(titleInput)
    await user.type(titleInput, 'Mixed Ladder Night')
    fireEvent.change(screen.getByLabelText('Date (PH)'), { target: { value: start.slice(0, 10) } })

    await user.click(screen.getByRole('button', { name: 'Beginners' }))
    await user.click(screen.getByRole('button', { name: 'Novice' }))
    await user.click(screen.getByRole('button', { name: 'Others' }))

    const otherInput = screen.getByLabelText('Specify other level')
    // Use fireEvent/submit validation via clicking publish with whitespace
    await user.type(otherInput, '   ')
    await user.click(screen.getByRole('button', { name: 'Publish session' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/specify the other skill level/i)

    await user.clear(otherInput)
    await user.type(otherInput, 'DUPR 3.25+')
    await user.click(screen.getByRole('button', { name: 'Publish session' }))

    expect(await screen.findByText(/Beginners · Novice · DUPR 3\.25\+/)).toBeInTheDocument()
  })
})
