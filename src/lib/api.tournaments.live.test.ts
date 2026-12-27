import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { clubAwareFetch, setActiveClubId, setPlatformScopeClubId } from './clubContext'

const live = vi.hoisted(() => {
  const rpc = vi.fn(async (_name: string, _args?: Record<string, unknown>) => ({
    data: null as unknown,
    error: null as unknown,
  }))
  const getPublicUrl = vi.fn((path: string) => ({
    data: { publicUrl: `https://cdn.example/member-photos/${path}` },
  }))
  const channel = vi.fn((_name: string) => ({
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn((cb?: (status: string) => void) => {
      cb?.('SUBSCRIBED')
      return {}
    }),
    send: vi.fn().mockResolvedValue('ok'),
  }))
  const removeChannel = vi.fn().mockResolvedValue('ok')
  return { rpc, getPublicUrl, channel, removeChannel }
})

vi.mock('./supabase', () => ({
  isDemoMode: false,
  supabase: {
    rpc: live.rpc,
    channel: live.channel,
    removeChannel: live.removeChannel,
    storage: {
      from: () => ({
        getPublicUrl: live.getPublicUrl,
      }),
    },
  },
}))

const sampleSummary = {
  id: 'tour-1',
  club_id: 'club-1',
  venue_id: 'v-1',
  venue_name: 'Main Hall',
  title: 'Sunday Doubles',
  format: 'single_elimination',
  team_size: '2',
  status: 'live',
  counts_for_leaderboard: true,
  scheduled_at: null,
  notes: null,
  started_at: '2026-11-26T00:00:00Z',
  completed_at: null,
  created_at: '2026-11-26T00:00:00Z',
  player_count: '4',
  team_count: '2',
  active_matches: '1',
  completed_matches: '0',
  total_matches: '1',
  champion_label: null,
}

const sampleDetail = {
  club: { id: 'club-1', slug: 'rally-point-gensan', name: 'Rally Point Gensan' },
  tournament: sampleSummary,
  players: [{ member_id: 'm1', full_name: 'Mia Member', nickname: 'Mia', photo_path: 'u1/a.webp' }],
  teams: [{
    id: 'team-1',
    seed: '1',
    name: 'Mia / Jonah',
    players: [{ member_id: 'm1', full_name: 'Mia Member', nickname: 'Mia', photo_path: 'u1/a.webp' }],
  }],
  matches: [{
    id: 'tm-1',
    tournament_id: 'tour-1',
    round_number: '1',
    match_order: '1',
    round_label: 'Finals',
    court_id: 'c-1',
    court_name: 'Court A',
    team_a_id: 'team-1',
    team_b_id: 'team-2',
    team_a_name: 'Mia / Jonah',
    team_b_name: 'Kyla / Paolo',
    team_a_seed: '1',
    team_b_seed: '2',
    team_a_players: [{ member_id: 'm1', full_name: 'Mia Member', nickname: 'Mia', photo_path: 'u1/a.webp' }],
    team_b_players: [{ member_id: 'm2', full_name: 'Jonah Cruz', nickname: null, photo_path: null }],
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
    rank: '1',
    member_id: 'm1',
    full_name: 'Mia Member',
    nickname: 'Mia',
    photo_path: 'u1/a.webp',
    points: '0',
    wins: '0',
    losses: '0',
    games_played: '0',
    win_pct: '0',
    score_diff: '0',
    streak: '0',
  }],
  scorers: [],
  can_score: true,
  can_manage: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  setActiveClubId('club-1')
})

