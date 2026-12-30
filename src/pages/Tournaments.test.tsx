import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ClubLeaderboardSnapshot,
  Court,
  Member,
  MyClub,
  Profile,
  PublicClub,
  PublicClubDetail,
  PublicClubLiveScoreboard,
  TournamentDetail,
  TournamentEventDetail,
  TournamentRegistration,
  TournamentSummary,
  Venue,
} from '../types'
import { ClubDetailPage } from './Clubs'
import { BigScreenCourtWall } from '../components/BigScreenCourtWall'
import { LiveScoreboardTvView } from '../components/LiveScoreboardTvView'
import { LiveScorekeeperModal } from '../components/LiveScorekeeperModal'
import { TvBoard } from './ScheduleBoard'
import { SuperadminOpenPlay } from './SuperadminOpenPlay'
import { SuperadminTournaments } from './SuperadminTournaments'
import {
  AdminTournamentDetailPage,
  AdminTournamentEventDetailPage,
  AdminTournamentsPage,
  MemberTournamentDetailPage,
  MemberTournamentsPage,
  PublicClubTournamentsPage,
  PublicTournamentDetailPage,
  PublicTournamentEventDetailPage,
  PublicTournamentsPage,
  StaffTournamentDetailPage,
  StaffTournamentsPage,
  SuperadminTournamentDetailPage,
} from './Tournaments'
import { api } from '../lib/api'

const auth = vi.hoisted(() => ({
  user: null as Profile | null,
  activeClub: { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'member' } as MyClub | null,
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: auth.user,
    loading: false,
    activeClub: auth.activeClub,
    clubs: auth.activeClub ? [auth.activeClub] : [],
    switchClub: vi.fn(),
    signOut: vi.fn(),
  }),
}))

vi.mock('../lib/api', () => ({
  api: {
    publicClub: vi.fn(),
    publicClubDetail: vi.fn(),
    publicClubProfile: vi.fn(),
    publicClubLeaderboard: vi.fn(),
    publicDaySchedule: vi.fn(),
    listPublicClubTournaments: vi.fn(),
    listPublicTournaments: vi.fn(),
    publicTournament: vi.fn(),
    listPublicTournamentEvents: vi.fn(),
    listPublicClubTournamentEvents: vi.fn(),
    publicTournamentEvent: vi.fn(),
    listClubTournaments: vi.fn(),
    listClubTournamentEvents: vi.fn(),
    clubTournamentEvent: vi.fn(),
    clubTournament: vi.fn(),
    createTournament: vi.fn(),
    createTournamentEvent: vi.fn(),
    updateTournamentEvent: vi.fn(),
    addEventDivision: vi.fn(),
    setTournamentPlayers: vi.fn(),
    addTournamentGuest: vi.fn(),
    removeTournamentEntry: vi.fn(),
    upsertTournamentTeam: vi.fn(),
    removeTournamentTeam: vi.fn(),
    reorderTournamentSeeds: vi.fn(),
    shuffleTournamentSeeds: vi.fn(),
    advancePoolsToKnockout: vi.fn(),
    generateNextSwissRound: vi.fn(),
    substituteTournamentPlayer: vi.fn(),
    swapUnplayedMatchTeams: vi.fn(),
    setTeamWalkover: vi.fn(),
    toggleQueuePlayerActive: vi.fn(),
    generateTournamentDraw: vi.fn(),
    startTournament: vi.fn(),
    setTournamentScorer: vi.fn(),
    updateTournamentRegistrationSettings: vi.fn(),
    registerForTournament: vi.fn(),
    joinTournamentInvite: vi.fn(),
    submitTournamentPayment: vi.fn(),
    withdrawTournamentRegistration: vi.fn(),
    myTournamentRegistrations: vi.fn(),
    listTournamentRegistrations: vi.fn(),
    decideTournamentRegistration: vi.fn(),
    pairTournamentFreeAgents: vi.fn(),
    completeTournament: vi.fn(),
    cancelTournament: vi.fn(),
    drawTournamentQueueMatch: vi.fn(),
    assignTournamentMatchCourt: vi.fn(),
    undoTournamentMatch: vi.fn(),
    cancelTournamentQueueMatch: vi.fn(),
    scoreTournamentMatch: vi.fn(),
    startLiveMatch: vi.fn(),
    recordLivePoint: vi.fn(),
    undoLivePoint: vi.fn(),
    resetLiveMatch: vi.fn(),
    finalizeLiveMatch: vi.fn(),
    setFeaturedLiveMatch: vi.fn(),
    publicClubLiveScoreboard: vi.fn(),
    memberRoster: vi.fn(),
    listCourts: vi.fn(),
    listVenues: vi.fn(),
    platformClubs: vi.fn(),
    platformOpenPlayOptions: vi.fn(),
    platformListOpenPlays: vi.fn(),
    platformCreateOpenPlay: vi.fn(),
    platformTournamentRoster: vi.fn(),
  },
}))

const publicClub: PublicClub = { id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan' }
const courts: Court[] = [{ id: 'c-1', venue_id: 'v-1', name: 'Court A', status: 'available', hourly_rate: 500 }]
const venues: Venue[] = [{ id: 'v-1', club_id: 'club-gensan', slug: 'main', name: 'Main Hall', timezone: 'Asia/Manila', open_hour: 6, close_hour: 22, is_active: true }]
const roster: Member[] = [
  { id: 'mem-1', member_code: 'RP-1001', full_name: 'Mia Member', membership_type: 'premium', status: 'active', join_date: '2026-01-01', expiry_date: '2026-12-31', created_at: '2026-01-01' },
  { id: 'mem-2', member_code: 'RP-1002', full_name: 'Jonah Cruz', membership_type: 'standard', status: 'active', join_date: '2026-01-01', expiry_date: '2026-12-31', created_at: '2026-01-01' },
  { id: 'mem-3', member_code: 'RP-1003', full_name: 'Kyla Tan', membership_type: 'basic', status: 'active', join_date: '2026-01-01', expiry_date: '2026-12-31', created_at: '2026-01-01' },
  { id: 'mem-4', member_code: 'RP-1004', full_name: 'Marco Reyes', membership_type: 'basic', status: 'active', join_date: '2026-01-01', expiry_date: '2026-12-31', created_at: '2026-01-01' },
  { id: 'mem-5', member_code: 'RP-1005', full_name: 'Paolo Lim', membership_type: 'basic', status: 'active', join_date: '2026-01-01', expiry_date: '2026-12-31', created_at: '2026-01-01' },
]

const bracketSummary: TournamentSummary = {
  id: 't-bracket',
  club_id: 'club-gensan',
  venue_id: 'v-1',
  venue_name: 'Main Hall',
  title: 'Sunday Bracket',
  format: 'single_elimination',
  team_size: 2,
  status: 'live',
  counts_for_leaderboard: true,
  scheduled_at: null,
  notes: 'Rally to 11',
  started_at: '2026-11-26T00:00:00Z',
  completed_at: null,
  created_at: '2026-11-26T00:00:00Z',
  player_count: 4,
  team_count: 2,
  active_matches: 1,
  completed_matches: 0,
  total_matches: 1,
  champion_label: null,
}

const bracketDetail: TournamentDetail = {
  club: publicClub,
  tournament: bracketSummary,
  players: [
    { member_id: 'mem-1', full_name: 'Mia Member', nickname: null, photo_url: null },
    { member_id: 'mem-2', full_name: 'Jonah Cruz', nickname: null, photo_url: null },
    { member_id: 'mem-3', full_name: 'Kyla Tan', nickname: null, photo_url: null },
    { member_id: 'mem-4', full_name: 'Marco Reyes', nickname: null, photo_url: null },
  ],
  teams: [
    {
      id: 'team-1',
      seed: 1,
      name: 'Mia Member / Jonah Cruz',
      players: [
        { member_id: 'mem-1', full_name: 'Mia Member', nickname: null, photo_url: null },
        { member_id: 'mem-2', full_name: 'Jonah Cruz', nickname: null, photo_url: null },
      ],
    },
    {
      id: 'team-2',
      seed: 2,
      name: 'Kyla Tan / Marco Reyes',
      players: [
        { member_id: 'mem-3', full_name: 'Kyla Tan', nickname: null, photo_url: null },
        { member_id: 'mem-4', full_name: 'Marco Reyes', nickname: null, photo_url: null },
      ],
    },
  ],
  matches: [{
    id: 'tm-finals',
    tournament_id: 't-bracket',
    round_number: 1,
    match_order: 1,
    round_label: 'Finals',
    court_id: 'c-1',
    court_name: 'Court A',
    team_a_id: 'team-1',
    team_b_id: 'team-2',
    team_a_name: 'Mia Member / Jonah Cruz',
    team_b_name: 'Kyla Tan / Marco Reyes',
    team_a_seed: 1,
    team_b_seed: 2,
    team_a_players: [
      { member_id: 'mem-1', full_name: 'Mia Member', nickname: null, photo_url: null },
      { member_id: 'mem-2', full_name: 'Jonah Cruz', nickname: null, photo_url: null },
    ],
    team_b_players: [
      { member_id: 'mem-3', full_name: 'Kyla Tan', nickname: null, photo_url: null },
      { member_id: 'mem-4', full_name: 'Marco Reyes', nickname: null, photo_url: null },
    ],
    status: 'ready',
    winner_side: null,
    score_a: null,
    score_b: null,
    next_match_id: null,
    next_match_side: null,
    club_match_id: null,
    completed_at: null,
    created_at: '2026-11-26T00:00:00Z',
  }],
  standings: [{
    rank: 1,
    member_id: 'mem-1',
    full_name: 'Mia Member',
    nickname: null,
    photo_url: null,
    points: 0,
    wins: 0,
    losses: 0,
    games_played: 0,
    win_pct: 0,
    score_diff: 0,
    streak: 0,
  }],
  scorers: [{ user_id: 'u-staff', full_name: 'Sam Staff', email: 'staff@brinely.info', is_club_scorer: false, can_score: false }],
  my_member_id: 'mem-1',
  can_score: true,
  can_manage: true,
}

const queueDetail: TournamentDetail = {
  club: publicClub,
  tournament: {
    ...bracketSummary,
    id: 't-queue',
    title: 'Queue Night',
    format: 'random_queue',
  },
  players: bracketDetail.players,
  teams: [],
  matches: [{
    ...bracketDetail.matches[0],
    id: 'tm-q1',
    tournament_id: 't-queue',
    round_label: 'Game 1',
    team_a_id: null,
    team_b_id: null,
    team_a_name: null,
    team_b_name: null,
    team_a_seed: null,
    team_b_seed: null,
  }],
  standings: bracketDetail.standings,
  scorers: [],
  my_member_id: 'mem-1',
  can_score: true,
  can_manage: false,
}

const clubDetail: PublicClubDetail = {
  slug: 'rally-point-gensan',
  name: 'Rally Point Gensan',
  city: 'General Santos City',
  address: null,
  venues: [{
    id: 'v-1',
    name: 'Main Hall',
    open_hour: 0,
    close_hour: 24,
    address: null,
    city: null,
    latitude: null,
    longitude: null,
    courts: [{ id: 'c-1', name: 'Court A', hourly_rate: 500, member_rate: null, in_service: true }],
  }],
}

const emptyLeaderboard: ClubLeaderboardSnapshot = {
  club: publicClub,
  period: 'month',
  format: 'all',
  entries: [],
  recent_matches: [],
  total_players: 0,
  total_matches: 0,
}

function Where() {
  return <p data-testid="where">{`${useLocation().pathname}${useLocation().search}`}</p>
}

beforeEach(() => {
  vi.resetAllMocks()
  auth.user = null
  auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'member' }
  vi.mocked(api.publicClub).mockResolvedValue(publicClub)
  vi.mocked(api.publicClubDetail).mockResolvedValue(clubDetail)
  vi.mocked(api.publicClubProfile).mockResolvedValue(null)
  vi.mocked(api.publicClubLeaderboard).mockResolvedValue(emptyLeaderboard)
  vi.mocked(api.publicDaySchedule).mockResolvedValue([])
  vi.mocked(api.listPublicClubTournaments).mockResolvedValue([bracketSummary])
  vi.mocked(api.listPublicTournaments).mockResolvedValue([])
  vi.mocked(api.publicTournament).mockResolvedValue({ ...bracketDetail, can_score: false, can_manage: false })
  vi.mocked(api.listPublicTournamentEvents).mockResolvedValue([])
  vi.mocked(api.listPublicClubTournamentEvents).mockResolvedValue([])
  vi.mocked(api.publicTournamentEvent).mockResolvedValue(null)
  vi.mocked(api.listClubTournaments).mockResolvedValue([bracketSummary])
  vi.mocked(api.listClubTournamentEvents).mockResolvedValue([])
  vi.mocked(api.clubTournamentEvent).mockResolvedValue({ club: publicClub, event: { id: 'ev-1', club_id: 'club-gensan', title: 'Gensan Open', status: 'setup', created_at: '2026-12-17T00:00:00Z', division_count: 1, total_players: 4 }, divisions: [bracketSummary], can_manage: true })
  vi.mocked(api.clubTournament).mockResolvedValue(bracketDetail)
  vi.mocked(api.createTournament).mockResolvedValue(bracketDetail)
  vi.mocked(api.createTournamentEvent).mockResolvedValue({ club: publicClub, event: { id: 'ev-1', club_id: 'club-gensan', title: 'Gensan Open', status: 'setup', created_at: '2026-12-17T00:00:00Z', division_count: 2, total_players: 0 }, divisions: [bracketSummary], can_manage: true })
  vi.mocked(api.updateTournamentEvent).mockResolvedValue({ club: publicClub, event: { id: 'ev-1', club_id: 'club-gensan', title: 'Gensan Open', status: 'setup', created_at: '2026-12-17T00:00:00Z', division_count: 1, total_players: 0 }, divisions: [bracketSummary], can_manage: true })
  vi.mocked(api.addEventDivision).mockResolvedValue(bracketDetail)
  vi.mocked(api.setTournamentPlayers).mockResolvedValue(bracketDetail)
  vi.mocked(api.addTournamentGuest).mockResolvedValue(bracketDetail)
  vi.mocked(api.removeTournamentEntry).mockResolvedValue(bracketDetail)
  vi.mocked(api.upsertTournamentTeam).mockResolvedValue(bracketDetail)
  vi.mocked(api.removeTournamentTeam).mockResolvedValue(bracketDetail)
  vi.mocked(api.reorderTournamentSeeds).mockResolvedValue(bracketDetail)
  vi.mocked(api.shuffleTournamentSeeds).mockResolvedValue(bracketDetail)
  vi.mocked(api.advancePoolsToKnockout).mockResolvedValue(bracketDetail)
  vi.mocked(api.generateNextSwissRound).mockResolvedValue(bracketDetail)
  vi.mocked(api.substituteTournamentPlayer).mockResolvedValue(bracketDetail)
  vi.mocked(api.swapUnplayedMatchTeams).mockResolvedValue(bracketDetail)
  vi.mocked(api.setTeamWalkover).mockResolvedValue(bracketDetail)
  vi.mocked(api.toggleQueuePlayerActive).mockResolvedValue(queueDetail)
  vi.mocked(api.generateTournamentDraw).mockResolvedValue(bracketDetail)
  vi.mocked(api.startTournament).mockResolvedValue(bracketDetail)
  vi.mocked(api.setTournamentScorer).mockResolvedValue(undefined)
  vi.mocked(api.myTournamentRegistrations).mockResolvedValue([])
  vi.mocked(api.listTournamentRegistrations).mockResolvedValue([])
  vi.mocked(api.publicClubLiveScoreboard).mockResolvedValue(null)
  vi.mocked(api.completeTournament).mockResolvedValue({ ...queueDetail, tournament: { ...queueDetail.tournament, status: 'completed', champion_label: 'Mia Member' } })
  vi.mocked(api.cancelTournament).mockResolvedValue({ ...bracketDetail, tournament: { ...bracketDetail.tournament, status: 'cancelled' } })
  vi.mocked(api.drawTournamentQueueMatch).mockResolvedValue(queueDetail)
  vi.mocked(api.assignTournamentMatchCourt).mockResolvedValue(bracketDetail)
  vi.mocked(api.cancelTournamentQueueMatch).mockResolvedValue(queueDetail)
  vi.mocked(api.scoreTournamentMatch).mockResolvedValue({
    ...bracketDetail,
    tournament: { ...bracketSummary, status: 'completed', champion_label: 'Mia Member / Jonah Cruz', completed_matches: 1, active_matches: 0 },
  })
  vi.mocked(api.memberRoster).mockResolvedValue(roster)
  vi.mocked(api.listCourts).mockResolvedValue(courts)
  vi.mocked(api.listVenues).mockResolvedValue(venues)
})