describe('club tournaments (live adapter)', () => {
  it('fetches public tournament list & detail and normalizes photo_url and numbers', async () => {
    live.rpc.mockResolvedValueOnce({ data: [sampleSummary], error: null })
    const list = await api.listPublicClubTournaments('rally-point-gensan', 10)
    expect(live.rpc).toHaveBeenCalledWith('list_public_club_tournaments', { p_slug: 'rally-point-gensan', p_limit: 10 })
    expect(list?.[0]).toMatchObject({ team_size: 2, player_count: 4, team_count: 2 })

    live.rpc.mockResolvedValueOnce({ data: sampleDetail, error: null })
    const detail = await api.publicTournament('rally-point-gensan', 'tour-1')
    expect(live.rpc).toHaveBeenCalledWith('get_public_tournament', { p_slug: 'rally-point-gensan', p_tournament_id: 'tour-1' })
    expect(detail?.players[0].photo_url).toBe('https://cdn.example/member-photos/u1/a.webp')
    expect(detail?.matches[0].round_number).toBe(1)

    // Missing function degrades gracefully
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await expect(api.listPublicClubTournaments('rally-point-gensan')).resolves.toEqual([])
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await expect(api.publicTournament('rally-point-gensan', 'tour-1')).resolves.toBeNull()
  })

  it('calls admin & scorer tournament RPCs with exact parameter names and emits live pulse', async () => {
    live.rpc.mockResolvedValue({ data: sampleDetail, error: null })

    await api.createTournament({
      title: 'Sunday Doubles',
      format: 'single_elimination',
      team_size: 2,
      player_ids: ['m1', 'm2', 'm3', 'm4'],
    }, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_create_tournament', expect.objectContaining({
      p_title: 'Sunday Doubles',
      p_format: 'single_elimination',
      p_team_size: 2,
      p_counts_for_leaderboard: true,
      p_player_ids: ['m1', 'm2', 'm3', 'm4'],
    }))

    await api.setTournamentPlayers('tour-1', ['m1', 'm2'], 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_set_tournament_players', { p_tournament_id: 'tour-1', p_player_ids: ['m1', 'm2'] })

    await api.generateTournamentDraw('tour-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_generate_tournament_draw', { p_tournament_id: 'tour-1' })

    await api.startTournament('tour-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_start_tournament', { p_tournament_id: 'tour-1' })

    live.rpc.mockResolvedValueOnce({ data: null, error: null })
    await api.setTournamentScorer('tour-1', 'u-staff', true, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_set_tournament_scorer', {
      p_tournament_id: 'tour-1',
      p_user_id: 'u-staff',
      p_can_score: true,
    })

    await api.drawTournamentQueueMatch('tour-1', 'c-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('staff_draw_tournament_queue_match', { p_tournament_id: 'tour-1', p_court_id: 'c-1' })

    await api.assignTournamentMatchCourt('tour-1', 'tm-1', 'c-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('staff_assign_tournament_match_court', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_court_id: 'c-1',
    })

    await api.cancelTournamentQueueMatch('tour-1', 'tm-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('staff_cancel_tournament_queue_match', { p_tournament_id: 'tour-1', p_match_id: 'tm-1' })

    await api.scoreTournamentMatch({
      tournament_id: 'tour-1',
      match_id: 'tm-1',
      winner_side: 'a',
      score_a: 11,
      score_b: 7,
      court_id: 'c-1',
    }, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('staff_score_tournament_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_winner_side: 'a',
      p_score_a: 11,
      p_score_b: 7,
      p_court_id: 'c-1',
    })

    await api.completeTournament('tour-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_complete_tournament', { p_tournament_id: 'tour-1' })

    await api.cancelTournament('tour-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_cancel_tournament', { p_tournament_id: 'tour-1' })

    expect(live.channel).toHaveBeenCalledWith('club-live:club-1')
    expect(live.channel).toHaveBeenCalledWith('club-live:rally-point-gensan')
  })
})

describe('tournaments across clubs (live adapter)', () => {
  beforeEach(() => {
    live.rpc.mockReset()
  })

  it('asks list_public_tournaments for every club and keeps each club', async () => {
    live.rpc.mockResolvedValueOnce({
      data: [
        { ...sampleSummary, club: { slug: 'rally-point-gensan', name: 'Rally Point Gensan', city: 'General Santos' } },
        { ...sampleSummary, id: 'tour-2', club: { slug: 'second-club', name: 'Second Club' } },
        { ...sampleSummary, id: 'tour-broken', club: null },
      ],
      error: null,
    })
    const rows = await api.listPublicTournaments('live', 12)
    expect(live.rpc).toHaveBeenCalledWith('list_public_tournaments', { p_status: 'live', p_limit: 12 })
    expect(rows.map((row) => row.id)).toEqual(['tour-1', 'tour-2'])
    expect(rows[0].club).toEqual({ slug: 'rally-point-gensan', name: 'Rally Point Gensan', city: 'General Santos' })
    expect(rows[1].club).toEqual({ slug: 'second-club', name: 'Second Club', city: null })
    expect(rows[0].team_size).toBe(2)
    expect(rows[0].player_count).toBe(4)
  })

  it('returns an empty list until the function is on the server, and raises other errors', async () => {
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await expect(api.listPublicTournaments()).resolves.toEqual([])
    expect(live.rpc).toHaveBeenLastCalledWith('list_public_tournaments', { p_status: null, p_limit: 30 })
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'Unknown tournament status' } })
    await expect(api.listPublicTournaments('live')).rejects.toMatchObject({ code: '22023' })
  })
})