describe('Tournaments pages & TV views (Phase 2)', () => {
  it('renders public club tournaments preview on ClubDetailPage and public list/detail views', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan']}>
        <Routes>
          <Route path="/clubs/:slug" element={<ClubDetailPage />} />
          <Route path="/clubs/:slug/tournaments" element={<PublicClubTournamentsPage />} />
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Sunday Bracket')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: /See all tournaments/i }))

    expect(await screen.findByRole('heading', { name: 'Rally Point Gensan tournaments' })).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: /Sunday Bracket/i }))

    expect(await screen.findByRole('heading', { name: 'Finals' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Score match/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /Players \(4\)/i }))
    expect(await screen.findByText(/Seed #1/i)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Standings/i }))
    for (const col of ['Wins', 'Losses', 'Scored', 'Allowed', 'Diff', 'Ratio']) {
      expect(await screen.findByRole('columnheader', { name: col })).toBeInTheDocument()
    }
    expect(screen.getByText('Mia Member')).toBeInTheDocument()
  })

  it('switches TV board to Tournament view while preserving venue query parameter', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?venue=v-1']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<><TvBoard /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )

    const trBtn = await screen.findByRole('button', { name: 'Tournament' })
    await user.click(trBtn)

    await waitFor(() => {
      expect(api.listPublicClubTournaments).toHaveBeenCalledWith('rally-point-gensan', 20)
      expect(api.publicTournament).toHaveBeenCalledWith('rally-point-gensan', 't-bracket')
    })
    expect(screen.getByTestId('where')).toHaveTextContent('venue=v-1')
    expect(screen.getByTestId('where')).toHaveTextContent('view=tournament')
    expect(await screen.findByRole('heading', { name: 'Finals' })).toBeInTheDocument()
  })

  it('shows You are up notice for signed-in member playing an active match', async () => {
    auth.user = { id: 'u-member', email: 'member@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }
    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...bracketDetail, can_score: false, can_manage: false })
    render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/You're up next/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Score match/i })).not.toBeInTheDocument()
  })

  it('lets designated scorer draw random queue match and submit winner in 1 tap', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }
    vi.mocked(api.clubTournament).mockResolvedValue(queueDetail)

    render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-queue']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const drawBtn = await screen.findByRole('button', { name: /Draw next random match/i })
    await user.click(drawBtn)
    await waitFor(() => expect(api.drawTournamentQueueMatch).toHaveBeenCalledWith('t-queue', null, 'rally-point-gensan'))

    await user.click(screen.getByRole('button', { name: /Score match/i }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Team A score/i), '11')
    await user.type(within(dialog).getByLabelText(/Team B score/i), '7')
    await user.click(within(dialog).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))

    await waitFor(() => {
      expect(api.scoreTournamentMatch).toHaveBeenCalledWith({
        tournament_id: 't-queue',
        match_id: 'tm-q1',
        winner_side: 'a',
        score_a: 11,
        score_b: 7,
        court_id: 'c-1',
      }, 'rally-point-gensan')
    })
    expect(await screen.findByText(/Champion/i)).toBeInTheDocument()
  })

  it('lets club admin create tournament, randomize bracket, start tournament, and toggle tournament scorer', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    const setupBracket: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, status: 'setup', active_matches: 0 },
    }
    vi.mocked(api.createTournament).mockResolvedValue(setupBracket)
    vi.mocked(api.clubTournament).mockResolvedValue(setupBracket)

    render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /New tournament/i }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Tournament title/i), 'Saturday Cup')
    await user.click(within(dialog).getByRole('button', { name: /Pick 4/i }))
    await user.click(within(dialog).getByRole('button', { name: /Create tournament/i }))

    await waitFor(() => expect(api.createTournament).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Saturday Cup',
      format: 'single_elimination',
      team_size: 2,
      counts_for_leaderboard: true,
      player_ids: ['mem-1', 'mem-2', 'mem-3', 'mem-4'],
    }), 'rally-point-gensan'))

    const randomizeBtn = await screen.findByRole('button', { name: /Randomize teams & bracket/i })
    await user.click(randomizeBtn)
    await waitFor(() => expect(api.generateTournamentDraw).toHaveBeenCalledWith('t-bracket', 'rally-point-gensan'))

    await user.click(screen.getByRole('button', { name: /Allow scoring/i }))
    await waitFor(() => expect(api.setTournamentScorer).toHaveBeenCalledWith('t-bracket', 'u-staff', true, 'rally-point-gensan'))

    await user.click(screen.getByRole('button', { name: /Start tournament/i }))
    await waitFor(() => expect(api.startTournament).toHaveBeenCalledWith('t-bracket', 'rally-point-gensan'))
  })

  it('exercises admin roster edit, cancel flow, queue late player add, score validation, and error states', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    // 1) Setup tournament: Edit players -> search -> save -> Keep/Confirm cancel
    const oddSetup: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, status: 'setup', active_matches: 0 },
      players: bracketDetail.players.slice(0, 3),
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(oddSetup)
    vi.mocked(api.setTournamentPlayers).mockResolvedValueOnce({ ...oddSetup, players: bracketDetail.players })
    const unmounted = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/even number of players/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Edit players/i }))
    await user.type(screen.getByLabelText(/Filter club players/i), 'Marco')
    await user.click(screen.getByRole('button', { name: /Save roster/i }))
    await waitFor(() => expect(api.setTournamentPlayers).toHaveBeenCalled())

    await user.click(screen.getByRole('button', { name: /Cancel tournament/i }))
    await user.click(screen.getByRole('button', { name: /Keep/i }))
    await user.click(screen.getByRole('button', { name: /Cancel tournament/i }))
    expect(screen.getByRole('button', { name: /Confirm cancel/i })).toHaveClass('btn-primary-danger')
    await user.click(screen.getByRole('button', { name: /Confirm cancel/i }))
    await waitFor(() => expect(api.cancelTournament).toHaveBeenCalledWith('t-bracket', 'rally-point-gensan'))
    unmounted.unmount()

    // 2) Live random queue admin controls: late player add, court assign, cancel queue match, finish tournament
    const liveQueue: TournamentDetail = { ...queueDetail, can_manage: true, can_score: true }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(liveQueue)
    vi.mocked(api.setTournamentPlayers).mockResolvedValueOnce(liveQueue)
    vi.mocked(api.assignTournamentMatchCourt).mockResolvedValueOnce(liveQueue)
    vi.mocked(api.cancelTournamentQueueMatch).mockResolvedValueOnce(liveQueue)
    const liveQueueView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-queue']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('link', { name: /TV view/i })).toHaveAttribute(
      'href',
      '/board/tv/rally-point-gensan?view=tournament&tournament=t-queue',
    )
    await user.selectOptions(screen.getByLabelText(/Add player to queue/i), 'mem-5')
    await user.click(screen.getByRole('button', { name: /^Add$/i }))
    await waitFor(() => expect(api.setTournamentPlayers).toHaveBeenCalledWith(
      't-queue',
      ['mem-1', 'mem-2', 'mem-3', 'mem-4', 'mem-5'],
      'rally-point-gensan',
    ))
    await user.selectOptions(screen.getByLabelText(/Court for Game 1/i), 'c-1')
    await waitFor(() => expect(api.assignTournamentMatchCourt).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: /Cancel game/i }))
    await waitFor(() => expect(api.cancelTournamentQueueMatch).toHaveBeenCalledWith('t-queue', 'tm-q1', 'rally-point-gensan'))
    await user.click(screen.getByRole('button', { name: /Finish tournament/i }))
    await waitFor(() => expect(api.completeTournament).toHaveBeenCalledWith('t-queue', 'rally-point-gensan'))
    liveQueueView.unmount()

    // 3) CreateTournamentModal format switches, validation error, and ScoreTournamentMatchModal validation
    vi.mocked(api.listClubTournaments).mockResolvedValue([])
    const modalView = render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/No tournaments yet/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /New tournament/i }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /Create tournament/i }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Enter a tournament title/i)

    await user.click(within(dialog).getByRole('button', { name: /Random queue mixer/i }))
    await user.click(within(dialog).getByRole('button', { name: /Singles \(1v1\)/i }))
    await user.click(within(dialog).getByRole('button', { name: /Pick 8/i }))
    await user.click(within(dialog).getByRole('button', { name: /Clear/i }))
    await user.type(within(dialog).getByLabelText(/Search club players/i), 'Kyla')
    await user.click(within(dialog).getByRole('checkbox', { name: /Kyla Tan/i }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Count matches toward/i }))
    await user.click(within(dialog).getByRole('button', { name: /Close new tournament form/i }))
    modalView.unmount()

    // 4) Member & Staff list + view-only staff notice + score validation + unavailable public club
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }
    vi.mocked(api.listClubTournaments).mockResolvedValue([bracketSummary])
    const staffListView = render(
      <MemoryRouter initialEntries={['/staff/tournaments']}>
        <Routes>
          <Route path="/staff/tournaments" element={<StaffTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Sunday Bracket')).toBeInTheDocument()
    staffListView.unmount()

    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...bracketDetail, can_score: false, can_manage: false })
    const staffViewOnly = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/View only\./i)).toBeInTheDocument()
    staffViewOnly.unmount()

    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...queueDetail, can_score: true, can_manage: false })
    const scoreErrView = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-queue']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Score match/i }))
    const sDialog = await screen.findByRole('dialog')
    await user.type(within(sDialog).getByLabelText(/Team A score/i), '5')
    await user.click(within(sDialog).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))
    expect(await within(sDialog).findByRole('alert')).toHaveTextContent(/both teams/i)
    await user.type(within(sDialog).getByLabelText(/Team B score/i), '11')
    await user.click(within(sDialog).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))
    expect(await within(sDialog).findByRole('alert')).toHaveTextContent(/higher than the losing team/i)
    await user.click(within(sDialog).getByRole('button', { name: /Close score dialog/i }))
    scoreErrView.unmount()

    vi.mocked(api.publicClub).mockResolvedValueOnce(null)
    const missingClubView = render(
      <MemoryRouter initialEntries={['/clubs/unknown-club/tournaments']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments" element={<PublicClubTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Tournaments not available/i)).toBeInTheDocument()
    missingClubView.unmount()

    auth.user = { id: 'u-member', email: 'member@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'member' }
    vi.mocked(api.listClubTournaments).mockRejectedValueOnce(new Error('Network down'))
    const memberRetryView = render(
      <MemoryRouter initialEntries={['/member/tournaments']}>
        <Routes>
          <Route path="/member/tournaments" element={<MemberTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down')
    await user.click(screen.getByRole('button', { name: /Try again/i }))
    expect(await screen.findByText('Sunday Bracket')).toBeInTheDocument()
    memberRetryView.unmount()
  })

  it('covers dark TV queue view, completed Team B win display, setup draw empty state, and CreateTournamentModal options', async () => {
    const user = userEvent.setup()

    // 1) Dark TV view on completed/live queue with completed game won by Team B and no-active case
    const completedQueueDetail: TournamentDetail = {
      ...queueDetail,
      tournament: { ...queueDetail.tournament, status: 'completed', champion_label: 'Jonah Cruz', active_matches: 0, completed_matches: 1 },
      matches: [
        {
          ...queueDetail.matches[0],
          id: 'tm-q-done',
          status: 'completed',
          winner_side: 'b',
          score_a: 8,
          score_b: 11,
          completed_at: '2026-11-26T02:00:00Z',
        },
      ],
      standings: [
        {
          rank: 1,
          member_id: 'mem-2',
          full_name: 'Jonah Cruz',
          nickname: 'JC',
          photo_url: null,
          points: 3,
          wins: 1,
          losses: 0,
          games_played: 1,
          win_pct: 100,
          score_diff: 3,
          streak: 2,
        },
      ],
    }
    vi.mocked(api.listPublicClubTournaments).mockResolvedValueOnce([completedQueueDetail.tournament, bracketSummary])
    vi.mocked(api.publicTournament).mockResolvedValueOnce(completedQueueDetail)
    const tvDark = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=tournament']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<TvBoard />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Completed games \(1\)/i)).toBeInTheDocument()
    expect(screen.getByText(/Champion/i)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Standings/i }))
    expect(screen.getByText('2 wins in a row')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Players/i }))
    expect(screen.getByText(/Participating players/i)).toBeInTheDocument()
    tvDark.unmount()

    // 2) Dark TV error + retry & empty tournament list
    vi.mocked(api.listPublicClubTournaments).mockRejectedValueOnce(new Error('TV offline'))
    vi.mocked(api.listPublicClubTournaments).mockResolvedValueOnce([])
    const tvRetry = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=tournament']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<TvBoard />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('TV offline')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Try again/i }))
    expect(await screen.findByText(/No live tournament on this board yet/i)).toBeInTheDocument()
    tvRetry.unmount()

    // 3) CreateTournamentModal with notes, venue selector, empty search, and submission error
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }
    vi.mocked(api.createTournament).mockRejectedValueOnce(new Error('Server busy'))
    const createErrView = render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /New tournament/i }))
    const dlg = await screen.findByRole('dialog')
    await user.type(within(dlg).getByLabelText(/Tournament title/i), 'Club Classic')
    await user.selectOptions(within(dlg).getByLabelText(/Location/i), 'v-1')
    // Admins are told the notes are public before they write them.
    expect(within(dlg).getByLabelText(/Notes/i)).toHaveAccessibleDescription(
      'Everyone can see this on the public tournament page, so leave out anything private.',
    )
    await user.type(within(dlg).getByLabelText(/Notes/i), 'Win by 2')
    await user.click(within(dlg).getByRole('button', { name: /Create tournament/i }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Server busy')
    await user.click(within(dlg).getByRole('button', { name: /Close new tournament form/i }))
    createErrView.unmount()

    // 4) Staff scoring Team B won without score + draw error handling + empty setup bracket
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }
    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...queueDetail, can_score: true, can_manage: false })
    vi.mocked(api.drawTournamentQueueMatch).mockRejectedValueOnce(new Error('All players busy'))
    const staffTeamB = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-queue']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.selectOptions(await screen.findByLabelText(/Court \(optional\)/i), 'c-1')
    await user.click(screen.getByRole('button', { name: /Draw next random match/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('All players busy')
    await user.click(screen.getByRole('button', { name: /Score match/i }))
    const sd = await screen.findByRole('dialog')
    await user.click(within(sd).getByRole('button', { name: /Kyla Tan \/ Marco Reyes won/i }))
    await waitFor(() => expect(api.scoreTournamentMatch).toHaveBeenCalledWith({
      tournament_id: 't-queue',
      match_id: 'tm-q1',
      winner_side: 'b',
      score_a: null,
      score_b: null,
      court_id: 'c-1',
    }, 'rally-point-gensan'))
    staffTeamB.unmount()

    // 5) Public empty/error states, BYE bracket card, null detail, Score modal out-of-range + submit error, Create modal switches
    vi.mocked(api.listPublicClubTournaments).mockRejectedValueOnce(new Error('Feed unavailable'))
    vi.mocked(api.listPublicClubTournaments).mockResolvedValueOnce([])
    const pubErr = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments" element={<PublicClubTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Feed unavailable')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Try again/i }))
    expect(await screen.findByText(/No tournaments listed yet/i)).toBeInTheDocument()
    pubErr.unmount()

    vi.mocked(api.publicTournament).mockResolvedValueOnce(null)
    const missingDetail = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-missing']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Tournament not found/i)).toBeInTheDocument()
    missingDetail.unmount()

    const byeBracketDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, status: 'setup', venue_name: null, notes: null },
      players: [{ member_id: 'mem-1', full_name: 'Mia Member', nickname: 'Mimi', photo_url: null }],
      matches: [
        {
          ...bracketDetail.matches[0],
          status: 'bye',
          winner_side: 'a',
          court_id: null,
          court_name: null,
          team_b_id: null,
          team_b_name: null,
          team_b_seed: null,
          team_b_players: [],
        },
      ],
      standings: [],
      scorers: [{ user_id: 'u-staff', full_name: 'Sam Staff', email: 'staff@brinely.info', is_club_scorer: true, can_score: true }],
      can_score: false,
      can_manage: false,
    }
    vi.mocked(api.publicTournament).mockResolvedValueOnce(byeBracketDetail)
    const byeView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Auto advance/i)).toBeInTheDocument()
    expect(screen.getByText(/BYE \(advances\)/i)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Standings/i }))
    expect(screen.getByText(/No players in this tournament yet/i)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Players/i }))
    expect(screen.getByText('Mimi')).toBeInTheDocument()
    byeView.unmount()

    // Admin setup error + club-wide scorer pill + toggles in CreateTournamentModal
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }
    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...byeBracketDetail, can_manage: true })
    vi.mocked(api.startTournament).mockRejectedValueOnce(new Error('Need more players'))
    const adminErr = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Club-wide scorer')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Start tournament/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Need more players')
    adminErr.unmount()

    vi.mocked(api.memberRoster).mockRejectedValueOnce(new Error('Roster failed'))
    const rosterFail = render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /New tournament/i }))
    const fd = await screen.findByRole('dialog')
    expect(await within(fd).findByRole('alert')).toHaveTextContent('Roster failed')
    await user.click(within(fd).getByRole('button', { name: /Random queue mixer/i }))
    await user.click(within(fd).getByRole('button', { name: /Single-elimination bracket/i }))
    await user.click(within(fd).getByRole('button', { name: /Singles \(1v1\)/i }))
    await user.click(within(fd).getByRole('button', { name: /Doubles \(2v2\)/i }))
    await user.keyboard('{Escape}')
    rosterFail.unmount()

    // Score modal range validation (score > 99) and rejected submit
    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...queueDetail, can_score: true })
    vi.mocked(api.scoreTournamentMatch).mockRejectedValueOnce(new Error('Score failed'))
    const scoreFailView = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-queue']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Score match/i }))
    const sf = await screen.findByRole('dialog')
    await user.type(within(sf).getByLabelText(/Team A score/i), '120')
    await user.type(within(sf).getByLabelText(/Team B score/i), '10')
    await user.click(within(sf).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))
    expect(await within(sf).findByRole('alert')).toHaveTextContent(/0 and 99/i)
    await user.clear(within(sf).getByLabelText(/Team A score/i))
    await user.clear(within(sf).getByLabelText(/Team B score/i))
    await user.click(within(sf).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))
    expect(await within(sf).findByRole('alert')).toHaveTextContent('Score failed')
    await user.click(within(sf).getByRole('button', { name: /Close score dialog/i }))
    scoreFailView.unmount()

    // 6) PublicTournamentDetailPage error + retry, negative diff/streak display, and scorer removal error
    vi.mocked(api.publicTournament).mockRejectedValueOnce(new Error('Tournament feed error'))
    vi.mocked(api.publicTournament).mockResolvedValueOnce({
      ...bracketDetail,
      can_score: false,
      can_manage: false,
      standings: [
        {
          rank: 1,
          member_id: 'mem-1',
          full_name: 'Mia Member',
          nickname: null,
          photo_url: null,
          points: 2,
          wins: 0,
          losses: 2,
          games_played: 2,
          win_pct: 0,
          score_diff: -4,
          streak: -2,
        },
      ],
    })
    const pubDetailErr = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Tournament feed error')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Try again/i }))
    await user.click(await screen.findByRole('tab', { name: /Standings/i }))
    expect(screen.getByText('2 losses in a row')).toBeInTheDocument()
    expect(screen.getByText('-4')).toBeInTheDocument()
    pubDetailErr.unmount()

    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }
    vi.mocked(api.clubTournament).mockResolvedValueOnce({
      ...bracketDetail,
      can_manage: true,
      scorers: [{ user_id: 'u-staff', full_name: 'Sam Staff', email: 'staff@brinely.info', is_club_scorer: false, can_score: true }],
    })
    vi.mocked(api.setTournamentScorer).mockRejectedValueOnce(new Error('Permission update failed'))
    const removeScorerView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Can score — remove/i }))
    expect(await screen.findByText('Permission update failed')).toBeInTheDocument()
    removeScorerView.unmount()
  })

  it('covers error fallbacks, setup singles/queue hints, roster checkbox toggles, null club detail, and member empty list', async () => {
    const user = userEvent.setup()

    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    const singlesSetup: TournamentDetail = {
      ...bracketDetail,
      tournament: {
        ...bracketSummary,
        title: 'Singles Open',
        format: 'single_elimination',
        team_size: 1,
        status: 'setup',
        venue_id: 'v-other',
        active_matches: 0,
      },
      players: bracketDetail.players.slice(0, 2),
      scorers: [],
    }
    vi.mocked(api.clubTournament).mockRejectedValueOnce({ message: 'Plain object error' })
    vi.mocked(api.clubTournament).mockRejectedValueOnce(null)
    vi.mocked(api.clubTournament).mockResolvedValueOnce(singlesSetup)

    const singlesView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-singles']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Plain object error')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Try again/i }))
    expect(await screen.findByText('Could not load tournament.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Try again/i }))

    expect(await screen.findByText(/2 players ready for randomized seeding\./i)).toBeInTheDocument()
    expect(screen.getByText(/No active staff accounts in this club yet\./i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Edit players/i }))
    await user.click(screen.getByRole('checkbox', { name: /Mia Member/i }))
    await user.click(screen.getByRole('checkbox', { name: /Kyla Tan/i }))
    expect(screen.getByText('Select players (2)')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Close$/i }))
    singlesView.unmount()

    const queueSetup: TournamentDetail = {
      ...queueDetail,
      tournament: {
        ...queueDetail.tournament,
        status: 'setup',
        venue_id: null,
        active_matches: 0,
      },
      can_manage: true,
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(queueSetup)
    const queueSetupView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-queue-setup']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/4 players ready to rotate\./i)).toBeInTheDocument()
    queueSetupView.unmount()

    vi.mocked(api.publicClub).mockResolvedValueOnce(null)
    const nullClubDetailView = render(
      <MemoryRouter initialEntries={['/clubs/unknown-club/tournaments/t-1']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Tournament' })).toBeInTheDocument()
    expect(screen.getByText(/Tournament not found/i)).toBeInTheDocument()
    nullClubDetailView.unmount()

    auth.user = { id: 'u-member', email: 'member@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }
    auth.activeClub = null
    vi.mocked(api.listClubTournaments).mockResolvedValueOnce([])
    const memberEmptyView = render(
      <MemoryRouter initialEntries={['/member/tournaments']}>
        <Routes>
          <Route path="/member/tournaments" element={<MemberTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Club tournaments')).toBeInTheDocument()
    expect(screen.getByText(/Brackets and queue mixers created by your club appear here\./i)).toBeInTheDocument()
    memberEmptyView.unmount()
  })
})

describe('PublicTournamentsPage (all clubs)', () => {
  const gensanLive = { ...bracketSummary, id: 't-live', title: 'Sunday Bracket', status: 'live' as const,
    club: { slug: 'rally-point-gensan', name: 'Rally Point Gensan', city: 'General Santos' } }
  const otherFinished = { ...bracketSummary, id: 't-done', club_id: 'club-two', title: 'Second Club Cup', status: 'completed' as const,
    champion_label: 'Kyla Tan / Marco Reyes', club: { slug: 'second-club', name: 'Second Club', city: null } }

  it('lists tournaments from every club, each naming its club and linking to the bracket at that club', async () => {
    vi.mocked(api.listPublicTournaments).mockResolvedValue([gensanLive, otherFinished])
    render(
      <MemoryRouter initialEntries={['/tournaments']}>
        <Routes>
          <Route path="/tournaments" element={<PublicTournamentsPage />} />
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { level: 1, name: 'Tournaments' })).toBeInTheDocument()
    const live = screen.getByRole('region', { name: 'Live now' })
    expect(within(live).getByText('Sunday Bracket')).toBeInTheDocument()
    expect(within(live).getByText('Rally Point Gensan')).toBeInTheDocument()
    expect(within(live).getByText(/General Santos/)).toBeInTheDocument()
    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(within(finished).getByText('Second Club')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Coming up' })).not.toBeInTheDocument()
    expect(api.listPublicTournaments).toHaveBeenCalledWith(null, 60)

    await userEvent.setup().click(within(finished).getByRole('link', { name: /Second Club Cup/ }))
    expect(await screen.findByTestId('where')).toHaveTextContent('/clubs/second-club/tournaments/t-done')
  })

  it('filters by status and explains an empty result', async () => {
    const user = userEvent.setup()
    vi.mocked(api.listPublicTournaments).mockResolvedValue([gensanLive, otherFinished])
    render(<MemoryRouter><PublicTournamentsPage /></MemoryRouter>)

    const all = await screen.findByRole('button', { name: 'All' })
    expect(all).toHaveAttribute('aria-pressed', 'true')
    vi.mocked(api.listPublicTournaments).mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: 'Coming up' }))
    expect(api.listPublicTournaments).toHaveBeenLastCalledWith('setup', 60)
    expect(screen.getByRole('button', { name: 'Coming up' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText('No tournament is coming up yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See all clubs' })).toHaveAttribute('href', '/clubs')
  })

  it('shows a retry when the list cannot load', async () => {
    vi.mocked(api.listPublicTournaments).mockRejectedValueOnce(new Error('Network down')).mockResolvedValue([gensanLive])
    render(<MemoryRouter><PublicTournamentsPage /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Sunday Bracket')).toBeInTheDocument()
  })
})

describe('tournament result corrections and court choices', () => {
  const finishedBracket: TournamentDetail = {
    ...bracketDetail,
    tournament: { ...bracketSummary, status: 'completed', counts_for_leaderboard: false, champion_label: 'Mia Member / Jonah Cruz' },
    matches: [{
      ...bracketDetail.matches[0],
      status: 'completed',
      winner_side: 'a',
      score_a: 11,
      score_b: 7,
      completed_at: '2026-11-26T02:00:00Z',
    }],
  }

  function renderStaffDetail() {
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }
    render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
  }

  it('lets a scorer undo a finished result after confirming', async () => {
    const user = userEvent.setup()
    vi.mocked(api.clubTournament).mockResolvedValue(finishedBracket)
    vi.mocked(api.undoTournamentMatch).mockResolvedValue(bracketDetail)
    renderStaffDetail()

    await user.click(await screen.findByRole('button', { name: 'Undo result' }))
    expect(screen.getByText(/Undo this result\?/)).toBeInTheDocument()
    expect(api.undoTournamentMatch).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Yes, undo it' }))

    await waitFor(() => expect(api.undoTournamentMatch).toHaveBeenCalledWith('t-bracket', 'tm-finals', undefined, 'rally-point-gensan'))
    expect(await screen.findByText('Result undone. The match can be scored again.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Score match/i })).toBeInTheDocument()
  })

  it('shows why an undo was refused, and Keep result leaves it alone', async () => {
    const user = userEvent.setup()
    vi.mocked(api.clubTournament).mockResolvedValue(finishedBracket)
    vi.mocked(api.undoTournamentMatch).mockRejectedValue({ message: 'Cannot void a bracket match after the next round has been played' })
    renderStaffDetail()

    await user.click(await screen.findByRole('button', { name: 'Undo result' }))
    await user.click(screen.getByRole('button', { name: 'Yes, undo it' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot void a bracket match after the next round has been played')

    await user.click(screen.getByRole('button', { name: 'Keep result' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo result' })).toBeInTheDocument()
  })

  it('marks out-of-service courts and shows a refused court change', async () => {
    const user = userEvent.setup()
    vi.mocked(api.clubTournament).mockResolvedValue(bracketDetail)
    vi.mocked(api.listCourts).mockResolvedValue([
      ...courts,
      { id: 'c-2', venue_id: 'v-1', name: 'Court B', status: 'available', hourly_rate: 500 },
      { id: 'c-3', venue_id: 'v-1', name: 'Court C', status: 'maintenance', hourly_rate: 500 },
    ])
    vi.mocked(api.assignTournamentMatchCourt).mockRejectedValue({ message: 'That court already has a match on it' })
    renderStaffDetail()

    const select = await screen.findByLabelText('Court for Finals')
    expect(within(select).getByRole('option', { name: 'Court C (out of service)' })).toBeDisabled()
    await user.selectOptions(select, 'c-2')
    await waitFor(() => expect(api.assignTournamentMatchCourt).toHaveBeenCalledWith('t-bracket', 'tm-finals', 'c-2', 'rally-point-gensan'))
    expect(await screen.findByRole('alert')).toHaveTextContent('That court already has a match on it')
  })

  it('never offers Undo result to visitors', async () => {
    vi.mocked(api.publicTournament).mockResolvedValue({ ...finishedBracket, can_score: false, can_manage: false })
    render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Finals' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo result' })).not.toBeInTheDocument()
  })
})

describe('Multi-division events, 7 tournament formats, Best-of-3, and live controls', () => {
  const eventDiv1: TournamentSummary = {
    ...bracketSummary,
    id: 't-div-1',
    event_id: 'ev-open',
    division_label: "Men's Doubles",
    division_order: 1,
    title: "Gensan Open — Men's Doubles",
    format: 'pools_knockout',
    match_format: 'best_of_3',
    pool_count: 2,
    qualifiers_per_pool: 2,
    has_third_place: true,
  }
  const eventDiv2: TournamentSummary = {
    ...bracketSummary,
    id: 't-div-2',
    event_id: 'ev-open',
    division_label: 'Mixed Doubles',
    division_order: 2,
    title: 'Gensan Open — Mixed Doubles',
    format: 'swiss',
    swiss_rounds: 3,
  }
  const sampleEvent: TournamentEventDetail = {
    club: publicClub,
    event: {
      id: 'ev-open',
      club_id: 'club-gensan',
      venue_id: 'v-1',
      venue_name: 'Main Hall',
      title: 'Gensan Open',
      scheduled_at: '2026-12-20T01:00:00Z',
      notes: 'Bring hydration',
      status: 'live',
      created_at: '2026-12-17T00:00:00Z',
      division_count: 2,
      total_players: 8,
      divisions: [eventDiv1, eventDiv2],
    },
    divisions: [eventDiv1, eventDiv2],
    can_manage: true,
  }

  it('creates a multi-division event, switches divisions, and adds a division', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    vi.mocked(api.listClubTournaments).mockResolvedValue([eventDiv1, eventDiv2])
    vi.mocked(api.listClubTournamentEvents).mockResolvedValue([sampleEvent.event])
    vi.mocked(api.createTournamentEvent).mockResolvedValue(sampleEvent)
    vi.mocked(api.clubTournamentEvent).mockResolvedValue(sampleEvent)
    vi.mocked(api.clubTournament).mockImplementation(async (id: string) =>
      id === 't-div-2'
        ? { ...bracketDetail, tournament: eventDiv2 }
        : { ...bracketDetail, tournament: eventDiv1 },
    )
    const addedDiv: TournamentSummary = {
      ...bracketSummary,
      id: 't-div-3',
      event_id: 'ev-open',
      division_label: 'Women Open',
      division_order: 3,
      format: 'round_robin',
      team_size: 1,
    }
    vi.mocked(api.addEventDivision).mockResolvedValue({ ...bracketDetail, tournament: addedDiv })

    render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
          <Route path="/admin/events/:eventId" element={<AdminTournamentEventDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Gensan Open')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /New tournament/i }))
    const dlg = await screen.findByRole('dialog')
    await user.click(within(dlg).getByRole('button', { name: /Multi-division event/i }))
    await user.type(within(dlg).getByLabelText(/Event title/i), 'Holiday Classic')
    await user.click(within(dlg).getByRole('button', { name: /Create event/i }))

    await waitFor(() => expect(api.createTournamentEvent).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Holiday Classic',
      divisions: expect.arrayContaining([
        expect.objectContaining({ division_label: "Men's Doubles" }),
        expect.objectContaining({ division_label: 'Mixed Doubles' }),
      ]),
    }), 'rally-point-gensan'))

    expect(await screen.findByRole('tab', { name: /Men's Doubles/i })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: /Mixed Doubles/i }))
    await waitFor(() => expect(api.clubTournament).toHaveBeenCalledWith('t-div-2'))

    await user.click(screen.getByRole('button', { name: /Add division/i }))
    await user.type(screen.getByLabelText(/Division name/i), 'Women Open')
    await user.selectOptions(screen.getByLabelText(/^Format$/i), 'round_robin')
    await user.click(screen.getByRole('button', { name: /Save division/i }))
    await waitFor(() => expect(api.addEventDivision).toHaveBeenCalledWith(expect.objectContaining({
      event_id: 'ev-open',
      division_label: 'Women Open',
      format: 'round_robin',
    }), 'rally-point-gensan'))
  })

  it('renders Pools -> Knockout, Double Elimination, Swiss, Round Robin, KOTC, and public event view', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    const poolsReadyDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: eventDiv1,
      pool_standings: [
        {
          pool_label: 'A',
          standings: [{
            rank: 1,
            team_id: 'team-1',
            seed: 1,
            name: 'Mia Member / Jonah Cruz',
            pool_label: 'A',
            is_withdrawn: false,
            wins: 1,
            losses: 0,
            byes: 0,
            games_played: 1,
            win_pct: 100,
            points_for: 22,
            points_against: 14,
            score_diff: 8,
            points: 3,
            players: [],
          }],
        },
      ],
      matches: [{
        ...bracketDetail.matches[0],
        id: 'pm-1',
        stage: 'pool',
        pool_label: 'A',
        round_label: 'Pool A · Round 1',
        status: 'completed',
        winner_side: 'a',
        score_a: 2,
        score_b: 0,
        set_scores: [{ a: 11, b: 6 }, { a: 11, b: 8 }],
      }],
    }

    vi.mocked(api.clubTournament).mockResolvedValueOnce(poolsReadyDetail)
    const poolsView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-div-1']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Pool A')).toBeInTheDocument()
    expect(screen.getByText('Qualifies')).toBeInTheDocument()
    expect(screen.getByText('Set 1: 11–6')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Advance to knockout/i }))
    await waitFor(() => expect(api.advancePoolsToKnockout).toHaveBeenCalledWith('t-div-1', 'rally-point-gensan'))
    poolsView.unmount()

    const doubleElimDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, id: 't-de', format: 'double_elimination' },
      matches: [
        { ...bracketDetail.matches[0], id: 'de-w1', stage: 'winners', round_label: 'Winners Finals' },
        { ...bracketDetail.matches[0], id: 'de-l1', stage: 'losers', round_label: 'Losers Finals' },
        { ...bracketDetail.matches[0], id: 'de-gf', stage: 'grand_finals', round_label: 'Grand Finals' },
        { ...bracketDetail.matches[0], id: 'de-gfr', stage: 'grand_finals_reset', round_label: 'Grand Finals Reset', status: 'pending', team_a_players: [], team_b_players: [], team_a_id: null, team_b_id: null },
      ],
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(doubleElimDetail)
    const deView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-de']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Winners bracket' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Losers bracket' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Grand Finals' })).toBeInTheDocument()
    expect(screen.getByText(/Played only if the Losers bracket winner/i)).toBeInTheDocument()
    deView.unmount()

    const swissDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: eventDiv2,
      matches: [{
        ...bracketDetail.matches[0],
        id: 'sw-1',
        stage: 'swiss',
        round_number: 1,
        round_label: 'Round 1',
        status: 'completed',
        winner_side: 'a',
        score_a: 11,
        score_b: 5,
      }],
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(swissDetail)
    const swissView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-div-2']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Round 1 of 3')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Draw next Swiss round/i }))
    await waitFor(() => expect(api.generateNextSwissRound).toHaveBeenCalledWith('t-div-2', 'rally-point-gensan'))
    swissView.unmount()

    const rrDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, id: 't-rr', format: 'round_robin' },
      matches: [{ ...bracketDetail.matches[0], id: 'rr-1', stage: 'round_robin', round_number: 1, round_label: 'Round 1' }],
      team_standings: [{
        rank: 1,
        team_id: 'team-1',
        seed: 1,
        name: 'Mia Member / Jonah Cruz',
        is_withdrawn: false,
        wins: 2,
        losses: 0,
        byes: 0,
        games_played: 2,
        win_pct: 100,
        points_for: 22,
        points_against: 12,
        score_diff: 10,
        points: 6,
        players: [],
      }],
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(rrDetail)
    const rrView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-rr']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Round 1' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Standings/i }))
    expect(await screen.findByRole('columnheader', { name: 'Ratio' })).toBeInTheDocument()
    expect(screen.getByText('+10')).toBeInTheDocument()
    expect(screen.getByText('22')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('1.83')).toBeInTheDocument()
    rrView.unmount()

    const kotcDetail: TournamentDetail = {
      ...queueDetail,
      tournament: { ...queueDetail.tournament, id: 't-kotc', format: 'king_of_the_court', kotc_win_streak_cap: 3 },
      matches: [{
        ...queueDetail.matches[0],
        id: 'kotc-1',
        stage: 'kotc',
        match_meta: { king_streak: 2 },
      }],
    }
    vi.mocked(api.listPublicClubTournaments).mockResolvedValueOnce([kotcDetail.tournament])
    vi.mocked(api.publicTournament).mockResolvedValueOnce(kotcDetail)
    const kotcTvView = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=tournament']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<TvBoard />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Defending King \(2 wins\)/i)).toBeInTheDocument()
    kotcTvView.unmount()

    vi.mocked(api.publicTournamentEvent).mockResolvedValueOnce(sampleEvent)
    vi.mocked(api.publicTournament).mockResolvedValueOnce({ ...poolsReadyDetail, can_score: false, can_manage: false })
    const pubEvView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/events/ev-open']}>
        <Routes>
          <Route path="/clubs/:slug/events/:eventId" element={<PublicTournamentEventDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Gensan Open' })).toBeInTheDocument()
    expect(await screen.findByText('Pool A')).toBeInTheDocument()
    pubEvView.unmount()
  })

  it('validates and submits Best-of-3 sets and walkover matches in ScoreTournamentMatchModal', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }

    const bo3Detail: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, match_format: 'best_of_3' },
      can_score: true,
    }
    vi.mocked(api.clubTournament).mockResolvedValue(bo3Detail)
    vi.mocked(api.scoreTournamentMatch).mockResolvedValueOnce(bo3Detail)

    render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Score match/i }))
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText(/Set 1 Team A/i), '11')
    await user.type(within(dialog).getByLabelText(/Set 1 Team B/i), '8')
    await user.type(within(dialog).getByLabelText(/Set 2 Team A/i), '9')
    await user.type(within(dialog).getByLabelText(/Set 2 Team B/i), '11')
    await user.click(within(dialog).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Set 3/i)

    await user.type(within(dialog).getByLabelText(/Set 3 Team A/i), '11')
    await user.type(within(dialog).getByLabelText(/Set 3 Team B/i), '6')
    await user.click(within(dialog).getByRole('button', { name: /Mia Member \/ Jonah Cruz won/i }))

    await waitFor(() => expect(api.scoreTournamentMatch).toHaveBeenCalledWith({
      tournament_id: 't-bracket',
      match_id: 'tm-finals',
      winner_side: 'a',
      score_a: 2,
      score_b: 1,
      set_scores: [{ a: 11, b: 8 }, { a: 9, b: 11 }, { a: 11, b: 6 }],
      court_id: 'c-1',
    }, 'rally-point-gensan'))

    // Walkover submission
    await user.click(await screen.findByRole('button', { name: /Score match/i }))
    const woDialog = await screen.findByRole('dialog')
    await user.click(within(woDialog).getByLabelText(/Record as walkover/i))
    await user.click(within(woDialog).getByRole('button', { name: /Kyla Tan \/ Marco Reyes won/i }))

    await waitFor(() => expect(api.scoreTournamentMatch).toHaveBeenCalledWith({
      tournament_id: 't-bracket',
      match_id: 'tm-finals',
      winner_side: 'b',
      score_a: null,
      score_b: null,
      set_scores: null,
      court_id: 'c-1',
      is_walkover: true,
    }, 'rally-point-gensan'))
  })

  it('supports setup guests, fixed teams, seed reordering, and live adjustments', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    const setupWithEntries: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketSummary, status: 'setup', team_mode: 'fixed', active_matches: 0 },
      entries: [
        { entry_id: 'en-1', member_id: 'mem-1', is_guest: false, is_active: true, full_name: 'Mia Member' },
        { entry_id: 'en-2', member_id: 'mem-2', is_guest: false, is_active: true, full_name: 'Jonah Cruz' },
        { entry_id: 'en-3', member_id: 'mem-3', is_guest: false, is_active: true, full_name: 'Kyla Tan' },
        { entry_id: 'en-4', member_id: 'mem-4', is_guest: false, is_active: true, full_name: 'Marco Reyes' },
        { entry_id: 'en-5', member_id: null, guest_name: 'Walkin Willie', is_guest: true, is_active: true, full_name: 'Walkin Willie' },
        { entry_id: 'en-6', member_id: 'mem-5', is_guest: false, is_active: true, full_name: 'Paolo Lim' },
      ],
      teams: [
        {
          id: 'team-1',
          seed: 1,
          name: 'Team Alpha',
          entry_ids: ['en-1', 'en-2'],
          players: [
            { member_id: 'mem-1', entry_id: 'en-1', full_name: 'Mia Member', nickname: null, photo_url: null },
            { member_id: 'mem-2', entry_id: 'en-2', full_name: 'Jonah Cruz', nickname: null, photo_url: null },
          ],
        },
        {
          id: 'team-2',
          seed: 2,
          name: 'Team Beta',
          entry_ids: ['en-3', 'en-4'],
          players: [
            { member_id: 'mem-3', entry_id: 'en-3', full_name: 'Kyla Tan', nickname: null, photo_url: null },
            { member_id: 'mem-4', entry_id: 'en-4', full_name: 'Marco Reyes', nickname: null, photo_url: null },
          ],
        },
      ],
    }

    vi.mocked(api.clubTournament).mockResolvedValueOnce(setupWithEntries)
    const setupView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.type(await screen.findByLabelText(/Walk-in guest name/i), 'Guest Gina')
    await user.click(screen.getByRole('button', { name: /Add guest/i }))
    await waitFor(() => expect(api.addTournamentGuest).toHaveBeenCalledWith('t-bracket', 'Guest Gina', 'rally-point-gensan'))
    setupView.unmount()

    vi.mocked(api.clubTournament).mockResolvedValueOnce(setupWithEntries)
    const teamSeedView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.selectOptions(await screen.findByLabelText('Team player 1'), 'en-5')
    await user.selectOptions(screen.getByLabelText('Team player 2'), 'en-6')
    await user.type(screen.getByLabelText(/Team name \(optional\)/i), 'Wildcards')
    await user.click(screen.getByRole('button', { name: /^Add team$/i }))
    await waitFor(() => expect(api.upsertTournamentTeam).toHaveBeenCalledWith({
      tournament_id: 't-bracket',
      entry_1_id: 'en-5',
      entry_2_id: 'en-6',
      team_name: 'Wildcards',
    }, 'rally-point-gensan'))
    teamSeedView.unmount()

    vi.mocked(api.clubTournament).mockResolvedValueOnce(setupWithEntries)
    vi.mocked(api.reorderTournamentSeeds).mockResolvedValueOnce(setupWithEntries)
    const reorderView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: 'Move Team Alpha down' }))
    await waitFor(() => expect(api.reorderTournamentSeeds).toHaveBeenCalledWith('t-bracket', ['team-2', 'team-1'], 'rally-point-gensan'))
    await user.click(screen.getByRole('button', { name: /Shuffle seeds/i }))
    await waitFor(() => expect(api.shuffleTournamentSeeds).toHaveBeenCalledWith('t-bracket', 'rally-point-gensan'))
    reorderView.unmount()

    // Live adjustments: substitute, swap, walkover
    vi.mocked(api.clubTournament).mockResolvedValueOnce({ ...setupWithEntries, tournament: { ...setupWithEntries.tournament, status: 'live' } })
    const liveView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Live adjustments/i }))
    await user.selectOptions(screen.getByLabelText('Replacement club member'), 'mem-5')
    await user.click(screen.getByRole('button', { name: /Substitute player/i }))
    await waitFor(() => expect(api.substituteTournamentPlayer).toHaveBeenCalledWith({
      tournament_id: 't-bracket',
      team_id: 'team-1',
      old_entry_id: 'en-1',
      new_member_id: 'mem-5',
      new_guest_name: null,
    }, 'rally-point-gensan'))

    await user.selectOptions(screen.getByLabelText('First team to swap'), 'team-1')
    await user.selectOptions(screen.getByLabelText('Second team to swap'), 'team-2')
    await user.click(screen.getByRole('button', { name: /Swap teams/i }))
    await waitFor(() => expect(api.swapUnplayedMatchTeams).toHaveBeenCalledWith('t-bracket', 'team-1', 'team-2', 'rally-point-gensan'))

    await user.selectOptions(screen.getByLabelText('Team to withdraw'), 'team-2')
    await user.click(screen.getByRole('button', { name: /Withdraw team \(walkover\)/i }))
    await waitFor(() => expect(api.setTeamWalkover).toHaveBeenCalledWith('t-bracket', 'team-2', 'rally-point-gensan'))
    liveView.unmount()

    // Pause queue player
    vi.mocked(api.clubTournament).mockResolvedValueOnce({
      ...queueDetail,
      can_manage: true,
      entries: [{ entry_id: 'en-q1', member_id: 'mem-1', is_guest: false, is_active: true, full_name: 'Mia Member' }],
    })
    const pauseView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-queue']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Pause or resume players/i }))
    await user.click(screen.getByRole('button', { name: /^Pause$/i }))
    await waitFor(() => expect(api.toggleQueuePlayerActive).toHaveBeenCalledWith('t-queue', 'en-q1', false, 'rally-point-gensan'))
    pauseView.unmount()
  })

  it('shows Sign in to register to visitors, blocks superadmin registration, and hides staff queue publicly', async () => {
    const openSetupDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: {
        ...bracketSummary,
        status: 'setup',
        team_mode: 'fixed',
        registration_open: true,
        max_entries: 8,
        fee_mode: 'per_team',
        entry_fee_php: 600,
        confirmed_slots: 2,
      },
      registrations: [
        {
          id: 'reg-secret',
          club_id: 'club-gensan',
          tournament_id: 't-bracket',
          member_id: 'mem-2',
          member_name: 'Jonah Cruz',
          member_code: 'RP-1002',
          is_free_agent: false,
          status: 'awaiting_confirmation',
          fee_amount: 600,
          payment_reference: 'GCASH-SECRET-999',
          created_at: '2026-12-17T00:00:00Z',
        },
      ],
    }

    vi.mocked(api.publicTournament).mockResolvedValue(openSetupDetail)

    // Visitor
    auth.user = null
    const visitorView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('button', { name: /Sign in to register/i })).toBeInTheDocument()
    expect(screen.getByText(/Platform fee/i)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Player registrations/i })).not.toBeInTheDocument()
    expect(screen.queryByText('GCASH-SECRET-999')).not.toBeInTheDocument()
    visitorView.unmount()

    // Superadmin
    auth.user = { id: 'usr-super', email: 'super@brinely.info', full_name: 'Super Admin', role: 'superadmin', created_at: '2026-01-01' }
    const superView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Platform accounts cannot register as players/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Register for this division/i })).not.toBeInTheDocument()
    superView.unmount()
  })

  it('lets a member register with invite code, pay via GCash/Maya zero-fee drawer, and see My registrations', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'usr-mem', email: 'mia@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }

    const paidSummary: TournamentSummary = {
      ...bracketSummary,
      status: 'setup',
      team_mode: 'fixed',
      registration_open: true,
      max_entries: 8,
      fee_mode: 'per_team',
      entry_fee_php: 600,
      confirmed_slots: 1,
      waitlist_enabled: true,
      allow_free_agents: true,
    }
    const baseOpenDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: paidSummary,
      payment_methods: [
        { id: 'pm-gcash', label: 'GCash', account_name: 'Rally Point Gensan', account_number: '09171234567', qr_url: null },
      ],
    }

    const inviteReg: TournamentRegistration = {
      id: 'reg-1',
      club_id: 'club-gensan',
      tournament_id: 't-bracket',
      member_id: 'mem-1',
      member_name: 'Mia Member',
      member_code: 'RP-1001',
      team_name: 'Smash Duo',
      is_free_agent: false,
      invite_code: 'TM-ABC123',
      status: 'pending_partner',
      fee_amount: 600,
      created_at: '2026-12-17T00:00:00Z',
    }

    const pendingPayReg: TournamentRegistration = {
      ...inviteReg,
      partner_member_id: 'mem-2',
      partner_name: 'Jonah Cruz',
      partner_code: 'RP-1002',
      invite_code: null,
      status: 'pending_payment',
    }

    const awaitingReg: TournamentRegistration = {
      ...pendingPayReg,
      status: 'awaiting_confirmation',
      payment_method_id: 'pm-gcash',
      payment_reference: 'GCASH-887766',
    }

    // 1. Create invite -> displays TM- code
    vi.mocked(api.clubTournament)
      .mockResolvedValueOnce(baseOpenDetail)
      .mockResolvedValueOnce({ ...baseOpenDetail, my_registration: inviteReg })
    vi.mocked(api.registerForTournament).mockResolvedValueOnce({ registration: inviteReg, tournament: paidSummary })

    const detailView = render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Register for this division/i }))
    await user.type(screen.getByLabelText(/Team name \(optional\)/i), 'Smash Duo')
    await user.click(screen.getByRole('button', { name: /^Create team invite$/i }))

    await waitFor(() =>
      expect(api.registerForTournament).toHaveBeenCalledWith({
        tournament_id: 't-bracket',
        mode: 'create_invite',
        partner_member_code: null,
        team_name: 'Smash Duo',
      }, 'rally-point-gensan'),
    )
    expect(await screen.findByText('TM-ABC123')).toBeInTheDocument()
    detailView.unmount()

    // 2. Join invite -> opens GCash payment drawer -> submit reference
    vi.mocked(api.clubTournament)
      .mockResolvedValueOnce(baseOpenDetail)
      .mockResolvedValueOnce({ ...baseOpenDetail, my_registration: pendingPayReg })
      .mockResolvedValueOnce({ ...baseOpenDetail, my_registration: awaitingReg })
    vi.mocked(api.joinTournamentInvite).mockResolvedValueOnce({ registration: pendingPayReg, tournament: paidSummary })
    vi.mocked(api.submitTournamentPayment).mockResolvedValueOnce(awaitingReg)

    const joinPayView = render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Join with invite code/i }))
    await user.type(screen.getByLabelText(/Team invite code/i), 'TM-ABC123')
    await user.click(screen.getByRole('button', { name: /^Join team$/i }))

    await waitFor(() => expect(api.joinTournamentInvite).toHaveBeenCalledWith('TM-ABC123', 'rally-point-gensan'))
    expect(await screen.findByRole('heading', { name: /Submit tournament payment/i })).toBeInTheDocument()
    expect(screen.getByText('09171234567')).toBeInTheDocument()
    expect(screen.getAllByText(/Platform fee/i).length).toBeGreaterThanOrEqual(1)

    await user.type(screen.getByLabelText(/Payment reference number/i), 'GCASH-887766')
    await user.click(screen.getByRole('button', { name: /Submit payment reference/i }))

    await waitFor(() =>
      expect(api.submitTournamentPayment).toHaveBeenCalledWith('reg-1', 'GCASH-887766', 'pm-gcash', 'rally-point-gensan'),
    )
    expect(await screen.findByText(/Payment sent — waiting for club/i)).toBeInTheDocument()
    joinPayView.unmount()

    // 3. My registrations strip on MemberTournamentsPage
    vi.mocked(api.myTournamentRegistrations).mockResolvedValueOnce([
      {
        ...inviteReg,
        club_slug: 'rally-point-gensan',
        club_name: 'Rally Point Gensan',
        tournament_title: 'Sunday Bracket',
        tournament_status: 'setup',
      },
    ])
    vi.mocked(api.listClubTournaments).mockResolvedValueOnce([paidSummary])
    const listView = render(
      <MemoryRouter initialEntries={['/member/tournaments']}>
        <Routes>
          <Route path="/member/tournaments" element={<MemberTournamentsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: /My registrations/i })).toBeInTheDocument()
    expect(screen.getByText(/Code: TM-ABC123/i)).toBeInTheDocument()
    listView.unmount()
  })

  it('supports BR- partner code lookup, free-agent registration, and 2-step withdrawal', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'usr-mem', email: 'mia@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }

    const freeOpenSummary: TournamentSummary = {
      ...bracketSummary,
      status: 'setup',
      team_mode: 'fixed',
      registration_open: true,
      fee_mode: 'free',
      entry_fee_php: 0,
      allow_free_agents: true,
    }
    const baseOpen: TournamentDetail = { ...bracketDetail, tournament: freeOpenSummary }
    const faReg: TournamentRegistration = {
      id: 'reg-fa',
      club_id: 'club-gensan',
      tournament_id: 't-bracket',
      member_id: 'mem-1',
      member_name: 'Mia Member',
      member_code: 'RP-1001',
      is_free_agent: true,
      status: 'pending_partner',
      fee_amount: 0,
      created_at: '2026-12-17T00:00:00Z',
    }
    const cancelledReg: TournamentRegistration = { ...faReg, status: 'cancelled' }

    vi.mocked(api.clubTournament)
      .mockResolvedValueOnce(baseOpen)
      .mockResolvedValueOnce({ ...baseOpen, my_registration: { ...faReg, is_free_agent: false, status: 'confirmed' } })
    vi.mocked(api.registerForTournament)
      .mockResolvedValueOnce({ registration: { ...faReg, is_free_agent: false, status: 'confirmed' }, tournament: freeOpenSummary })
      .mockResolvedValueOnce({ registration: faReg, tournament: freeOpenSummary })
    vi.mocked(api.withdrawTournamentRegistration).mockResolvedValueOnce(cancelledReg)

    // BR- partner code mode
    const codeView = render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Register for this division/i }))
    await user.click(screen.getByRole('button', { name: /Enter partner code/i }))
    await user.type(screen.getByLabelText(/Partner member code/i), 'BR-PARTNER1')
    await user.type(screen.getByLabelText(/Team name \(optional\)/i), 'Code Pair')
    await user.click(screen.getByRole('button', { name: /Confirm registration/i }))
    await waitFor(() =>
      expect(api.registerForTournament).toHaveBeenCalledWith({
        tournament_id: 't-bracket',
        mode: 'partner_code',
        partner_member_code: 'BR-PARTNER1',
        team_name: 'Code Pair',
      }, 'rally-point-gensan'),
    )
    codeView.unmount()

    // Free agent + 2-step withdraw
    vi.mocked(api.clubTournament)
      .mockResolvedValueOnce(baseOpen)
      .mockResolvedValueOnce({ ...baseOpen, my_registration: faReg })
      .mockResolvedValueOnce({ ...baseOpen, my_registration: cancelledReg })
    const faView = render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /Register for this division/i }))
    await user.click(screen.getByRole('button', { name: /Find a partner \(Free agent\)/i }))
    await user.click(screen.getByRole('button', { name: /^Join as free agent$/i }))
    expect(await screen.findByText(/Free agent — waiting to be paired/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Withdraw registration/i }))
    await user.click(screen.getByRole('button', { name: /Confirm withdraw/i }))
    await waitFor(() => expect(api.withdrawTournamentRegistration).toHaveBeenCalledWith('reg-fa', 'rally-point-gensan'))
    faView.unmount()
  })

  it('lets staff confirm or reject payments, promote waitlisted players, and pair free agents without seeing admin controls', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'usr-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }

    const setupDetail: TournamentDetail = {
      ...bracketDetail,
      can_manage: false,
      tournament: { ...bracketSummary, status: 'setup', registration_open: true, fee_mode: 'per_team', entry_fee_php: 600 },
    }
    const queueRegs: TournamentRegistration[] = [
      {
        id: 'reg-pay',
        club_id: 'club-gensan',
        tournament_id: 't-bracket',
        member_id: 'mem-1',
        member_name: 'Mia Member',
        member_code: 'RP-1001',
        partner_member_id: 'mem-2',
        partner_name: 'Jonah Cruz',
        partner_code: 'RP-1002',
        team_name: 'Smash Duo',
        is_free_agent: false,
        status: 'awaiting_confirmation',
        fee_amount: 600,
        payment_reference: 'GCASH-778899',
        created_at: '2026-12-17T00:00:00Z',
      },
      {
        id: 'reg-wl',
        club_id: 'club-gensan',
        tournament_id: 't-bracket',
        member_id: 'mem-3',
        member_name: 'Kyla Tan',
        member_code: 'RP-1003',
        is_free_agent: false,
        status: 'waitlisted',
        waitlist_position: 1,
        fee_amount: 600,
        created_at: '2026-12-17T00:01:00Z',
      },
      {
        id: 'reg-fa1',
        club_id: 'club-gensan',
        tournament_id: 't-bracket',
        member_id: 'mem-4',
        member_name: 'Marco Reyes',
        member_code: 'RP-1004',
        is_free_agent: true,
        status: 'pending_partner',
        fee_amount: 300,
        created_at: '2026-12-17T00:02:00Z',
      },
      {
        id: 'reg-fa2',
        club_id: 'club-gensan',
        tournament_id: 't-bracket',
        member_id: 'mem-5',
        member_name: 'Paolo Lim',
        member_code: 'RP-1005',
        is_free_agent: true,
        status: 'pending_partner',
        fee_amount: 300,
        created_at: '2026-12-17T00:03:00Z',
      },
    ]

    vi.mocked(api.clubTournament).mockResolvedValue(setupDetail)
    vi.mocked(api.listTournamentRegistrations).mockResolvedValue(queueRegs)
    vi.mocked(api.decideTournamentRegistration).mockResolvedValue({
      registration: { ...queueRegs[0], status: 'confirmed' },
      detail: { ...setupDetail, registrations: queueRegs },
    })
    vi.mocked(api.pairTournamentFreeAgents).mockResolvedValue({
      registration: { ...queueRegs[2], is_free_agent: false, partner_member_id: 'mem-5', status: 'pending_payment' },
      detail: { ...setupDetail, registrations: queueRegs },
    })

    const staffView = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: /Player registrations \(4\)/i })).toBeInTheDocument()
    expect(screen.queryByLabelText('Tournament setup controls')).not.toBeInTheDocument()
    expect(screen.getByText('GCASH-778899')).toBeInTheDocument()

    // Confirm payment
    await user.click(screen.getByRole('button', { name: /Confirm payment/i }))
    await waitFor(() =>
      expect(api.decideTournamentRegistration).toHaveBeenCalledWith('reg-pay', 'confirm', null, 'rally-point-gensan'),
    )

    // Reject with reason
    await user.click(screen.getByRole('button', { name: /^Reject$/i }))
    await user.type(screen.getByLabelText(/Reason player will see \(required\)/i), 'Wrong reference')
    await user.click(screen.getByRole('button', { name: /Confirm reject/i }))
    await waitFor(() =>
      expect(api.decideTournamentRegistration).toHaveBeenCalledWith('reg-pay', 'reject', 'Wrong reference', 'rally-point-gensan'),
    )

    // Promote waitlist
    await user.click(screen.getByRole('button', { name: /^Promote$/i }))
    await waitFor(() =>
      expect(api.decideTournamentRegistration).toHaveBeenCalledWith('reg-wl', 'promote', null, 'rally-point-gensan'),
    )

    // Pair free agents
    await user.selectOptions(screen.getByLabelText('Free agent 1'), 'reg-fa1')
    await user.selectOptions(screen.getByLabelText('Free agent 2'), 'reg-fa2')
    await user.type(screen.getByLabelText(/Paired team name \(optional\)/i), 'Agents United')
    await user.click(screen.getByRole('button', { name: /Pair free agents/i }))
    await waitFor(() =>
      expect(api.pairTournamentFreeAgents).toHaveBeenCalledWith('t-bracket', 'reg-fa1', 'reg-fa2', 'Agents United', 'rally-point-gensan'),
    )
    staffView.unmount()
  })

  it('lets club admin update registration & fee settings and configure registration on new event divisions', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'usr-adm', email: 'admin@brinely.info', full_name: 'Ada Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    const adminSetup: TournamentDetail = {
      ...bracketDetail,
      can_manage: true,
      tournament: { ...bracketSummary, status: 'setup', team_mode: 'fixed', registration_open: false },
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(adminSetup)
    vi.mocked(api.updateTournamentRegistrationSettings).mockResolvedValueOnce({
      ...adminSetup,
      tournament: { ...adminSetup.tournament, registration_open: true, max_entries: 8, fee_mode: 'per_team', entry_fee_php: 600 },
    })

    const adminView = render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Registration & fees/i }))
    await user.click(screen.getByLabelText(/Open player self-registration/i))
    await user.type(screen.getByLabelText(/Max entries/i), '8')
    await user.click(screen.getByRole('button', { name: /^Per team$/i }))
    const feeInput = screen.getByLabelText(/Entry fee \(PHP\)/i)
    await user.clear(feeInput)
    await user.type(feeInput, '600')
    await user.click(screen.getByRole('button', { name: /Save registration settings/i }))

    await waitFor(() =>
      expect(api.updateTournamentRegistrationSettings).toHaveBeenCalledWith({
        tournament_id: 't-bracket',
        registration_open: true,
        registration_opens_at: null,
        registration_closes_at: null,
        max_entries: 8,
        fee_mode: 'per_team',
        entry_fee_php: 600,
        waitlist_enabled: true,
        allow_free_agents: true,
      }, 'rally-point-gensan'),
    )
    adminView.unmount()

    // Create Event modal division registration settings
    const createView = render(
      <MemoryRouter initialEntries={['/admin/tournaments']}>
        <Routes>
          <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
          <Route path="/admin/events/:eventId" element={<div>Event detail</div>} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: /New tournament/i }))
    await user.click(screen.getByRole('button', { name: /Multi-division event/i }))
    await user.type(screen.getByLabelText(/Event title/i), 'Paid Open Cup')

    const openCheckboxes = screen.getAllByLabelText(/Open self-registration/i)
    await user.click(openCheckboxes[0])
    await user.selectOptions(screen.getAllByLabelText(/Entry fee/i)[0], 'per_team')
    const divFeeInput = screen.getByLabelText(/Fee amount \(PHP\)/i)
    await user.clear(divFeeInput)
    await user.type(divFeeInput, '500')

    await user.click(screen.getByRole('button', { name: /^Create event$/i }))
    await waitFor(() => expect(api.createTournamentEvent).toHaveBeenCalled())
    const payload = vi.mocked(api.createTournamentEvent).mock.calls[0][0]
    expect(payload.divisions[0]).toMatchObject({
      registration_open: true,
      fee_mode: 'per_team',
      entry_fee_php: 500,
      waitlist_enabled: true,
      allow_free_agents: true,
    })
    createView.unmount()
  })

  it('lets a tournament scorer run the courtside live scorekeeper (Side-out, undo, switch serve, TV star, and finalize)', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'usr-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }

    const readyDetail: TournamentDetail = {
      ...bracketDetail,
      can_score: true,
      can_manage: false,
    }
    const playing0: TournamentDetail = {
      ...readyDetail,
      matches: [{
        ...bracketDetail.matches[0],
        status: 'playing',
        live_scoring_mode: 'side_out',
        live_target_points: 15,
        live_win_by_two: true,
        live_score_a: 0,
        live_score_b: 0,
        live_set_number: 1,
        live_sets_a: 0,
        live_sets_b: 0,
        live_completed_sets: [],
        live_serving_side: 'a',
        live_server_number: 2,
        live_history_count: 0,
        is_featured_on_tv: false,
      }],
    }
    const playing1: TournamentDetail = {
      ...playing0,
      matches: [{ ...playing0.matches[0], live_score_a: 1, live_history_count: 1 }],
    }
    const playingSwitched: TournamentDetail = {
      ...playing0,
      matches: [{ ...playing0.matches[0], live_score_a: 0, live_serving_side: 'b', live_server_number: 1, live_history_count: 1 }],
    }
    const playingFeatured: TournamentDetail = {
      ...playingSwitched,
      matches: [{ ...playingSwitched.matches[0], is_featured_on_tv: true }],
    }
    const completedDetail: TournamentDetail = {
      ...readyDetail,
      tournament: { ...bracketSummary, status: 'completed', champion_label: 'Mia Member / Jonah Cruz' },
      matches: [{ ...bracketDetail.matches[0], status: 'completed', winner_side: 'a', score_a: 15, score_b: 10 }],
    }

    vi.mocked(api.clubTournament).mockResolvedValueOnce(readyDetail)
    vi.mocked(api.startLiveMatch).mockResolvedValueOnce(playing0)
    vi.mocked(api.recordLivePoint)
      .mockResolvedValueOnce(playing1)
      .mockResolvedValueOnce(playingSwitched)
    vi.mocked(api.undoLivePoint).mockResolvedValueOnce(playing0)
    vi.mocked(api.setFeaturedLiveMatch).mockResolvedValueOnce(playingFeatured)
    vi.mocked(api.finalizeLiveMatch).mockResolvedValueOnce(completedDetail)

    const view = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /^Live score$/i }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /Side-out \(official\)/i }))
    await user.click(within(dialog).getByRole('button', { name: /15 pts/i }))
    await user.click(within(dialog).getByRole('button', { name: /Start live match/i }))

    await waitFor(() =>
      expect(api.startLiveMatch).toHaveBeenCalledWith({
        tournament_id: 't-bracket',
        match_id: 'tm-finals',
        scoring_mode: 'side_out',
        target_points: 15,
        win_by_two: true,
        serving_side: 'a',
        court_id: 'c-1',
      }, 'rally-point-gensan'),
    )
    expect(within(dialog).getByLabelText(/Serving · 2nd server/i)).toHaveTextContent('Server 2')
    expect(within(dialog).getByLabelText('Score call 0–0–2')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: /\+1 Mia Member \/ Jonah Cruz/i }))
    await waitFor(() => expect(api.recordLivePoint).toHaveBeenCalledWith('t-bracket', 'tm-finals', 'rally_a', 'rally-point-gensan'))
    expect(within(dialog).getByTestId('live-score-a')).toHaveTextContent('1')

    await user.click(within(dialog).getByRole('button', { name: /Undo point/i }))
    await waitFor(() => expect(api.undoLivePoint).toHaveBeenCalledWith('t-bracket', 'tm-finals', 'rally-point-gensan'))
    expect(within(dialog).getByTestId('live-score-a')).toHaveTextContent('0')

    await user.click(within(dialog).getByRole('button', { name: /Switch serve/i }))
    await waitFor(() => expect(api.recordLivePoint).toHaveBeenCalledWith('t-bracket', 'tm-finals', 'switch_serve', 'rally-point-gensan'))

    await user.click(within(dialog).getByRole('button', { name: /Feature on TV/i }))
    await waitFor(() => expect(api.setFeaturedLiveMatch).toHaveBeenCalledWith('t-bracket', 'tm-finals', true, 'rally-point-gensan'))
    expect(within(dialog).getByRole('button', { name: /Featured on TV/i })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: /Finish & save match/i }))
    await user.click(within(dialog).getByRole('button', { name: /Confirm final score/i }))
    await waitFor(() => expect(api.finalizeLiveMatch).toHaveBeenCalledWith('t-bracket', 'tm-finals', 'rally-point-gensan'))
    view.unmount()
  })

  it('shows read-only live scores on member and public tournament pages without scorer controls', async () => {
    const livePlayingDetail: TournamentDetail = {
      ...bracketDetail,
      can_score: false,
      can_manage: false,
      matches: [{
        ...bracketDetail.matches[0],
        status: 'playing',
        live_scoring_mode: 'rally',
        live_target_points: 11,
        live_score_a: 7,
        live_score_b: 5,
        is_featured_on_tv: true,
      }],
    }
    vi.mocked(api.publicTournament).mockResolvedValueOnce(livePlayingDetail)
    const pubView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('TV Spotlight')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Open live scorekeeper/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Live score$/i })).not.toBeInTheDocument()
    pubView.unmount()

    const sideOutDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: { ...bracketDetail.tournament, team_size: 2 },
      can_score: false,
      can_manage: false,
      matches: [{
        ...bracketDetail.matches[0],
        status: 'playing',
        live_scoring_mode: 'side_out',
        live_target_points: 11,
        live_score_a: 4,
        live_score_b: 2,
        live_serving_side: 'a',
        live_server_number: 2,
      }],
    }
    vi.mocked(api.publicTournament).mockResolvedValueOnce(sideOutDetail)
    const sideOutView = render(
      <MemoryRouter initialEntries={['/clubs/rally-point-gensan/tournaments/t-bracket']}>
        <Routes>
          <Route path="/clubs/:slug/tournaments/:tournamentId" element={<PublicTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByLabelText('Serving · 2nd server')).toHaveTextContent('2')
    sideOutView.unmount()
  })

  it('renders TvBoard Live scores view with featured spotlight, multi-court grid, up next, recent results, and empty state', async () => {
    const user = userEvent.setup()
    const boardPayload: PublicClubLiveScoreboard = {
      club: publicClub,
      updated_at: '2026-12-17T12:00:00Z',
      featured_match: {
        id: 'tm-1',
        tournament_id: 't-1',
        tournament_title: 'Gensan Open',
        division_label: "Men's Open",
        format: 'single_elimination',
        team_size: 2,
        match_format: 'best_of_3',
        round_label: 'Finals',
        court_id: 'c-1',
        court_name: 'Court A',
        team_a_name: 'Smash Bros',
        team_b_name: 'Dink Kings',
        team_a_players: [],
        team_b_players: [],
        status: 'playing',
        live_scoring_mode: 'side_out',
        live_target_points: 11,
        live_win_by_two: true,
        live_score_a: 9,
        live_score_b: 8,
        live_set_number: 2,
        live_sets_a: 1,
        live_sets_b: 0,
        live_completed_sets: [{ a: 11, b: 6 }],
        live_serving_side: 'a',
        live_server_number: 2,
        live_history_count: 5,
        is_featured_on_tv: true,
      },
      live_matches: [
        {
          id: 'tm-1',
          tournament_id: 't-1',
          tournament_title: 'Gensan Open',
          division_label: "Men's Open",
          format: 'single_elimination',
          team_size: 2,
          match_format: 'best_of_3',
          round_label: 'Finals',
          court_id: 'c-1',
          court_name: 'Court A',
          team_a_name: 'Smash Bros',
          team_b_name: 'Dink Kings',
          team_a_players: [],
          team_b_players: [],
          status: 'playing',
          live_scoring_mode: 'side_out',
          live_target_points: 11,
          live_win_by_two: true,
          live_score_a: 9,
          live_score_b: 8,
          live_set_number: 2,
          live_sets_a: 1,
          live_sets_b: 0,
          live_completed_sets: [{ a: 11, b: 6 }],
          live_serving_side: 'a',
          live_server_number: 2,
          live_history_count: 5,
          is_featured_on_tv: true,
        },
        {
          id: 'tm-2',
          tournament_id: 't-2',
          tournament_title: 'Gensan Open',
          division_label: 'Mixed Doubles',
          format: 'round_robin',
          team_size: 2,
          match_format: 'single_game',
          round_label: 'Round 2',
          court_id: 'c-2',
          court_name: 'Court B',
          team_a_name: 'Ace Pair',
          team_b_name: 'Drop Shotters',
          team_a_players: [],
          team_b_players: [],
          status: 'playing',
          live_scoring_mode: 'rally',
          live_target_points: 15,
          live_win_by_two: true,
          live_score_a: 12,
          live_score_b: 10,
          live_set_number: 1,
          live_sets_a: 0,
          live_sets_b: 0,
          live_completed_sets: [],
          live_serving_side: 'b',
          live_server_number: 1,
          live_history_count: 3,
          is_featured_on_tv: false,
        },
      ],
      up_next: [
        {
          id: 'tm-3',
          tournament_id: 't-2',
          tournament_title: 'Gensan Open',
          division_label: 'Mixed Doubles',
          format: 'round_robin',
          team_size: 2,
          round_label: 'Round 3',
          court_name: 'Court B',
          team_a_name: 'Team Next A',
          team_b_name: 'Team Next B',
          team_a_players: [],
          team_b_players: [],
          status: 'ready',
          live_scoring_mode: 'rally',
          live_target_points: 11,
          live_win_by_two: true,
          live_score_a: 0,
          live_score_b: 0,
          live_set_number: 1,
          live_sets_a: 0,
          live_sets_b: 0,
          live_completed_sets: [],
          live_serving_side: 'a',
          live_server_number: 1,
          live_history_count: 0,
          is_featured_on_tv: false,
        },
      ],
      recent_results: [
        {
          id: 'tm-0',
          tournament_id: 't-1',
          tournament_title: 'Gensan Open',
          division_label: "Men's Open",
          format: 'single_elimination',
          team_size: 2,
          round_label: 'Semifinals',
          team_a_name: 'Smash Bros',
          team_b_name: 'Early Exit',
          team_a_players: [],
          team_b_players: [],
          status: 'completed',
          winner_side: 'a',
          score_a: 11,
          score_b: 4,
          live_scoring_mode: 'rally',
          live_target_points: 11,
          live_win_by_two: true,
          live_score_a: 11,
          live_score_b: 4,
          live_set_number: 1,
          live_sets_a: 0,
          live_sets_b: 0,
          live_completed_sets: [],
          live_serving_side: 'a',
          live_server_number: 1,
          live_history_count: 0,
          is_featured_on_tv: false,
        },
      ],
    }

    vi.mocked(api.publicClubLiveScoreboard).mockResolvedValueOnce(boardPayload)
    const tvView = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?venue=v-1']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<TvBoard />} />
          <Route path="*" element={<Where />} />
        </Routes>
        <Where />
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Live scores/i }))
    await waitFor(() => expect(api.publicClubLiveScoreboard).toHaveBeenCalledWith('rally-point-gensan', 'v-1'))
    expect(screen.getByTestId('where').textContent).toContain('view=live')
    expect(screen.getByTestId('where').textContent).toContain('venue=v-1')

    expect(await screen.findByText('FEATURED LIVE')).toBeInTheDocument()
    expect(within(screen.getByLabelText('Featured live match')).getByText(/Smash Bros/i)).toBeInTheDocument()
    expect(screen.getByText(/Drop Shotters/i)).toBeInTheDocument()
    expect(screen.getByText(/Team Next A vs Team Next B/i)).toBeInTheDocument()
    expect(screen.getByText('11–4')).toBeInTheDocument()
    tvView.unmount()

    vi.mocked(api.publicClubLiveScoreboard).mockResolvedValueOnce({
      club: publicClub,
      updated_at: '2026-12-17T12:00:00Z',
      featured_match: null,
      live_matches: [],
      up_next: [],
      recent_results: [],
    })
    const emptyTv = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=live']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<TvBoard />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/No live matches on court right now/i)).toBeInTheDocument()
    emptyTv.unmount()
  })

  it('switches TvBoard Live scores to Big screen court wall with equal side-by-side cards, division filter, and Up next strip', async () => {
    const user = userEvent.setup()
    const wallPayload: PublicClubLiveScoreboard = {
      club: publicClub,
      updated_at: '2026-12-17T12:00:00Z',
      featured_match: {
        id: 'tm-1',
        tournament_id: 't-1',
        tournament_title: 'Veterans Category',
        division_label: 'Veterans Category',
        format: 'single_elimination',
        team_size: 2,
        match_format: 'best_of_3',
        round_label: 'QF1',
        stage: 'main',
        court_id: 'c-1',
        court_name: 'Court 1',
        team_a_name: 'Smash Bros',
        team_b_name: 'Drop Shotters',
        team_a_players: [
          { member_id: 'm-1', full_name: 'Ana Reyes', photo_url: null },
          { member_id: 'm-2', full_name: 'Ben Cruz', photo_url: null },
        ],
        team_b_players: [
          { member_id: 'm-3', full_name: 'Cara Diaz', photo_url: null },
          { member_id: 'm-4', full_name: 'Dan Lim', photo_url: null },
        ],
        status: 'playing',
        live_scoring_mode: 'side_out',
        live_target_points: 11,
        live_win_by_two: true,
        live_set_number: 1,
        live_sets_a: 0,
        live_sets_b: 0,
        live_completed_sets: [],
        live_score_a: 5,
        live_score_b: 1,
        live_serving_side: 'b',
        live_server_number: 2,
        live_history_count: 4,
        is_featured_on_tv: true,
      },
      live_matches: [
        {
          id: 'tm-2',
          tournament_id: 't-2',
          tournament_title: 'Open Doubles',
          division_label: 'Open Doubles',
          format: 'single_elimination',
          team_size: 2,
          match_format: 'single_game',
          round_label: 'QF3',
          stage: 'main',
          court_id: 'c-2',
          court_name: 'Court 2',
          team_a_name: 'Court Kings',
          team_b_name: 'Net Ninjas',
          team_a_players: [{ member_id: 'm-5', full_name: 'Eli Tan', photo_url: null }],
          team_b_players: [{ member_id: 'm-6', full_name: 'Fay Go', photo_url: null }],
          status: 'playing',
          live_scoring_mode: 'side_out',
          live_target_points: 11,
          live_win_by_two: true,
          live_set_number: 1,
          live_sets_a: 0,
          live_sets_b: 0,
          live_completed_sets: [],
          live_score_a: 5,
          live_score_b: 2,
          live_serving_side: 'b',
          live_server_number: 1,
          live_history_count: 3,
          is_featured_on_tv: false,
        },
      ],
      up_next: [
        {
          id: 'tm-3',
          tournament_id: 't-1',
          tournament_title: 'Veterans Category',
          division_label: 'Veterans Category',
          format: 'single_elimination',
          team_size: 2,
          round_label: 'QF2',
          court_name: 'Court 1',
          team_a_name: 'Team Next A',
          team_b_name: 'Team Next B',
          team_a_players: [],
          team_b_players: [],
          status: 'ready',
          live_scoring_mode: 'side_out',
          live_target_points: 11,
          live_win_by_two: true,
          live_set_number: 1,
          live_sets_a: 0,
          live_sets_b: 0,
          live_completed_sets: [],
          live_score_a: 0,
          live_score_b: 0,
          live_serving_side: 'a',
          live_server_number: 2,
          live_history_count: 0,
          is_featured_on_tv: false,
        },
      ],
      recent_results: [],
    }

    vi.mocked(api.publicClubLiveScoreboard).mockResolvedValue(wallPayload)
    const wallView = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=live']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<><TvBoard /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('FEATURED LIVE')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Big screen' }))

    expect(screen.getByTestId('where').textContent).toContain('layout=wall')
    expect(screen.getByLabelText('Big screen live court wall')).toBeInTheDocument()
    expect(screen.queryByText('FEATURED LIVE')).not.toBeInTheDocument()
    expect(screen.getByText('Featured')).toBeInTheDocument()
    expect(screen.getByText('Court 1')).toBeInTheDocument()
    expect(screen.getByText('Court 2')).toBeInTheDocument()
    expect(screen.getByLabelText('Serving · 2nd server')).toHaveTextContent('Server 2')
    expect(screen.getByLabelText('Serving · 1st server')).toHaveTextContent('Server 1')
    expect(screen.getByLabelText('Score call 1–5–2')).toBeInTheDocument()
    expect(screen.getByLabelText('Score call 2–5–1')).toBeInTheDocument()
    expect(screen.getByLabelText('Up next')).toHaveTextContent('Team Next A vs Team Next B')

    await user.selectOptions(screen.getByLabelText('Division filter'), 'Veterans Category')
    expect(screen.getByText('Court 1')).toBeInTheDocument()
    expect(screen.queryByText('Court 2')).not.toBeInTheDocument()

    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'night')
    await user.click(screen.getByRole('button', { name: 'Day mode' }))
    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'day')
    expect(screen.getByTestId('where').textContent).toContain('theme=day')
    await user.click(screen.getByRole('button', { name: 'Night mode' }))
    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'night')

    await user.click(screen.getByRole('button', { name: 'Standard view' }))
    expect(await screen.findByText('FEATURED LIVE')).toBeInTheDocument()
    expect(screen.getByTestId('where').textContent).not.toContain('layout=wall')
    wallView.unmount()
  })

  it('queues and displays Big Screen winner spotlights for newly completed tournament matches and replays last winner', async () => {
    const user = userEvent.setup()
    const baseCompleted = {
      tournament_id: 't-1',
      tournament_title: 'Veterans Category',
      division_label: 'Veterans Category',
      format: 'single_elimination' as const,
      team_size: 2 as const,
      match_format: 'single_game' as const,
      status: 'completed' as const,
      live_scoring_mode: 'side_out' as const,
      live_target_points: 11 as const,
      live_win_by_two: true,
      live_set_number: 1,
      live_sets_a: 0,
      live_sets_b: 0,
      live_completed_sets: [],
      live_score_a: 0,
      live_score_b: 0,
      live_serving_side: 'a' as const,
      live_server_number: 2 as const,
      live_history_count: 0,
      is_featured_on_tv: false,
    }

    const oldResult = {
      ...baseCompleted,
      id: 'tm-old',
      round_label: 'QF1',
      stage: 'main' as const,
      court_name: 'Court 1',
      team_a_name: 'Old Winners',
      team_b_name: 'Old Runners',
      team_a_players: [{ member_id: 'm-1', full_name: 'Mia Member', photo_url: null }],
      team_b_players: [{ member_id: 'm-2', full_name: 'Jonah Cruz', photo_url: null }],
      winner_side: 'a' as const,
      score_a: 11,
      score_b: 5,
      completed_at: '2026-12-27T09:00:00Z',
    }

    const firstNew = {
      ...baseCompleted,
      id: 'tm-new-1',
      round_label: 'Semifinals',
      stage: 'main' as const,
      court_name: 'Court 2',
      team_a_name: 'Sky Smashers',
      team_b_name: 'Net Hawks',
      team_a_players: [{ member_id: 'm-3', full_name: 'Ana Reyes', photo_url: null }],
      team_b_players: [{ member_id: 'm-4', full_name: 'Ben Cruz', photo_url: null }],
      winner_side: 'b' as const,
      score_a: 8,
      score_b: 11,
      completed_at: '2026-12-27T09:10:00Z',
    }

    const grandFinalResetTrigger = {
      ...baseCompleted,
      id: 'tm-gf-1',
      round_label: 'Grand Finals',
      stage: 'grand_finals' as const,
      court_name: 'Center Court',
      team_a_name: 'Court Legends',
      team_b_name: 'Golden Dinks',
      team_a_players: [{ member_id: 'm-5', full_name: 'Eli Tan', photo_url: null }],
      team_b_players: [{ member_id: 'm-6', full_name: 'Fay Go', photo_url: null }],
      winner_side: 'b' as const,
      score_a: 11,
      score_b: 15,
      completed_at: '2026-12-27T09:11:00Z',
    }

    const grandFinal = {
      ...baseCompleted,
      id: 'tm-gf',
      round_label: 'Grand Finals',
      stage: 'grand_finals' as const,
      court_name: 'Center Court',
      team_a_name: 'Court Legends',
      team_b_name: 'Golden Dinks',
      team_a_players: [{ member_id: 'm-5', full_name: 'Eli Tan', photo_url: null }],
      team_b_players: [{ member_id: 'm-6', full_name: 'Fay Go', photo_url: null }],
      winner_side: 'a' as const,
      score_a: 15,
      score_b: 12,
      set_scores: [{ a: 15, b: 12 }],
      completed_at: '2026-12-27T09:12:00Z',
    }

    const makeBoard = (recent_results: PublicClubLiveScoreboard['recent_results']): PublicClubLiveScoreboard => ({
      club: publicClub,
      updated_at: '2026-12-27T09:12:00Z',
      featured_match: null,
      live_matches: [],
      up_next: [],
      recent_results,
    })

    const view = render(
      <LiveScoreboardTvView
        board={makeBoard([oldResult])}
        layout="wall"
        club={publicClub}
        onLayoutChange={() => {}}
      />,
    )

    // Pre-existing completed match must NOT auto-pop on initial load.
    expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()

    // Replay latest winner on demand via header button.
    await user.click(screen.getByRole('button', { name: 'Last winner' }))
    const replaySpotlight = screen.getByTestId('big-screen-winner-spotlight')
    expect(within(replaySpotlight).getByText('Mia Member')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()

    // Add newly completed semifinal, non-deciding grand final reset trigger, and deciding grand final.
    view.rerender(
      <LiveScoreboardTvView
        board={makeBoard([grandFinal, grandFinalResetTrigger, firstNew, oldResult])}
        layout="wall"
        club={publicClub}
        onLayoutChange={() => {}}
      />,
    )

    const firstSpotlight = screen.getByTestId('big-screen-winner-spotlight')
    expect(firstSpotlight).toHaveAttribute('data-tier', 'match')
    expect(within(firstSpotlight).getByText('1 of 3')).toBeInTheDocument()
    expect(within(firstSpotlight).getByText('Match winner')).toBeInTheDocument()
    expect(within(firstSpotlight).queryByText('Tournament champion')).not.toBeInTheDocument()
    expect(within(firstSpotlight).getByText('Ben Cruz')).toBeInTheDocument()
    expect(within(firstSpotlight).getByText('11')).toBeInTheDocument()
    expect(within(firstSpotlight).getByText('8')).toBeInTheDocument()
    expect(within(firstSpotlight).getByText('def. Ana Reyes')).toBeInTheDocument()

    await user.click(within(firstSpotlight).getByRole('button', { name: 'Dismiss winner announcement' }))

    // Team B winning Grand Finals match 1 forces a reset, so not tournament champion yet.
    const resetSpotlight = screen.getByTestId('big-screen-winner-spotlight')
    expect(resetSpotlight).toHaveAttribute('data-tier', 'match')
    expect(within(resetSpotlight).getByText('Match winner')).toBeInTheDocument()
    expect(within(resetSpotlight).queryByText('Tournament champion')).not.toBeInTheDocument()
    expect(within(resetSpotlight).getByText('Fay Go')).toBeInTheDocument()

    await user.click(within(resetSpotlight).getByRole('button', { name: 'Dismiss winner announcement' }))

    const champSpotlight = screen.getByTestId('big-screen-winner-spotlight')
    expect(champSpotlight).toHaveAttribute('data-tier', 'champion')
    expect(within(champSpotlight).getByText('Tournament champion')).toBeInTheDocument()
    expect(within(champSpotlight).getByText('Eli Tan')).toBeInTheDocument()
    expect(within(champSpotlight).getByText('def. Fay Go')).toBeInTheDocument()
    expect(within(champSpotlight).getByText('S1: 15–12')).toBeInTheDocument()

    await user.click(within(champSpotlight).getByRole('button', { name: 'Dismiss winner announcement' }))
    expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()
    view.unmount()

    // Auto-dismiss after winnerDurationMs.
    vi.useFakeTimers()
    try {
      const autoView = render(
        <BigScreenCourtWall
          clubName="Rally Point Gensan"
          title="Live courts"
          matches={[]}
          recentResults={[]}
          winnerDurationMs={80}
          onExit={() => {}}
        />,
      )
      autoView.rerender(
        <BigScreenCourtWall
          clubName="Rally Point Gensan"
          title="Live courts"
          matches={[]}
          recentResults={[
            {
              id: 'auto-1',
              headline: 'Match winner',
              courtName: 'Court 1',
              roundLabel: 'Final',
              winnerTeamName: 'Team Auto',
              winnerPlayers: [],
              opponentTeamName: 'Team Other',
              winnerScore: 11,
              opponentScore: 6,
            },
          ]}
          winnerDurationMs={80}
          onExit={() => {}}
        />,
      )
      expect(screen.getByTestId('big-screen-winner-spotlight')).toBeInTheDocument()
      act(() => {
        vi.advanceTimersByTime(100)
      })
      expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()
      autoView.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists Event and Division filters in Big Screen TV URLs across multiple concurrent events', async () => {
    const user = userEvent.setup()
    const Where = () => {
      const loc = useLocation()
      return <span data-testid="where">{loc.pathname}{loc.search}</span>
    }
    const baseMatch = {
      format: 'single_elimination' as const,
      team_size: 2 as const,
      match_format: 'single_game' as const,
      stage: 'main' as const,
      live_scoring_mode: 'side_out' as const,
      live_target_points: 11 as const,
      live_win_by_two: true,
      live_set_number: 1,
      live_sets_a: 0,
      live_sets_b: 0,
      live_completed_sets: [],
      live_score_a: 4,
      live_score_b: 3,
      live_serving_side: 'a' as const,
      live_server_number: 1 as const,
      live_history_count: 2,
      is_featured_on_tv: false,
      team_a_players: [],
      team_b_players: [],
    }

    const multiEventBoard: PublicClubLiveScoreboard = {
      club: publicClub,
      updated_at: '2026-12-27T10:00:00Z',
      featured_match: null,
      live_matches: [
        {
          ...baseMatch,
          id: 'm-ye-men',
          event_id: 'ev-1',
          event_title: 'Year-End Cup',
          tournament_id: 't-ye-men',
          tournament_title: 'Year-End Cup — Men’s Doubles',
          division_label: "Men's Doubles",
          round_label: 'QF1',
          court_name: 'Court 1',
          team_a_name: 'YE Men A',
          team_b_name: 'YE Men B',
          status: 'playing',
        },
        {
          ...baseMatch,
          id: 'm-ye-women',
          event_id: 'ev-1',
          event_title: 'Year-End Cup',
          tournament_id: 't-ye-women',
          tournament_title: 'Year-End Cup — Women’s Doubles',
          division_label: "Women's Doubles",
          round_label: 'QF2',
          court_name: 'Court 2',
          team_a_name: 'YE Women A',
          team_b_name: 'YE Women B',
          status: 'playing',
        },
        {
          ...baseMatch,
          id: 'm-so-men',
          event_id: 'ev-2',
          event_title: 'Summer Open',
          tournament_id: 't-so-men',
          tournament_title: 'Summer Open — Men’s Doubles',
          division_label: "Men's Doubles",
          round_label: 'R1',
          court_name: 'Court 3',
          team_a_name: 'SO Men A',
          team_b_name: 'SO Men B',
          status: 'playing',
        },
        {
          ...baseMatch,
          id: 'm-so-mix',
          event_id: 'ev-2',
          event_title: 'Summer Open',
          tournament_id: 't-so-mix',
          tournament_title: 'Summer Open — Mixed Doubles',
          division_label: 'Mixed Doubles',
          round_label: 'R1',
          court_name: 'Court 4',
          team_a_name: 'SO Mix A',
          team_b_name: 'SO Mix B',
          status: 'playing',
        },
      ],
      up_next: [
        {
          ...baseMatch,
          id: 'u-ye-men',
          event_id: 'ev-1',
          event_title: 'Year-End Cup',
          tournament_id: 't-ye-men',
          tournament_title: 'Year-End Cup — Men’s Doubles',
          division_label: "Men's Doubles",
          round_label: 'QF3',
          court_name: 'Court 1',
          team_a_name: 'Next YE Men A',
          team_b_name: 'Next YE Men B',
          status: 'ready',
        },
        {
          ...baseMatch,
          id: 'u-so-mix',
          event_id: 'ev-2',
          event_title: 'Summer Open',
          tournament_id: 't-so-mix',
          tournament_title: 'Summer Open — Mixed Doubles',
          division_label: 'Mixed Doubles',
          round_label: 'R2',
          court_name: 'Court 4',
          team_a_name: 'Next SO Mix A',
          team_b_name: 'Next SO Mix B',
          status: 'ready',
        },
      ],
      recent_results: [
        {
          ...baseMatch,
          id: 'r-so-1',
          event_id: 'ev-2',
          event_title: 'Summer Open',
          tournament_id: 't-so-mix',
          tournament_title: 'Summer Open — Mixed Doubles',
          division_label: 'Mixed Doubles',
          round_label: 'R1',
          court_name: 'Court 4',
          team_a_name: 'SO Recent Winner',
          team_b_name: 'SO Recent Loser',
          status: 'completed',
          winner_side: 'a',
          score_a: 11,
          score_b: 6,
          completed_at: '2026-12-27T09:58:00Z',
        },
        {
          ...baseMatch,
          id: 'r-ye-1',
          event_id: 'ev-1',
          event_title: 'Year-End Cup',
          tournament_id: 't-ye-men',
          tournament_title: 'Year-End Cup — Men’s Doubles',
          division_label: "Men's Doubles",
          round_label: 'R1',
          court_name: 'Court 1',
          team_a_name: 'YE Recent Winner',
          team_b_name: 'YE Recent Loser',
          status: 'completed',
          winner_side: 'a',
          score_a: 11,
          score_b: 8,
          completed_at: '2026-12-27T09:55:00Z',
        },
      ],
    }

    vi.mocked(api.publicClubLiveScoreboard).mockResolvedValue(multiEventBoard)
    const view = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=live&layout=wall']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<><TvBoard /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )

    const eventSelect = await screen.findByLabelText('Event filter')
    const divSelect = screen.getByLabelText('Division filter')
    // Colliding division names across events are disambiguated when All events are shown.
    expect(within(divSelect).getByRole('option', { name: "Year-End Cup · Men's Doubles" })).toBeInTheDocument()
    expect(within(divSelect).getByRole('option', { name: "Summer Open · Men's Doubles" })).toBeInTheDocument()
    // Cards show event prefix alongside division when multiple events are visible.
    expect(screen.getAllByText("Year-End Cup · Men's Doubles").length).toBeGreaterThan(0)
    expect(screen.getAllByText("Summer Open · Men's Doubles").length).toBeGreaterThan(0)

    // Filter to Year-End Cup -> persists in URL, narrows courts, divisions, Up next, and Last winner.
    await user.selectOptions(eventSelect, 'event:ev-1')
    expect(screen.getByTestId('where').textContent).toContain('event=event%3Aev-1')
    expect(screen.getByText('YE Men A')).toBeInTheDocument()
    expect(screen.getByText('YE Women A')).toBeInTheDocument()
    expect(screen.queryByText('SO Men A')).not.toBeInTheDocument()
    expect(screen.queryByText('SO Mix A')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Up next')).toHaveTextContent('Next YE Men A')
    expect(screen.getByLabelText('Up next')).not.toHaveTextContent('Next SO Mix A')
    expect(within(screen.getByLabelText('Division filter')).queryByRole('option', { name: 'Mixed Doubles' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Last winner' }))
    const replay = screen.getByTestId('big-screen-winner-spotlight')
    expect(within(replay).getByText('YE Recent Winner')).toBeInTheDocument()
    await user.click(within(replay).getByRole('button', { name: 'Dismiss winner announcement' }))

    // Pick Men's Doubles inside Year-End Cup -> persists division ID in URL.
    await user.selectOptions(screen.getByLabelText('Division filter'), 't-ye-men')
    expect(screen.getByTestId('where').textContent).toContain('division=t-ye-men')
    expect(screen.getByText('YE Men A')).toBeInTheDocument()
    expect(screen.queryByText('YE Women A')).not.toBeInTheDocument()
    view.unmount()

    // Reloading directly with ?event=&division= restores the locked view immediately.
    const reloaded = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=live&layout=wall&event=event:ev-2&division=t-so-mix']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<><TvBoard /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('SO Mix A')).toBeInTheDocument()
    expect(screen.queryByText('YE Men A')).not.toBeInTheDocument()
    expect(screen.queryByText('SO Men A')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Up next')).toHaveTextContent('Next SO Mix A')
    expect(screen.getByLabelText('Up next')).not.toHaveTextContent('Next YE Men A')
    reloaded.unmount()
  })

  it('shows branch locations on Big Screen cards, Up next, Winner Spotlight, and filters by location via URL', async () => {
    const user = userEvent.setup()
    const multiBranchClubDetail: PublicClubDetail = {
      ...clubDetail,
      venues: [
        {
          id: 'v-gensan',
          name: 'Gensan Main',
          open_hour: 0,
          close_hour: 24,
          address: null,
          city: 'General Santos',
          latitude: null,
          longitude: null,
          courts: [{ id: 'c-g1', name: 'Court 1', hourly_rate: 500, member_rate: null, in_service: true }],
        },
        {
          id: 'v-lagao',
          name: 'Lagao Branch',
          open_hour: 0,
          close_hour: 24,
          address: null,
          city: 'General Santos',
          latitude: null,
          longitude: null,
          courts: [{ id: 'c-l1', name: 'Court 2', hourly_rate: 500, member_rate: null, in_service: true }],
        },
      ],
    }

    const baseMatch = {
      format: 'single_elimination' as const,
      team_size: 2 as const,
      match_format: 'single_game' as const,
      stage: 'main' as const,
      tournament_id: 't-branch',
      tournament_title: 'City Open',
      division_label: 'Open Doubles',
      live_scoring_mode: 'side_out' as const,
      live_target_points: 11 as const,
      live_win_by_two: true,
      live_set_number: 1,
      live_sets_a: 0,
      live_sets_b: 0,
      live_completed_sets: [],
      live_score_a: 5,
      live_score_b: 4,
      live_serving_side: 'a' as const,
      live_server_number: 1 as const,
      live_history_count: 2,
      is_featured_on_tv: false,
      team_a_players: [],
      team_b_players: [],
    }

    vi.mocked(api.publicClubDetail).mockResolvedValue(multiBranchClubDetail)
    vi.mocked(api.publicClubLiveScoreboard).mockResolvedValue({
      club: publicClub,
      updated_at: '2026-12-27T10:00:00Z',
      featured_match: null,
      live_matches: [
        {
          ...baseMatch,
          id: 'br-g1',
          court_name: 'Court 1',
          venue_id: 'v-gensan',
          round_label: 'QF1',
          team_a_name: 'Gensan A',
          team_b_name: 'Gensan B',
          status: 'playing',
        },
        {
          ...baseMatch,
          id: 'br-l1',
          court_name: 'Court 2',
          venue_id: 'v-lagao',
          round_label: 'QF2',
          team_a_name: 'Lagao A',
          team_b_name: 'Lagao B',
          status: 'playing',
        },
      ],
      up_next: [
        {
          ...baseMatch,
          id: 'br-up',
          court_name: 'Court 2',
          venue_id: 'v-lagao',
          round_label: 'QF3',
          team_a_name: 'Lagao Next A',
          team_b_name: 'Lagao Next B',
          status: 'ready',
        },
      ],
      recent_results: [
        {
          ...baseMatch,
          id: 'br-done',
          court_name: 'Court 2',
          venue_id: 'v-lagao',
          round_label: 'R1',
          team_a_name: 'Lagao Winners',
          team_b_name: 'Lagao Runners',
          status: 'completed',
          winner_side: 'a',
          score_a: 11,
          score_b: 6,
          completed_at: '2026-12-27T09:58:00Z',
        },
      ],
    })

    const view = render(
      <MemoryRouter initialEntries={['/board/tv/rally-point-gensan?view=live&layout=wall']}>
        <Routes>
          <Route path="/board/tv/:slug" element={<><TvBoard /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )

    const locationSelect = await screen.findByLabelText('Location filter')
    expect(screen.getAllByText('Gensan Main').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Lagao Branch').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Up next')).toHaveTextContent('Lagao Branch')

    await user.click(screen.getByRole('button', { name: 'Last winner' }))
    const replay = screen.getByTestId('big-screen-winner-spotlight')
    expect(within(replay).getByText('Lagao Branch')).toBeInTheDocument()
    await user.click(within(replay).getByRole('button', { name: 'Dismiss winner announcement' }))

    await user.selectOptions(locationSelect, 'v-lagao')
    expect(screen.getByTestId('where').textContent).toContain('venue=v-lagao')
    await waitFor(() => {
      expect(api.publicClubLiveScoreboard).toHaveBeenLastCalledWith('rally-point-gensan', 'v-lagao')
    })
    view.unmount()
  })

  it('locks LiveScorekeeperModal scoring controls once target points are won while keeping deuce unlocked', () => {
    const baseMatch = {
      ...bracketDetail.matches[0],
      status: 'playing' as const,
      live_scoring_mode: 'side_out' as const,
      live_target_points: 15 as const,
      live_win_by_two: true,
      live_serving_side: 'a' as const,
      live_server_number: 1 as const,
      live_history_count: 5,
    }

    const deuceView = render(
      <LiveScorekeeperModal
        open
        tournamentId="t-bracket"
        match={{ ...baseMatch, live_score_a: 15, live_score_b: 14 }}
        courts={[]}
        teamSize={2}
        clubSlug="rally-point-gensan"
        onClose={() => {}}
        onDetailChange={() => {}}
        onToast={() => {}}
      />,
    )
    const deuceDialog = screen.getByRole('dialog')
    expect(within(deuceDialog).getByRole('button', { name: /\+1 A$/ })).toBeEnabled()
    expect(within(deuceDialog).getByRole('button', { name: /\+1 B$/ })).toBeEnabled()
    expect(within(deuceDialog).getByRole('button', { name: /Switch serve/i })).toBeEnabled()
    deuceView.unmount()

    const wonView = render(
      <LiveScorekeeperModal
        open
        tournamentId="t-bracket"
        match={{ ...baseMatch, live_score_a: 15, live_score_b: 13 }}
        courts={[]}
        teamSize={2}
        clubSlug="rally-point-gensan"
        onClose={() => {}}
        onDetailChange={() => {}}
        onToast={() => {}}
      />,
    )
    const wonDialog = screen.getByRole('dialog')
    expect(within(wonDialog).getByRole('button', { name: /\+1 A$/ })).toBeDisabled()
    expect(within(wonDialog).getByRole('button', { name: /\+1 B$/ })).toBeDisabled()
    expect(within(wonDialog).getByRole('button', { name: /Switch serve/i })).toBeDisabled()
    expect(within(wonDialog).getByRole('button', { name: /Undo point/i })).toBeEnabled()
    expect(within(wonDialog).getByRole('button', { name: /Finish & save match/i })).toBeEnabled()
    wonView.unmount()
  })

  it('auto-pairs remaining unassigned players during fixed-team setup while keeping existing teams', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-admin', email: 'admin@brinely.info', full_name: 'Alex Admin', role: 'admin', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'admin' }

    vi.mocked(api.upsertTournamentTeam).mockClear()

    const rrSetupDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: {
        ...bracketSummary,
        format: 'round_robin',
        status: 'setup',
        team_mode: 'fixed',
        active_matches: 0,
      },
      entries: [
        { entry_id: 'en-1', member_id: 'mem-1', is_guest: false, is_active: true, full_name: 'Mia Member' },
        { entry_id: 'en-2', member_id: 'mem-2', is_guest: false, is_active: true, full_name: 'Jonah Cruz' },
        { entry_id: 'en-3', member_id: 'mem-3', is_guest: false, is_active: true, full_name: 'Kyla Tan' },
        { entry_id: 'en-4', member_id: 'mem-4', is_guest: false, is_active: true, full_name: 'Marco Reyes' },
        { entry_id: 'en-5', member_id: 'mem-5', is_guest: false, is_active: true, full_name: 'Paolo Lim' },
      ],
      teams: [
        {
          id: 'team-1',
          seed: 1,
          name: 'Team Alpha',
          entry_ids: ['en-1', 'en-2'],
          players: [
            { member_id: 'mem-1', entry_id: 'en-1', full_name: 'Mia Member', nickname: null, photo_url: null },
            { member_id: 'mem-2', entry_id: 'en-2', full_name: 'Jonah Cruz', nickname: null, photo_url: null },
          ],
        },
      ],
    }

    vi.mocked(api.clubTournament).mockResolvedValueOnce(rrSetupDetail)
    vi.mocked(api.upsertTournamentTeam).mockImplementationOnce(async (input) => ({
      ...rrSetupDetail,
      teams: [
        ...rrSetupDetail.teams,
        {
          id: 'team-2',
          seed: 2,
          name: 'Auto Pair',
          entry_ids: [input.entry_1_id, input.entry_2_id!],
          players: [],
        },
      ],
    }))

    render(
      <MemoryRouter initialEntries={['/admin/tournaments/t-bracket']}>
        <Routes>
          <Route path="/admin/tournaments/:tournamentId" element={<AdminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const autoPairBtn = await screen.findByRole('button', { name: /Auto-pair remaining/i })
    await user.click(autoPairBtn)

    await waitFor(() => expect(api.upsertTournamentTeam).toHaveBeenCalledTimes(1))
    const [callInput, callSlug] = vi.mocked(api.upsertTournamentTeam).mock.calls[0]
    expect(callSlug).toBe('rally-point-gensan')
    expect(callInput.tournament_id).toBe('t-bracket')
    expect(callInput.team_name).toBeNull()
    expect(['en-3', 'en-4', 'en-5']).toContain(callInput.entry_1_id)
    expect(['en-3', 'en-4', 'en-5']).toContain(callInput.entry_2_id)
    expect(callInput.entry_1_id).not.toBe(callInput.entry_2_id)

    expect(await screen.findByText(/Auto Pair/i)).toBeInTheDocument()
    expect(screen.getByText(/Paired 1 team \(1 player left unassigned\)\./i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Auto-pair remaining/i })).not.toBeInTheDocument()
  })

  it('lets platform superadmin manage Open Play and Tournaments per club via Club picker', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-sa', email: 'superadmin@brinely.info', full_name: 'Morgan Superadmin', role: 'superadmin', created_at: '2026-01-01' }
    auth.activeClub = null

    const saClubs = [
      { club_id: 'club-gensan', name: 'Rally Point Gensan', slug: 'rally-point-gensan', status: 'active' },
      { club_id: 'club-davao', name: 'Rally Point Davao', slug: 'rally-point-davao', status: 'active' },
    ]
    vi.mocked(api.platformClubs).mockResolvedValue(saClubs as never)
    vi.mocked(api.platformOpenPlayOptions).mockResolvedValue({ venues, courts })
    vi.mocked(api.platformListOpenPlays).mockResolvedValue([])
    vi.mocked(api.platformCreateOpenPlay).mockResolvedValue({
      id: 'op-sa-1',
      club_id: 'club-davao',
      venue_id: 'v-1',
      court_id: 'c-1',
      title: 'Evening Open Play',
      start_at: '2026-12-20T10:00:00.000Z',
      end_at: '2026-12-20T12:00:00.000Z',
      capacity: 8,
      fee: 250,
      skill_level: 'all',
      status: 'open',
      created_at: '2026-12-18T00:00:00Z',
    })

    const opView = render(
      <MemoryRouter initialEntries={['/superadmin/open']}>
        <Routes>
          <Route path="/superadmin/open" element={<SuperadminOpenPlay />} />
        </Routes>
      </MemoryRouter>,
    )

    const clubSelect = await screen.findByLabelText('Club')
    await user.selectOptions(clubSelect, 'club-davao')
    await waitFor(() => expect(api.platformListOpenPlays).toHaveBeenCalledWith('club-davao', true, 'v-1'))
    await user.click(await screen.findByRole('button', { name: /New session/i }))
    await user.click(screen.getByRole('button', { name: /Publish session/i }))
    await waitFor(() =>
      expect(api.platformCreateOpenPlay).toHaveBeenCalledWith('club-davao', expect.objectContaining({ title: 'Evening Open Play' })),
    )
    opView.unmount()

    vi.mocked(api.listClubTournaments).mockResolvedValue([{ ...bracketSummary, club_id: 'club-davao' }])
    vi.mocked(api.listClubTournamentEvents).mockResolvedValue([])
    vi.mocked(api.platformTournamentRoster).mockResolvedValue(roster)
    vi.mocked(api.clubTournament).mockResolvedValue({
      ...bracketDetail,
      club: { id: 'club-davao', slug: 'rally-point-davao', name: 'Rally Point Davao' },
      tournament: { ...bracketSummary, club_id: 'club-davao', status: 'setup', team_mode: 'fixed' },
      registrations: [],
      can_score: true,
      can_manage: true,
    })

    const tourListView = render(
      <MemoryRouter initialEntries={['/superadmin/tournaments?club=club-davao']}>
        <Routes>
          <Route path="/superadmin/tournaments" element={<SuperadminTournaments />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Sunday Bracket')).toBeInTheDocument()
    const cardLink = screen.getByRole('link', { name: /Sunday Bracket/i })
    expect(cardLink).toHaveAttribute('href', '/superadmin/tournaments/t-bracket?club=club-davao')
    tourListView.unmount()

    const detailView = render(
      <MemoryRouter initialEntries={['/superadmin/tournaments/t-bracket?club=club-davao']}>
        <Routes>
          <Route path="/superadmin/tournaments/:tournamentId" element={<SuperadminTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Setup controls/i)).toBeInTheDocument()
    expect(api.platformTournamentRoster).toHaveBeenCalledWith('club-davao')
    detailView.unmount()
  })

  it('shows Promote and Reject on offered registrations and enforces 2-80 char payment references', async () => {
    const user = userEvent.setup()
    auth.user = { id: 'u-staff', email: 'staff@brinely.info', full_name: 'Sam Staff', role: 'staff', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'staff' }

    const offeredReg = {
      id: 'reg-offered-1',
      club_id: 'club-gensan',
      tournament_id: 't-bracket',
      member_id: 'mem-2',
      member_name: 'Jonah Cruz',
      member_code: 'BR-1002',
      is_free_agent: false,
      status: 'offered' as const,
      fee_amount: 325,
      platform_fee_php: 25,
      offer_expires_at: new Date(Date.now() + 3600000).toISOString(),
      created_at: '2026-12-20T00:00:00Z',
    }
    const staffOfferedDetail: TournamentDetail = {
      ...bracketDetail,
      tournament: {
        ...bracketSummary,
        status: 'setup',
        registration_open: true,
        fee_mode: 'per_player',
        entry_fee_php: 300,
        platform_fee_php: 25,
        max_entries: 4,
      },
      registrations: [offeredReg],
      can_manage: false,
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(staffOfferedDetail)
    vi.mocked(api.listTournamentRegistrations).mockResolvedValueOnce([offeredReg])

    const staffView = render(
      <MemoryRouter initialEntries={['/staff/tournaments/t-bracket']}>
        <Routes>
          <Route path="/staff/tournaments/:tournamentId" element={<StaffTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/Offer ends in/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Promote' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument()
    staffView.unmount()

    // Member payment reference rejects 1-char value
    auth.user = { id: 'u-member', email: 'member@brinely.info', full_name: 'Mia Member', role: 'member', created_at: '2026-01-01' }
    auth.activeClub = { club_id: 'club-gensan', slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'member' }
    const memberPendingDetail: TournamentDetail = {
      ...staffOfferedDetail,
      registrations: [],
      payment_methods: [{ id: 'pm-1', label: 'GCash', account_name: 'Rally Point', account_number: '09171234567', qr_url: null }],
      my_registration: {
        ...offeredReg,
        id: 'reg-pay-1',
        status: 'pending_payment',
        hold_expires_at: new Date(Date.now() + 600000).toISOString(),
        offer_expires_at: null,
      },
    }
    vi.mocked(api.clubTournament).mockResolvedValueOnce(memberPendingDetail)
    vi.mocked(api.submitTournamentPayment).mockClear()

    render(
      <MemoryRouter initialEntries={['/member/tournaments/t-bracket']}>
        <Routes>
          <Route path="/member/tournaments/:tournamentId" element={<MemberTournamentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Pay & submit reference/i }))
    const dialog = await screen.findByRole('dialog')
    const refInput = within(dialog).getByLabelText(/Payment reference number/i)
    expect(refInput).toHaveAttribute('maxLength', '80')
    await user.type(refInput, '1')
    await user.click(within(dialog).getByRole('button', { name: /Submit payment reference/i }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/2 to 80 characters/i)
    expect(api.submitTournamentPayment).not.toHaveBeenCalled()
  })
})