describe('tournament result corrections (live adapter)', () => {
  beforeEach(() => {
    live.rpc.mockReset()
  })

  it('calls staff_void_tournament_match and returns the updated tournament', async () => {
    live.rpc.mockResolvedValueOnce({ data: { ...sampleDetail }, error: null })
    const detail = await api.undoTournamentMatch('tour-1', 'm-1', 'Wrong winner')
    expect(live.rpc).toHaveBeenCalledWith('staff_void_tournament_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'm-1',
      p_reason: 'Wrong winner',
    })
    expect(detail.tournament.id).toBe('tour-1')
  })

  it('passes refusals through', async () => {
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'Only a finished match can be undone' } })
    await expect(api.undoTournamentMatch('tour-1', 'm-1')).rejects.toMatchObject({ code: '22023' })
    expect(live.rpc).toHaveBeenLastCalledWith('staff_void_tournament_match', { p_tournament_id: 'tour-1', p_match_id: 'm-1', p_reason: null })
  })
})

describe('Phase 1 tournament events, formats & Best-of-3 (live adapter)', () => {
  beforeEach(() => {
    live.rpc.mockReset()
  })

  it('routes v2 tournament creation and Best-of-3 scoring to v2 RPCs', async () => {
    live.rpc.mockResolvedValueOnce({ data: { ...sampleDetail }, error: null })
    await api.createTournament({
      title: 'Swiss Masters',
      format: 'swiss',
      team_size: 2,
      team_mode: 'fixed',
      match_format: 'best_of_3',
      swiss_rounds: 4,
    }, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenCalledWith('admin_create_tournament_v2', expect.objectContaining({
      p_title: 'Swiss Masters',
      p_format: 'swiss',
      p_team_mode: 'fixed',
      p_match_format: 'best_of_3',
      p_swiss_rounds: 4,
    }))

    live.rpc.mockResolvedValueOnce({ data: { ...sampleDetail }, error: null })
    await api.scoreTournamentMatch({
      tournament_id: 'tour-1',
      match_id: 'tm-1',
      winner_side: 'a',
      set_scores: [{ a: 11, b: 8 }, { a: 11, b: 6 }],
    })
    expect(live.rpc).toHaveBeenCalledWith('staff_score_tournament_match_v2', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_winner_side: 'a',
      p_score_a: null,
      p_score_b: null,
      p_set_scores: [{ a: 11, b: 8 }, { a: 11, b: 6 }],
      p_court_id: null,
      p_is_walkover: false,
    })
  })

  it('calls event, guest, team, seed, pool/swiss progression, and live edit RPCs and handles missing event RPCs cleanly', async () => {
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await expect(api.listPublicTournamentEvents()).resolves.toEqual([])

    const sampleEvent = {
      id: 'ev-1',
      club_id: 'club-1',
      title: 'Club Open',
      status: 'setup',
      created_at: '2026-12-17T00:00:00Z',
      division_count: '1',
      total_players: '4',
    }
    live.rpc.mockResolvedValueOnce({
      data: { club: sampleDetail.club, event: sampleEvent, divisions: [sampleSummary], can_manage: true },
      error: null,
    })
    const createdEv = await api.createTournamentEvent({
      title: 'Club Open',
      divisions: [{ division_label: 'Open Doubles', format: 'pools_knockout', team_size: 2 }],
    })
    expect(createdEv.event.division_count).toBe(1)
    expect(createdEv.divisions[0].team_size).toBe(2)

    live.rpc.mockResolvedValue({ data: { ...sampleDetail }, error: null })
    await api.addTournamentGuest('tour-1', 'Walk-in Leo')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_add_tournament_guest', { p_tournament_id: 'tour-1', p_guest_name: 'Walk-in Leo' })

    await api.reorderTournamentSeeds('tour-1', ['t2', 't1'])
    expect(live.rpc).toHaveBeenLastCalledWith('admin_reorder_tournament_seeds', { p_tournament_id: 'tour-1', p_team_ids: ['t2', 't1'] })

    await api.advancePoolsToKnockout('tour-1')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_advance_pools_to_knockout', { p_tournament_id: 'tour-1' })

    await api.generateNextSwissRound('tour-1')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_generate_next_swiss_round', { p_tournament_id: 'tour-1' })

    await api.substituteTournamentPlayer({ tournament_id: 'tour-1', team_id: 'team-1', old_entry_id: 'e-1', new_guest_name: 'Sub' })
    expect(live.rpc).toHaveBeenLastCalledWith('admin_substitute_tournament_player', {
      p_tournament_id: 'tour-1',
      p_team_id: 'team-1',
      p_old_entry_id: 'e-1',
      p_new_member_id: null,
      p_new_guest_name: 'Sub',
    })

    await api.swapUnplayedMatchTeams('tour-1', 'team-1', 'team-2')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_swap_unplayed_match_teams', {
      p_tournament_id: 'tour-1',
      p_team_id_1: 'team-1',
      p_team_id_2: 'team-2',
    })

    await api.setTeamWalkover('tour-1', 'team-1')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_set_team_walkover', { p_tournament_id: 'tour-1', p_team_id: 'team-1' })
  })

  it('calls Phase 2 registration and payment RPCs and normalizes fee_amount and payment_methods', async () => {
    const sampleReg = {
      id: 'reg-1',
      club_id: 'club-1',
      tournament_id: 'tour-1',
      member_id: 'm1',
      member_name: 'Mia Member',
      member_code: 'BR-1001',
      is_free_agent: false,
      status: 'pending_payment',
      fee_amount: '600.00',
      waitlist_position: null,
      created_at: '2026-12-17T00:00:00Z',
    }
    live.rpc.mockResolvedValueOnce({
      data: {
        ...sampleDetail,
        my_registration: sampleReg,
        payment_methods: [
          { id: 'pm-1', label: 'GCash', account_name: 'Gensan', account_number: '0917', qr_path: 'qr/gcash.webp' },
        ],
        registrations: [sampleReg],
      },
      error: null,
    })

    const detail = await api.updateTournamentRegistrationSettings({
      tournament_id: 'tour-1',
      registration_open: true,
      max_entries: 16,
      fee_mode: 'per_team',
      entry_fee_php: 600,
    }, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_update_tournament_registration_settings', {
      p_tournament_id: 'tour-1',
      p_registration_open: true,
      p_registration_opens_at: null,
      p_registration_closes_at: null,
      p_max_entries: 16,
      p_entry_fee_php: 600,
      p_fee_mode: 'per_team',
      p_waitlist_enabled: true,
      p_allow_free_agents: true,
    })
    expect(detail.my_registration?.fee_amount).toBe(600)
    expect(detail.payment_methods?.[0].qr_url).toBe('https://cdn.example/member-photos/qr/gcash.webp')
    expect(detail.registrations?.[0].fee_amount).toBe(600)

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, tournament: sampleSummary }, error: null })
    const regRes = await api.registerForTournament({
      tournament_id: 'tour-1',
      mode: 'partner_code',
      partner_member_code: 'BR-1002',
      team_name: 'Duo',
    })
    expect(live.rpc).toHaveBeenLastCalledWith('member_register_for_tournament', {
      p_tournament_id: 'tour-1',
      p_mode: 'partner_code',
      p_partner_member_code: 'BR-1002',
      p_team_name: 'Duo',
    })
    expect(regRes.registration.fee_amount).toBe(600)

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, tournament: sampleSummary }, error: null })
    await api.joinTournamentInvite('TM-ABC123')
    expect(live.rpc).toHaveBeenLastCalledWith('member_join_tournament_invite', { p_invite_code: 'TM-ABC123' })

    live.rpc.mockResolvedValueOnce({ data: { ...sampleReg, status: 'awaiting_confirmation' }, error: null })
    await api.submitTournamentPayment('reg-1', 'REF-9911', 'pm-1')
    expect(live.rpc).toHaveBeenLastCalledWith('member_submit_tournament_payment', {
      p_registration_id: 'reg-1',
      p_payment_reference: 'REF-9911',
      p_payment_method_id: 'pm-1',
    })

    live.rpc.mockResolvedValueOnce({ data: { ...sampleReg, status: 'cancelled' }, error: null })
    await api.withdrawTournamentRegistration('reg-1')
    expect(live.rpc).toHaveBeenLastCalledWith('member_withdraw_tournament_registration', { p_registration_id: 'reg-1' })

    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await expect(api.myTournamentRegistrations()).resolves.toEqual([])

    live.rpc.mockResolvedValueOnce({ data: [sampleReg], error: null })
    const regList = await api.listTournamentRegistrations('tour-1')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_list_tournament_registrations', { p_tournament_id: 'tour-1' })
    expect(regList[0].fee_amount).toBe(600)

    live.rpc.mockResolvedValueOnce({ data: { registration: { ...sampleReg, status: 'confirmed' }, detail: sampleDetail }, error: null })
    await api.decideTournamentRegistration('reg-1', 'confirm')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_decide_tournament_registration', {
      p_registration_id: 'reg-1',
      p_decision: 'confirm',
      p_reason: null,
    })

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, detail: sampleDetail }, error: null })
    await api.pairTournamentFreeAgents('tour-1', 'reg-1', 'reg-2', 'Paired')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_pair_tournament_free_agents', {
      p_tournament_id: 'tour-1',
      p_reg_1_id: 'reg-1',
      p_reg_2_id: 'reg-2',
      p_team_name: 'Paired',
    })
  })

  it('calls Phase 3 live scoreboard RPCs, emits live updates, and handles missing public scoreboard RPC gracefully', async () => {
    const liveMatchPayload = {
      id: 'tm-1',
      tournament_id: 'tour-1',
      round_number: '1',
      match_order: '1',
      round_label: 'Finals',
      team_a_players: [{ member_id: 'm1', full_name: 'Mia Member', nickname: null, photo_path: 'p/mia.webp' }],
      team_b_players: [{ member_id: 'm2', full_name: 'Jonah Cruz', nickname: null, photo_path: null }],
      status: 'playing',
      created_at: '2026-12-17T00:00:00Z',
      live_scoring_mode: 'side_out',
      live_target_points: '15',
      live_win_by_two: true,
      live_score_a: '7',
      live_score_b: '5',
      live_set_number: '2',
      live_sets_a: '1',
      live_sets_b: '0',
      live_completed_sets: [{ a: '15', b: '12' }],
      live_serving_side: 'b',
      live_server_number: '2',
      live_history_count: '4',
      is_featured_on_tv: 1,
    }
    live.rpc.mockResolvedValue({
      data: { ...sampleDetail, matches: [liveMatchPayload] },
      error: null,
    })

    const started = await api.startLiveMatch({
      tournament_id: 'tour-1',
      match_id: 'tm-1',
      scoring_mode: 'side_out',
      target_points: 15,
      win_by_two: true,
      serving_side: 'b',
      court_id: 'c-1',
    }, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_start_live_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_scoring_mode: 'side_out',
      p_target_points: 15,
      p_win_by_two: true,
      p_serving_side: 'b',
      p_court_id: 'c-1',
    })
    expect(started.matches[0]).toMatchObject({
      live_target_points: 15,
      live_score_a: 7,
      live_score_b: 5,
      live_set_number: 2,
      live_sets_a: 1,
      live_sets_b: 0,
      live_completed_sets: [{ a: 15, b: 12 }],
      live_server_number: 2,
      live_history_count: 4,
      is_featured_on_tv: true,
    })
    expect(started.matches[0].team_a_players[0].photo_url).toBe('https://cdn.example/member-photos/p/mia.webp')
    expect(live.channel).toHaveBeenCalledWith('club-live:club-1')

    await api.recordLivePoint('tour-1', 'tm-1', 'rally_a', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_record_live_point', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_action: 'rally_a',
    })

    await api.undoLivePoint('tour-1', 'tm-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_undo_live_point', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
    })

    await api.resetLiveMatch('tour-1', 'tm-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_reset_live_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
    })

    await api.finalizeLiveMatch('tour-1', 'tm-1', 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_finalize_live_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
    })

    await api.setFeaturedLiveMatch('tour-1', 'tm-1', true, 'rally-point-gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_set_featured_live_match', {
      p_tournament_id: 'tour-1',
      p_match_id: 'tm-1',
      p_featured: true,
    })

    live.rpc.mockResolvedValueOnce({
      data: {
        club: { id: 'club-1', slug: 'rally-point-gensan', name: 'Rally Point Gensan' },
        updated_at: '2026-12-17T01:00:00Z',
        featured_match: {
          ...liveMatchPayload,
          tournament_title: 'Gensan Open',
          format: 'single_elimination',
          team_size: '2',
        },
        live_matches: [
          {
            ...liveMatchPayload,
            tournament_title: 'Gensan Open',
            format: 'single_elimination',
            team_size: '2',
          },
        ],
        up_next: [],
        recent_results: [],
      },
      error: null,
    })
    const board = await api.publicClubLiveScoreboard('rally-point-gensan', 'v-1')
    expect(live.rpc).toHaveBeenLastCalledWith('get_public_club_live_scoreboard', {
      p_slug: 'rally-point-gensan',
      p_venue_id: 'v-1',
    })
    expect(board?.featured_match).toMatchObject({
      team_size: 2,
      live_score_a: 7,
      is_featured_on_tv: true,
    })
    expect(board?.live_matches[0].team_a_players[0].photo_url).toBe('https://cdn.example/member-photos/p/mia.webp')

    live.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'missing fn' } })
    await expect(api.publicClubLiveScoreboard('rally-point-gensan')).resolves.toBeNull()
  })

  it('calls platform open play & roster RPCs and attaches x-club-id from platformScopeClubId in clubAwareFetch', async () => {
    setActiveClubId(null)
    setPlatformScopeClubId('club-davao')

    const originalFetch = globalThis.fetch
    const mockFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }),
    )
    globalThis.fetch = mockFetch as typeof fetch
    try {
      await clubAwareFetch('https://example.supabase.co/rest/v1/rpc/list_club_tournaments', { method: 'POST' })
      const passedInit = mockFetch.mock.calls[0]?.[1]
      const sentHeaders = new Headers(passedInit?.headers)
      expect(sentHeaders.get('x-club-id')).toBe('club-davao')
    } finally {
      globalThis.fetch = originalFetch
      setPlatformScopeClubId(null)
    }

    live.rpc.mockResolvedValueOnce({
      data: [
        {
          venue_id: 'v-davao',
          venue_name: 'Davao Main',
          timezone: 'Asia/Manila',
          open_hour: 6,
          close_hour: 22,
          court_id: 'c-davao-1',
          court_name: 'Court 1',
          court_status: 'available',
          hourly_rate: '400',
          member_rate: null,
        },
      ],
      error: null,
    })
    const opts = await api.platformOpenPlayOptions('club-davao')
    expect(live.rpc).toHaveBeenLastCalledWith('club_manage_options', { p_club_id: 'club-davao' })
    expect(opts.venues).toHaveLength(1)
    expect(opts.courts[0]).toMatchObject({ id: 'c-davao-1', hourly_rate: 400 })

    live.rpc.mockResolvedValueOnce({
      data: [{ id: 'op-1', club_id: 'club-davao', title: 'Drop-in', fee: '250', capacity: '8', seats_taken: '1' }],
      error: null,
    })
    const ops = await api.platformListOpenPlays('club-davao', true, 'v-davao')
    expect(live.rpc).toHaveBeenLastCalledWith('club_manage_open_plays', {
      p_club_id: 'club-davao',
      p_include_past: true,
      p_venue_id: 'v-davao',
    })
    expect(ops[0]).toMatchObject({ id: 'op-1', fee: 250, capacity: 8, seats_taken: 1 })

    live.rpc.mockResolvedValueOnce({
      data: { id: 'op-2', club_id: 'club-davao', title: 'Friday Open Play', fee: 200, capacity: 10, seats_taken: 0 },
      error: null,
    })
    const createdOp = await api.platformCreateOpenPlay('club-davao', {
      title: 'Friday Open Play',
      venue_id: 'v-davao',
      court_id: 'c-davao-1',
      start_at: '2026-12-20T10:00:00.000Z',
      end_at: '2026-12-20T12:00:00.000Z',
      capacity: 10,
      fee: 200,
      skill_level: 'all',
    })
    expect(live.rpc).toHaveBeenLastCalledWith('club_manage_save_open_play', {
      p_club_id: 'club-davao',
      p_open_play_id: null,
      p_venue_id: 'v-davao',
      p_court_id: 'c-davao-1',
      p_title: 'Friday Open Play',
      p_start_at: '2026-12-20T10:00:00.000Z',
      p_end_at: '2026-12-20T12:00:00.000Z',
      p_capacity: 10,
      p_fee: 200,
      p_skill_level: 'all',
      p_notes: null,
      p_is_published: true,
      p_signup_deadline: null,
      p_eligibility: 'everyone',
      p_platform_fee_php: 0,
      p_waitlist_offer_minutes: 120,
      p_skill_levels: null,
      p_skill_level_other: null,
    })
    expect(createdOp.id).toBe('op-2')

    live.rpc.mockResolvedValueOnce({
      data: [{ id: 'm-1', club_id: 'club-davao', member_code: 'BR-01', full_name: 'Ana Cruz', status: 'active' }],
      error: null,
    })
    const rosterRows = await api.platformTournamentRoster('club-davao')
    expect(live.rpc).toHaveBeenLastCalledWith('club_manage_tournament_roster', { p_club_id: 'club-davao' })
    expect(rosterRows[0]).toMatchObject({ id: 'm-1', email: null, phone: null })
  })

  it('calls new open play share-link, payment, and tournament share-settings RPCs', async () => {
    const sampleOp = { id: 'op-9', club_id: 'club-1', title: 'Mixer', fee: '200', platform_fee_php: '15', capacity: '8', seats_taken: '1', occupied_seats: '1' }
    const sampleReg = { id: 'opr-1', club_id: 'club-1', open_play_id: 'op-9', member_id: 'm-1', status: 'holding', fee_amount: '215', platform_fee_php: '15', created_at: '2026-12-20T00:00:00Z' }
    const samplePub = { club: { id: 'club-1', slug: 'gensan', name: 'Gensan' }, venue: null, session: sampleOp, my_registration: sampleReg, payment_methods: [] }

    live.rpc.mockResolvedValueOnce({ data: samplePub, error: null })
    const pub = await api.publicOpenPlay('gensan', 'op-9')
    expect(live.rpc).toHaveBeenLastCalledWith('get_public_open_play', { p_slug: 'gensan', p_open_play_id: 'op-9' })
    expect(pub?.session.platform_fee_php).toBe(15)

    live.rpc.mockResolvedValueOnce({ data: [sampleOp], error: null })
    await api.listMemberOpenPlays('v-1')
    expect(live.rpc).toHaveBeenLastCalledWith('list_member_open_plays', { p_venue_id: 'v-1' })

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, detail: samplePub }, error: null })
    await api.joinOpenPlayLink('op-9', 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('member_join_open_play', { p_open_play_id: 'op-9' })

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, detail: samplePub }, error: null })
    await api.claimOpenPlayOffer('op-9', 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('member_claim_open_play_offer', { p_open_play_id: 'op-9' })

    live.rpc.mockResolvedValueOnce({ data: { registration: sampleReg, detail: samplePub }, error: null })
    await api.submitOpenPlayPayment('opr-1', 'GCASH-1', null, 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('member_submit_open_play_payment', { p_registration_id: 'opr-1', p_payment_reference: 'GCASH-1', p_payment_method_id: null })

    live.rpc.mockResolvedValueOnce({ data: sampleReg, error: null })
    await api.leaveOpenPlayLink('op-9', 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('member_leave_open_play', { p_open_play_id: 'op-9' })

    live.rpc.mockResolvedValueOnce({ data: sampleReg, error: null })
    await api.decideOpenPlayRegistration('opr-1', 'confirm', null, 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_decide_open_play_registration', { p_registration_id: 'opr-1', p_decision: 'confirm', p_reason: null })

    live.rpc.mockResolvedValueOnce({ data: [], error: null })
    await api.listPendingEventPayments('v-1')
    expect(live.rpc).toHaveBeenLastCalledWith('staff_list_pending_event_payments', { p_venue_id: 'v-1' })

    live.rpc.mockResolvedValueOnce({ data: sampleDetail, error: null })
    await api.updateTournamentShareSettings({ tournament_id: 'tour-1', is_published: true, eligibility: 'members_only', platform_fee_php: 20, waitlist_offer_minutes: 60 }, 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('admin_update_tournament_share_settings', {
      p_tournament_id: 'tour-1',
      p_is_published: true,
      p_eligibility: 'members_only',
      p_platform_fee_php: 20,
      p_waitlist_offer_minutes: 60,
    })

    live.rpc.mockResolvedValueOnce({ data: { registration: { id: 'reg-1', tournament_id: 'tour-1', club_id: 'club-1', fee_amount: '320', platform_fee_php: '20', status: 'pending_payment' }, tournament: sampleSummary }, error: null })
    await api.claimTournamentOffer('reg-1', 'gensan')
    expect(live.rpc).toHaveBeenLastCalledWith('member_claim_tournament_offer', { p_registration_id: 'reg-1' })
  })
})
