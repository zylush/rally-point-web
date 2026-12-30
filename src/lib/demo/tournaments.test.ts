import { beforeEach, describe, expect, it } from 'vitest'
import { setActiveClubId, setPlatformScopeClubId } from '../clubContext'
import { demoStore } from '../demoStore'
import { load, save } from './persistence'
import { setDemoPassword } from './credentials'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID, DEMO_VENUE_ID } from '../tenant'

describe('tournaments demo operations (Phase 2)', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
    setPlatformScopeClubId(null)
  })

  it('exposes seeded live bracket & queue tournaments without private member fields', () => {
    const publicList = demoStore.listPublicClubTournaments('rally-point-gensan', 20)
    expect(publicList).not.toBeNull()
    expect(publicList!).toHaveLength(2)
    expect(publicList![0]).toMatchObject({
      id: 'tour_live_bracket',
      format: 'single_elimination',
      status: 'live',
      active_matches: 1,
      completed_matches: 1,
    })

    expect(demoStore.listPublicClubTournaments('missing-club')).toBeNull()
    expect(demoStore.publicTournament('missing-club', 'tour_live_bracket')).toBeNull()
    expect(demoStore.publicTournament('rally-point-gensan', 'missing-tournament')).toBeNull()

    const bracket = demoStore.publicTournament('rally-point-gensan', 'tour_live_bracket')!
    expect(bracket.can_score).toBe(false)
    expect(bracket.can_manage).toBe(false)
    expect(bracket.scorers).toEqual([])
    expect(bracket.teams).toHaveLength(4)
    expect(bracket.matches.find((m) => m.round_number === 2)?.round_label).toBe('Finals')

    for (const player of [...bracket.players, ...bracket.standings]) {
      const keys = Object.keys(player)
      for (const forbidden of ['email', 'phone', 'member_code', 'qr_token', 'user_id', 'notes']) {
        expect(keys).not.toContain(forbidden)
      }
    }

    const queue = demoStore.publicTournament('rally-point-gensan', 'tour_live_queue')!
    expect(queue.tournament.format).toBe('random_queue')
    expect(queue.matches.some((m) => m.round_label === 'Game 2' && m.status === 'ready')).toBe(true)
  })

  it('supports single-elimination creation, odd-doubles validation, 5-player BYE draw, reshuffle, scoring to champion, and safe voiding', () => {
    demoStore.login('member@brinely.info', 'member123')
    expect(() =>
      demoStore.createTournament({
        title: 'Member attempt',
        format: 'single_elimination',
        team_size: 1,
        player_ids: ['mem_001', 'mem_002'],
      }),
    ).toThrow(/club admins/i)

    demoStore.login('admin@brinely.info', 'admin123')

    // Rejects odd players for doubles bracket
    const badDoubles = demoStore.createTournament({
      title: 'Odd Doubles Draft',
      format: 'single_elimination',
      team_size: 2,
      player_ids: ['mem_001', 'mem_002', 'mem_003'],
    })
    expect(() => demoStore.generateTournamentDraw(badDoubles.tournament.id)).toThrow(/even number/i)
    const cancelled = demoStore.cancelTournament(badDoubles.tournament.id)
    expect(cancelled.tournament.status).toBe('cancelled')

    // Create 5-player Singles Bracket -> 8 slots -> 3 Round 1 BYEs -> 1 Round 1 match + 2 SF + 1 Finals = 4 playable games
    const fiveIds = ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005']
    const singles = demoStore.createTournament({
      title: 'Gensan Singles Cup',
      format: 'single_elimination',
      team_size: 1,
      venue_id: DEMO_VENUE_ID,
      counts_for_leaderboard: true,
      notes: '  Play to 11  ',
      player_ids: fiveIds.slice(0, 4),
    })
    expect(singles.tournament.notes).toBe('Play to 11')

    const updatedRoster = demoStore.setTournamentPlayers(singles.tournament.id, fiveIds)
    expect(updatedRoster.players).toHaveLength(5)

    const draw1 = demoStore.generateTournamentDraw(singles.tournament.id)
    expect(draw1.teams).toHaveLength(5)
    expect(draw1.matches).toHaveLength(7)
    expect(draw1.matches.filter((m) => m.status === 'bye')).toHaveLength(3)
    expect(draw1.matches.filter((m) => m.status === 'ready')).toHaveLength(2) // QF (4 vs 5) + SF2 (2 vs 3)

    // Reshuffle again before starting
    const draw2 = demoStore.generateTournamentDraw(singles.tournament.id)
    expect(draw2.teams).toHaveLength(5)

    const live = demoStore.startTournament(singles.tournament.id)
    expect(live.tournament.status).toBe('live')

    // Assign court on ready match
    const firstReady = live.matches.find((m) => m.status === 'ready')!
    const withCourt = demoStore.assignTournamentMatchCourt(singles.tournament.id, firstReady.id, 'court_1')
    expect(withCourt.matches.find((m) => m.id === firstReady.id)?.court_name).toBe('Court A')

    // Per-tournament scorer can score ONLY when granted
    demoStore.login('admin@brinely.info', 'admin123')
    // Wait: remove club-wide access from staff first to test per-tournament isolation
    demoStore.setLeaderboardScorer('user_staff', false)
    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.clubTournament(singles.tournament.id).can_score).toBe(false)
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: singles.tournament.id,
        match_id: firstReady.id,
        winner_side: 'a',
      }),
    ).toThrow(/designated scorers/i)

    demoStore.login('admin@brinely.info', 'admin123')
    demoStore.setTournamentScorer(singles.tournament.id, 'user_staff', true)

    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.clubTournament(singles.tournament.id).can_score).toBe(true)
    expect(demoStore.clubTournament('tour_live_queue').can_score).toBe(false)

    // Score every ready match through Finals
    let current = demoStore.clubTournament(singles.tournament.id)
    let guard = 0
    while (current.tournament.status === 'live' && guard < 10) {
      const next = current.matches.find((m) => m.status === 'ready')
      if (!next) break
      current = demoStore.scoreTournamentMatch({
        tournament_id: singles.tournament.id,
        match_id: next.id,
        winner_side: 'a',
        score_a: 11,
        score_b: 8,
      })
      guard += 1
    }

    expect(current.tournament.status).toBe('completed')
    expect(current.tournament.champion_label).toBeTruthy()
    expect(current.tournament.completed_matches).toBe(4)

    // Voiding a Semifinal after Finals is completed is blocked
    const sfMatch = current.matches.find((m) => m.round_number === 2 && m.status === 'completed')!
    expect(() => demoStore.voidClubMatch(sfMatch.club_match_id!, 'Invalid')).toThrow(/next round/i)

    // Voiding Finals succeeds and restores tournament back to live
    const finals = current.matches.find((m) => !m.next_match_id && m.status === 'completed')!
    demoStore.voidClubMatch(finals.club_match_id!, 'Mistap')
    const reopened = demoStore.clubTournament(singles.tournament.id)
    expect(reopened.tournament.status).toBe('live')
    expect(reopened.matches.find((m) => m.id === finals.id)?.status).toBe('ready')
  })

  it('runs random queue mixer with lowest-games fairness, late player addition, leaderboard opt-out, and club isolation', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const mixer = demoStore.createTournament({
      title: 'Friendly Random Queue',
      format: 'random_queue',
      team_size: 2,
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005', 'mem_006'],
    })

    const started = demoStore.startTournament(mixer.tournament.id)
    expect(started.tournament.status).toBe('live')
    expect(started.matches).toHaveLength(1)
    expect(started.matches[0].status).toBe('ready')

    const boardBefore = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!
    const matchesBefore = boardBefore.total_matches

    // Score Game 1 -> counts_for_leaderboard is false, so club leaderboard total_matches stays unchanged
    const afterGame1 = demoStore.scoreTournamentMatch({
      tournament_id: mixer.tournament.id,
      match_id: started.matches[0].id,
      winner_side: 'b',
      score_a: 9,
      score_b: 11,
    })
    expect(afterGame1.standings.find((s) => s.games_played === 1)?.points).toBeTruthy()
    expect(demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches).toBe(matchesBefore)

    // Draw Game 2 -> the 2 sitting players MUST be drafted into Game 2 (lowest games played = 0)
    // court_2 and court_4 hold the seeded live matches; a busy court is now refused.
    const afterDraw2 = demoStore.drawTournamentQueueMatch(mixer.tournament.id, 'court_3')
    const game2 = afterDraw2.matches.find((m) => m.match_order === 2)!
    const satOut = new Set(afterGame1.standings.filter((s) => s.games_played === 0).map((s) => s.member_id))
    expect(satOut.size).toBe(2)
    const game2Players = new Set([...game2.team_a_players, ...game2.team_b_players].map((p) => p.member_id))
    for (const id of satOut) {
      expect(game2Players.has(id)).toBe(true)
    }

    // Add a late-arriving player while live; removing an existing player fails
    expect(() => demoStore.setTournamentPlayers(mixer.tournament.id, ['mem_001'])).toThrow(/cannot be removed/i)
    const withLate = demoStore.setTournamentPlayers(mixer.tournament.id, [
      'mem_001',
      'mem_002',
      'mem_003',
      'mem_004',
      'mem_005',
      'mem_006',
      'mem_007',
    ])
    expect(withLate.players).toHaveLength(7)

    // Cannot finish while Game 2 is active
    expect(() => demoStore.completeTournament(mixer.tournament.id)).toThrow(/active court matches/i)

    // Cancel Game 2 -> finish tournament succeeds -> champion_label set
    demoStore.cancelTournamentQueueMatch(mixer.tournament.id, game2.id)
    const finished = demoStore.completeTournament(mixer.tournament.id)
    expect(finished.tournament.status).toBe('completed')
    expect(finished.tournament.champion_label).toBeTruthy()

    // Two-club isolation: Davao sees 0 Gensan tournaments
    demoStore.login('davao.admin@brinely.info', 'davao123')
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.listClubTournaments(20)).toEqual([])
    expect(() => demoStore.clubTournament(mixer.tournament.id)).toThrow(/not found/i)

    setActiveClubId(DEMO_CLUB_ID)
  })

  it('validates edge inputs, singles queues, queue voiding, and scorer revocations', () => {
    demoStore.login('admin@brinely.info', 'admin123')

    expect(() =>
      demoStore.createTournament({
        title: '   ',
        format: 'random_queue',
        team_size: 1,
      }),
    ).toThrow(/title/i)
    expect(() =>
      demoStore.createTournament({
        title: 'Bad Notes',
        format: 'random_queue',
        team_size: 1,
        notes: 'x'.repeat(245),
      }),
    ).toThrow(/240/i)
    expect(() =>
      demoStore.createTournament({
        title: 'Duplicate players',
        format: 'random_queue',
        team_size: 1,
        player_ids: ['mem_001', 'mem_001'],
      }),
    ).toThrow(/once/i)
    expect(() =>
      demoStore.createTournament({
        title: 'Foreign player',
        format: 'random_queue',
        team_size: 1,
        player_ids: ['mem_davao_001'],
      }),
    ).toThrow(/club/i)

    // Singles random queue with leaderboard enabled + voiding queued match
    const singlesQueue = demoStore.createTournament({
      title: 'Singles Mixer',
      format: 'random_queue',
      team_size: 1,
      counts_for_leaderboard: true,
      player_ids: ['mem_001', 'mem_002'],
    })
    const liveQueue = demoStore.startTournament(singlesQueue.tournament.id)
    expect(liveQueue.matches[0].round_label).toBe('Game 1')

    // Rejects drawing again when all players are busy
    expect(() => demoStore.drawTournamentQueueMatch(singlesQueue.tournament.id)).toThrow(/Not enough free players/i)

    // Rejects malformed scores
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: singlesQueue.tournament.id,
        match_id: liveQueue.matches[0].id,
        winner_side: 'a',
        score_a: 11,
        score_b: null,
      }),
    ).toThrow(/both teams/i)
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: singlesQueue.tournament.id,
        match_id: liveQueue.matches[0].id,
        winner_side: 'a',
        score_a: 7,
        score_b: 11,
      }),
    ).toThrow(/higher/i)

    const scored = demoStore.scoreTournamentMatch({
      tournament_id: singlesQueue.tournament.id,
      match_id: liveQueue.matches[0].id,
      winner_side: 'a',
    })
    expect(scored.matches[0].club_match_id).toBeTruthy()
    demoStore.voidClubMatch(scored.matches[0].club_match_id!, 'Mistap')
    expect(demoStore.clubTournament(singlesQueue.tournament.id).matches).toHaveLength(0)

    // Revoking per-tournament scorer blocks scoring
    demoStore.setLeaderboardScorer('user_staff', false)
    demoStore.setTournamentScorer(singlesQueue.tournament.id, 'user_staff', true)
    demoStore.setTournamentScorer(singlesQueue.tournament.id, 'user_staff', false)
    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.clubTournament(singlesQueue.tournament.id).can_score).toBe(false)

    // Team B advancement in single-elimination, wrong-venue court guard, and invalid transitions
    demoStore.login('admin@brinely.info', 'admin123')
    const smallSingles = demoStore.createTournament({
      title: 'Two Player Cup',
      format: 'single_elimination',
      team_size: 1,
      venue_id: DEMO_VENUE_ID,
      player_ids: ['mem_001'],
    })
    expect(() => demoStore.generateTournamentDraw(smallSingles.tournament.id)).toThrow(/at least 2/i)
    demoStore.setTournamentPlayers(smallSingles.tournament.id, ['mem_001', 'mem_002'])
    const startedSmall = demoStore.startTournament(smallSingles.tournament.id)
    expect(() => demoStore.assignTournamentMatchCourt(smallSingles.tournament.id, startedSmall.matches[0].id, 'court_3')).toThrow(/another venue/i)
    expect(() => demoStore.cancelTournamentQueueMatch(smallSingles.tournament.id, startedSmall.matches[0].id)).toThrow(/queue/i)
    const finishedSmall = demoStore.scoreTournamentMatch({
      tournament_id: smallSingles.tournament.id,
      match_id: startedSmall.matches[0].id,
      winner_side: 'b',
      score_a: 6,
      score_b: 11,
    })
    expect(finishedSmall.tournament.status).toBe('completed')
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: smallSingles.tournament.id,
        match_id: startedSmall.matches[0].id,
        winner_side: 'b',
      }),
    ).toThrow(/before scoring/i)

    // Additional guardrails: non-staff scorer, completed/cancelled edit blocks, wrong-club/missing courts, auth guards
    expect(() => demoStore.setTournamentScorer(smallSingles.tournament.id, 'user_member', true)).toThrow(/Active staff member/i)
    expect(() => demoStore.cancelTournament(smallSingles.tournament.id)).toThrow(/already ended/i)
    expect(() => demoStore.completeTournament(smallSingles.tournament.id)).toThrow(/live tournaments/i)
    expect(() => demoStore.setTournamentPlayers(smallSingles.tournament.id, ['mem_001'])).toThrow(/cannot be edited/i)

    const anotherQueue = demoStore.createTournament({
      title: 'Court Guard Test',
      format: 'random_queue',
      team_size: 1,
      venue_id: DEMO_VENUE_ID,
      player_ids: ['mem_001', 'mem_002'],
    })
    const liveAnother = demoStore.startTournament(anotherQueue.tournament.id)
    expect(() => demoStore.assignTournamentMatchCourt(anotherQueue.tournament.id, liveAnother.matches[0].id, 'missing-court')).toThrow(/not found/i)
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: anotherQueue.tournament.id,
        match_id: liveAnother.matches[0].id,
        winner_side: 'a',
        court_id: 'court_3',
      }),
    ).toThrow(/another venue/i)

    demoStore.logout()
    expect(() => demoStore.listClubTournaments()).toThrow(/Sign in/i)
    expect(() => demoStore.clubTournament('tour_live_bracket')).toThrow(/Sign in/i)

    // Already-started tournament cannot restart; cancelled tournament is hidden from public
    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.startTournament('tour_live_bracket')).toThrow(/already started/i)
    expect(() => demoStore.setTournamentScorer('missing-tour', 'user_staff', true)).toThrow(/not found/i)
    const draftCancelled = demoStore.createTournament({ title: 'To Cancel', format: 'random_queue', team_size: 1, player_ids: ['mem_001', 'mem_002'] })
    demoStore.cancelTournament(draftCancelled.tournament.id)
    expect(demoStore.publicTournament('rally-point-gensan', draftCancelled.tournament.id)).toBeNull()
  })
})

describe('tournaments across clubs (demo)', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
  })

  it('lists every active club\'s tournaments with the club, live first', () => {
    const rows = demoStore.listPublicTournaments()
    const club = demoStore.listPublicClubTournaments('rally-point-gensan', 50)!
    expect(rows.map((row) => row.id).sort()).toEqual(club.map((row) => row.id).sort())
    expect(rows.every((row) => row.club.slug === 'rally-point-gensan' && row.club.name.length > 0)).toBe(true)
    expect(rows[0].status).toBe('live')
    for (const row of rows) {
      for (const forbidden of ['email', 'phone', 'member_code', 'qr_token', 'user_id', 'created_by']) {
        expect(Object.keys(row)).not.toContain(forbidden)
      }
      expect(Object.keys(row.club).sort()).toEqual(['city', 'name', 'slug'])
    }
  })

  it('filters by status, applies the limit and refuses unknown statuses', () => {
    expect(demoStore.listPublicTournaments('live').every((row) => row.status === 'live')).toBe(true)
    expect(demoStore.listPublicTournaments('completed')).toEqual(
      demoStore.listPublicTournaments().filter((row) => row.status === 'completed'))
    expect(demoStore.listPublicTournaments(null, 1)).toHaveLength(1)
    expect(() => demoStore.listPublicTournaments('cancelled' as never)).toThrow('Unknown tournament status')
  })
})

describe('tournament review fixes (demo)', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
    demoStore.login('admin@brinely.info', 'admin123')
  })

  function startedBracket(countsForLeaderboard: boolean) {
    const created = demoStore.createTournament({
      title: countsForLeaderboard ? 'Counted Final' : 'Practice Final',
      format: 'single_elimination',
      team_size: 1,
      counts_for_leaderboard: countsForLeaderboard,
      player_ids: ['mem_005', 'mem_006'],
    })
    demoStore.generateTournamentDraw(created.tournament.id)
    const live = demoStore.startTournament(created.tournament.id)
    return { id: created.tournament.id, final: live.matches.find((m) => m.status === 'ready')! }
  }

  it('undoes a result in a tournament that does not count for the leaderboard', () => {
    const { id, final } = startedBracket(false)
    expect(() => demoStore.voidTournamentMatch(id, final.id)).toThrow('Only a finished match can be undone')
    const done = demoStore.scoreTournamentMatch({ tournament_id: id, match_id: final.id, winner_side: 'a', score_a: 11, score_b: 4 })
    expect(done.tournament.status).toBe('completed')

    const undone = demoStore.voidTournamentMatch(id, final.id, 'Wrong winner')
    expect(undone.tournament.status).toBe('live')
    expect(undone.matches.find((m) => m.id === final.id)).toMatchObject({ status: 'ready', winner_side: null, score_a: null })
  })

  it('voids a counted result on the leaderboard as well', () => {
    const before = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches
    const { id, final } = startedBracket(true)
    demoStore.scoreTournamentMatch({ tournament_id: id, match_id: final.id, winner_side: 'b', score_a: 6, score_b: 11 })
    expect(demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches).toBe(before + 1)

    const undone = demoStore.voidTournamentMatch(id, final.id)
    expect(undone.matches.find((m) => m.id === final.id)?.status).toBe('ready')
    expect(demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches).toBe(before)
  })

  it('only lets scorers undo results', () => {
    const { id, final } = startedBracket(false)
    demoStore.scoreTournamentMatch({ tournament_id: id, match_id: final.id, winner_side: 'a' })
    demoStore.login('member@brinely.info', 'member123')
    expect(() => demoStore.voidTournamentMatch(id, final.id)).toThrow(/designated scorers/i)
  })

  it('refuses a busy court and an out-of-service court', () => {
    const { id, final } = startedBracket(false)
    // court_2 holds the seeded live bracket match.
    expect(() => demoStore.assignTournamentMatchCourt(id, final.id, 'court_2')).toThrow('That court already has a match on it')
    expect(demoStore.assignTournamentMatchCourt(id, final.id, 'court_3').matches.find((m) => m.id === final.id)?.court_id).toBe('court_3')

    const db = load()
    db.courts.find((c) => c.id === 'court_1')!.status = 'maintenance'
    save(db)
    expect(() => demoStore.assignTournamentMatchCourt(id, final.id, 'court_1')).toThrow('That court is out of service')
  })

  it('allows at most 64 players', () => {
    const tooMany = Array.from({ length: 65 }, (_, i) => `mem_x${i}`)
    expect(() => demoStore.createTournament({ title: 'Too Big', format: 'random_queue', team_size: 2, player_ids: tooMany }))
      .toThrow('A tournament can have at most 64 players')
  })
})

describe('Phase 1 tournament events, formats, guests, seeding & live edits', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
    demoStore.login('admin@brinely.info', 'admin123')
  })

  it('creates multi-division events, fixed doubles teams with walk-in guests, manual seeds, Best-of-3 & Bronze match', () => {
    const ev = demoStore.createTournamentEvent({
      title: 'Gensan Open Cup',
      venue_id: DEMO_VENUE_ID,
      scheduled_at: '2026-12-20T08:00:00+08:00',
      notes: 'Annual club championship',
      divisions: [
        {
          division_label: 'Mens Doubles 3.5',
          format: 'single_elimination',
          team_size: 2,
          team_mode: 'fixed',
          match_format: 'best_of_3',
          has_third_place: true,
          counts_for_leaderboard: true,
        },
        {
          division_label: 'Open Singles',
          format: 'round_robin',
          team_size: 1,
          team_mode: 'fixed',
          match_format: 'single_game',
          counts_for_leaderboard: false,
        },
      ],
    })
    expect(ev.divisions).toHaveLength(2)
    expect(demoStore.publicTournamentEvent('rally-point-gensan', ev.event.id)?.divisions).toHaveLength(2)

    const divId = ev.divisions[0].id
    demoStore.setTournamentPlayers(divId, ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005', 'mem_006'])
    demoStore.addTournamentGuest(divId, 'Walk-in Marco')
    const withGuests = demoStore.addTournamentGuest(divId, 'Walk-in Bea')
    const entries = withGuests.entries!
    expect(entries).toHaveLength(8)

    const byMember = (mid: string) => entries.find((e) => e.member_id === mid)!.entry_id
    const guests = entries.filter((e) => e.is_guest)
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: byMember('mem_001'), entry_2_id: byMember('mem_002'), team_name: 'Seed One' })
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: byMember('mem_003'), entry_2_id: byMember('mem_004'), team_name: 'Seed Two' })
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: byMember('mem_005'), entry_2_id: byMember('mem_006'), team_name: 'Seed Three' })
    const teamed = demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: guests[0].entry_id, entry_2_id: guests[1].entry_id, team_name: 'Guest Pair' })

    const reordered = demoStore.reorderTournamentSeeds(
      divId,
      ['Guest Pair', 'Seed One', 'Seed Two', 'Seed Three'].map((n) => teamed.teams.find((t) => t.name === n)!.id),
    )
    expect(reordered.teams[0]).toMatchObject({ seed: 1, name: 'Guest Pair' })

    demoStore.generateTournamentDraw(divId)
    const live = demoStore.startTournament(divId)
    const semis = live.matches.filter((m) => m.round_number === 1 && m.status === 'ready')
    expect(semis).toHaveLength(2)

    const lbBefore = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches
    expect(() =>
      demoStore.scoreTournamentMatch({
        tournament_id: divId,
        match_id: semis[0].id,
        winner_side: 'a',
        set_scores: [{ a: 11, b: 5 }],
      }),
    ).toThrow(/2 or 3 set scores/i)

    // Semi 1 has Guest Pair -> skips club_matches leaderboard; Semi 2 has members -> records to leaderboard
    demoStore.scoreTournamentMatch({
      tournament_id: divId,
      match_id: semis[0].id,
      winner_side: 'a',
      set_scores: [{ a: 11, b: 8 }, { a: 9, b: 11 }, { a: 11, b: 6 }],
    })
    const afterSemis = demoStore.scoreTournamentMatch({
      tournament_id: divId,
      match_id: semis[1].id,
      winner_side: 'a',
      set_scores: [{ a: 11, b: 4 }, { a: 11, b: 7 }],
    })
    expect(demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!.total_matches).toBe(lbBefore + 1)

    const finals = afterSemis.matches.find((m) => m.stage === 'main' && m.round_number === 2)!
    const bronze = afterSemis.matches.find((m) => m.stage === 'third_place')!
    expect(bronze.status).toBe('ready')

    demoStore.scoreTournamentMatch({
      tournament_id: divId,
      match_id: finals.id,
      winner_side: 'a',
      set_scores: [{ a: 11, b: 5 }, { a: 11, b: 6 }],
    })
    const done = demoStore.scoreTournamentMatch({
      tournament_id: divId,
      match_id: bronze.id,
      winner_side: 'b',
      set_scores: [{ a: 8, b: 11 }, { a: 7, b: 11 }],
    })
    expect(done.tournament.status).toBe('completed')
    expect(done.tournament.champion_label).toBe('Guest Pair')
  })

  it('runs 5-player Double Elimination with BYEs, Grand Finals Reset, and undo', () => {
    const de = demoStore.createTournament({
      title: 'Double Elim 5',
      format: 'double_elimination',
      team_size: 1,
      team_mode: 'fixed',
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005'],
    })
    demoStore.generateTournamentDraw(de.tournament.id)
    let state = demoStore.startTournament(de.tournament.id)

    for (let step = 0; step < 20; step++) {
      const next = state.matches.find((m) => m.status === 'ready')
      if (!next) break
      const winnerSide = next.stage === 'grand_finals' ? 'b' : 'a'
      state = demoStore.scoreTournamentMatch({
        tournament_id: de.tournament.id,
        match_id: next.id,
        winner_side: winnerSide,
        score_a: winnerSide === 'a' ? 11 : 9,
        score_b: winnerSide === 'b' ? 11 : 6,
      })
    }

    expect(state.tournament.status).toBe('completed')
    const resetMatch = state.matches.find((m) => m.stage === 'grand_finals_reset')!
    expect(resetMatch.status).toBe('completed')

    const reopened = demoStore.voidTournamentMatch(de.tournament.id, resetMatch.id)
    expect(reopened.tournament.status).toBe('live')
    expect(reopened.matches.find((m) => m.id === resetMatch.id)?.status).toBe('ready')
  })

  it('ranks Round Robin ties by Head-to-Head and protects Pools after advancing to Knockout', () => {
    const rr = demoStore.createTournament({
      title: 'Round Robin 3',
      format: 'round_robin',
      team_size: 1,
      team_mode: 'fixed',
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003'],
    })
    let state = demoStore.startTournament(rr.tournament.id)
    const [t1, t2, t3] = state.teams.map((t) => t.id)

    for (const m of state.matches.filter((row) => row.status === 'ready')) {
      let winner: 'a' | 'b' = 'a'
      let sa = 11
      let sb = 9
      if (m.team_a_id === t3 && m.team_b_id === t1) { winner = 'a'; sa = 11; sb = 9 }
      else if (m.team_a_id === t1 && m.team_b_id === t3) { winner = 'b'; sa = 9; sb = 11 }
      else if (m.team_a_id === t3 && m.team_b_id === t2) { winner = 'a'; sa = 11; sb = 2 }
      else if (m.team_a_id === t2 && m.team_b_id === t3) { winner = 'b'; sa = 2; sb = 11 }
      else if (m.team_a_id === t2 && m.team_b_id === t1) { winner = 'a'; sa = 11; sb = 10 }
      else { winner = 'b'; sa = 10; sb = 11 }
      state = demoStore.scoreTournamentMatch({ tournament_id: rr.tournament.id, match_id: m.id, winner_side: winner, score_a: sa, score_b: sb })
    }

    expect(state.tournament.status).toBe('completed')
    expect(state.team_standings![1].team_id).toBe(t2)

    // Pools -> Knockout
    const pk = demoStore.createTournament({
      title: 'Pools Cup',
      format: 'pools_knockout',
      team_size: 1,
      team_mode: 'fixed',
      pool_count: 2,
      qualifiers_per_pool: 2,
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005', 'mem_006', 'mem_007', 'mem_008'],
    })
    let pkState = demoStore.startTournament(pk.tournament.id)
    expect(pkState.pool_standings).toHaveLength(2)

    for (const m of pkState.matches.filter((row) => row.stage === 'pool' && row.status === 'ready')) {
      pkState = demoStore.scoreTournamentMatch({ tournament_id: pk.tournament.id, match_id: m.id, winner_side: 'a', score_a: 11, score_b: 5 })
    }
    const ko = demoStore.advancePoolsToKnockout(pk.tournament.id)
    expect(ko.matches.some((m) => m.stage === 'main')).toBe(true)

    const firstPoolMatch = ko.matches.find((m) => m.stage === 'pool')!
    expect(() => demoStore.voidTournamentMatch(pk.tournament.id, firstPoolMatch.id)).toThrow(/knockout bracket has started/i)
  })

  it('runs Swiss rounds avoiding rematches and King of the Court with streak cap and paused players', () => {
    const sw = demoStore.createTournament({
      title: 'Swiss 5',
      format: 'swiss',
      team_size: 1,
      team_mode: 'fixed',
      swiss_rounds: 3,
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005'],
    })
    let swState = demoStore.startTournament(sw.tournament.id)
    expect(swState.matches.filter((m) => m.round_number === 1 && m.status === 'bye')).toHaveLength(1)

    for (const m of swState.matches.filter((row) => row.status === 'ready')) {
      swState = demoStore.scoreTournamentMatch({ tournament_id: sw.tournament.id, match_id: m.id, winner_side: 'a', score_a: 11, score_b: 7 })
    }
    const r2 = demoStore.generateNextSwissRound(sw.tournament.id)
    expect(r2.matches.filter((m) => m.round_number === 2)).toHaveLength(3)

    // King of the Court
    const kotc = demoStore.createTournament({
      title: 'Friday KOTC',
      format: 'king_of_the_court',
      team_size: 1,
      kotc_win_streak_cap: 2,
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004'],
    })
    const kLive = demoStore.startTournament(kotc.tournament.id)
    const m1 = kLive.matches.find((m) => m.status === 'ready')!
    const winnerEntry = kLive.entries!.find((e) => e.member_id === m1.team_a_players[0].member_id)!
    const pauseTarget = kLive.entries!.find((e) => e.entry_id !== winnerEntry.entry_id)!
    demoStore.toggleQueuePlayerActive(kotc.tournament.id, pauseTarget.entry_id, false)
    demoStore.scoreTournamentMatch({ tournament_id: kotc.tournament.id, match_id: m1.id, winner_side: 'a', score_a: 11, score_b: 4 })
    const m2State = demoStore.drawTournamentQueueMatch(kotc.tournament.id, null)
    const m2 = m2State.matches.find((m) => m.status === 'ready')!
    expect(m2.team_a_players[0].entry_id).toBe(winnerEntry.entry_id)
    expect((m2.match_meta as { king_streak?: number }).king_streak).toBe(1)
    expect(m2.team_b_players[0].entry_id).not.toBe(pauseTarget.entry_id)
  })

  it('supports live player substitution, unplayed swap guards, and walkover advancement', () => {
    const lv = demoStore.createTournament({
      title: 'Live Edits Open',
      format: 'single_elimination',
      team_size: 1,
      team_mode: 'fixed',
      counts_for_leaderboard: false,
      player_ids: ['mem_001', 'mem_002', 'mem_003', 'mem_004'],
    })
    demoStore.generateTournamentDraw(lv.tournament.id)
    let state = demoStore.startTournament(lv.tournament.id)
    const [t1, t2, , t4] = state.teams

    state = demoStore.swapUnplayedMatchTeams(lv.tournament.id, t1.id, t2.id)
    const m1 = state.matches.find((m) => m.round_number === 1 && m.match_order === 1)!
    const m2 = state.matches.find((m) => m.round_number === 1 && m.match_order === 2)!

    state = demoStore.scoreTournamentMatch({ tournament_id: lv.tournament.id, match_id: m1.id, winner_side: 'a', score_a: 11, score_b: 4 })
    expect(() => demoStore.swapUnplayedMatchTeams(lv.tournament.id, t2.id, t4.id)).toThrow(/played or started a match/i)

    const t2Entry = state.teams.find((t) => t.id === t2.id)!.entry_ids![0]
    state = demoStore.substituteTournamentPlayer({
      tournament_id: lv.tournament.id,
      team_id: t2.id,
      old_entry_id: t2Entry,
      new_guest_name: 'Sub Player',
    })
    expect(state.teams.find((t) => t.id === t2.id)?.name).toBe('Sub Player')
    // Completed match keeps original player label while Finals receives Sub Player
    expect(state.matches.find((m) => m.id === m1.id)?.team_a_players[0].full_name).not.toBe('Sub Player')
    expect(state.matches.find((m) => m.round_number === 2)?.team_a_players[0].full_name).toBe('Sub Player')

    const afterWo = demoStore.setTeamWalkover(lv.tournament.id, t1.id)
    expect(afterWo.matches.find((m) => m.id === m2.id)).toMatchObject({ status: 'completed', is_walkover: true })
  })

  it('supports division registration settings, auto-join, capacity waitlist, and waitlist promotion', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const ev = demoStore.createTournamentEvent({
      title: 'Gensan Signup Event',
      divisions: [
        {
          division_label: 'Free Singles Cap 2',
          format: 'round_robin',
          team_size: 1,
          team_mode: 'fixed',
          registration_open: true,
          max_entries: 2,
          fee_mode: 'free',
          waitlist_enabled: true,
        },
      ],
    })
    const divId = ev.divisions[0].id

    // Non-admin and superadmin boundaries
    demoStore.login('member@brinely.info', 'member123')
    expect(() =>
      demoStore.updateTournamentRegistrationSettings({
        tournament_id: divId,
        registration_open: false,
        fee_mode: 'free',
      }),
    ).toThrow(/club admins/i)

    demoStore.login('superadmin@brinely.info', 'superadmin123')
    expect(() =>
      demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' }),
    ).toThrow(/platform accounts/i)

    // Out-of-club signed-in player auto-joins club on self-registration
    const db = load()
    db.profiles.push({
      id: 'u_outsider',
      email: 'outsider@brinely.info',
      full_name: 'Owen Outsider',
      role: 'member',
      created_at: '2026-12-01T00:00:00Z',
    })
    save(db)
    setDemoPassword('outsider@brinely.info', 'pass123')
    demoStore.login('outsider@brinely.info', 'pass123')

    const outsiderReg = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(outsiderReg.registration.status).toBe('confirmed')
    expect(outsiderReg.registration.member_code).toMatch(/^BR-/)
    expect(outsiderReg.tournament.confirmed_slots).toBe(1)

    // 2nd player confirms; 3rd player is waitlisted
    demoStore.login('member@brinely.info', 'member123')
    const memReg = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(memReg.registration.status).toBe('confirmed')

    const db3 = load()
    db3.profiles.push({
      id: 'u_third',
      email: 'third@brinely.info',
      full_name: 'Tessa Third',
      role: 'member',
      created_at: '2026-12-01T00:00:00Z',
    })
    save(db3)
    setDemoPassword('third@brinely.info', 'pass123')
    demoStore.login('third@brinely.info', 'pass123')

    const wlReg = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(wlReg.registration.status).toBe('waitlisted')
    expect(wlReg.registration.waitlist_position).toBe(1)

    // Outsider withdraws on free division -> waitlisted player is auto-confirmed immediately
    demoStore.login('outsider@brinely.info', 'pass123')
    const withdrawn = demoStore.withdrawTournamentRegistration(outsiderReg.registration.id)
    expect(withdrawn.status).toBe('cancelled')

    demoStore.login('staff@brinely.info', 'staff123')
    const afterDetail = demoStore.clubTournament(divId)
    expect(afterDetail.registrations?.find((r) => r.id === wlReg.registration.id)?.status).toBe('confirmed')
    expect(afterDetail.entries?.some((e) => e.full_name === 'Tessa Third')).toBe(true)
  })

  it('handles paid doubles invite codes, GCash reference submission, zero-fee ledger entry, BR-code lookup, and free-agent pairing', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const ev = demoStore.createTournamentEvent({
      title: 'Paid Open Cup',
      divisions: [
        {
          division_label: 'Paid Doubles Team',
          format: 'single_elimination',
          team_size: 2,
          team_mode: 'fixed',
          registration_open: true,
          max_entries: 8,
          fee_mode: 'per_team',
          entry_fee_php: 600,
          waitlist_enabled: true,
          allow_free_agents: true,
        },
        {
          division_label: 'Free Agents Per Player',
          format: 'single_elimination',
          team_size: 2,
          team_mode: 'fixed',
          registration_open: true,
          max_entries: 8,
          fee_mode: 'per_player',
          entry_fee_php: 250,
          waitlist_enabled: true,
          allow_free_agents: true,
        },
        {
          division_label: 'Code Pair Free',
          format: 'round_robin',
          team_size: 2,
          team_mode: 'fixed',
          registration_open: true,
          fee_mode: 'free',
        },
      ],
    })
    const [paidDiv, faDiv, codeDiv] = ev.divisions

    // Ensure partner user & payment method exist in demo
    const db = load()
    db.profiles.push({
      id: 'u_partner',
      email: 'partner@brinely.info',
      full_name: 'Patty Partner',
      role: 'member',
      created_at: '2026-12-01T00:00:00Z',
    })
    db.members.push({
      id: 'mem_partner',
      club_id: DEMO_CLUB_ID,
      user_id: 'u_partner',
      member_code: 'BR-PARTNER1',
      full_name: 'Patty Partner',
      membership_type: 'standard',
      status: 'active',
      join_date: '2026-01-01',
      expiry_date: '2026-12-31',
      created_at: '2026-01-01',
    })
    const methodId = db.clubPaymentMethods?.[0]?.id ?? null
    save(db)
    setDemoPassword('partner@brinely.info', 'pass123')

    // Create invite
    demoStore.login('member@brinely.info', 'member123')
    const inv = demoStore.registerForTournament({
      tournament_id: paidDiv.id,
      mode: 'create_invite',
      team_name: 'Smash Duo',
    })
    expect(inv.registration.status).toBe('pending_partner')
    expect(inv.registration.invite_code).toMatch(/^TM-/)
    expect(() => demoStore.joinTournamentInvite(inv.registration.invite_code!)).toThrow(/own team invite/i)

    // Partner joins & submits payment
    demoStore.login('partner@brinely.info', 'pass123')
    const joined = demoStore.joinTournamentInvite(inv.registration.invite_code!)
    expect(joined.registration.status).toBe('pending_payment')
    expect(joined.registration.fee_amount).toBe(600)

    const paid = demoStore.submitTournamentPayment(joined.registration.id, 'GCASH-554433', methodId)
    expect(paid.status).toBe('awaiting_confirmation')
    expect(paid.payment_reference).toBe('GCASH-554433')

    // Public detail never leaks registrations list
    expect(demoStore.publicTournament('rally-point-gensan', paidDiv.id)?.registrations).toEqual([])

    // Staff confirms -> zero service fee ledger tx & materialized fixed team
    demoStore.login('staff@brinely.info', 'staff123')
    const confirmed = demoStore.decideTournamentRegistration(joined.registration.id, 'confirm')
    expect(confirmed.registration.status).toBe('confirmed')
    expect(confirmed.detail.teams[0].name).toBe('Smash Duo')

    const afterTx = load().transactions.find((tx) => tx.id === confirmed.registration.transaction_id)!
    expect(afterTx).toMatchObject({
      amount: 600,
      service_fee: 0,
      type: 'other',
      verification_status: 'unverified',
    })

    // Free agent pairing (per_player * 2 = 500)
    demoStore.login('member@brinely.info', 'member123')
    const fa1 = demoStore.registerForTournament({ tournament_id: faDiv.id, mode: 'free_agent' })
    demoStore.login('partner@brinely.info', 'pass123')
    const fa2 = demoStore.registerForTournament({ tournament_id: faDiv.id, mode: 'free_agent' })
    expect(demoStore.myTournamentRegistrations()).toHaveLength(2)

    demoStore.login('staff@brinely.info', 'staff123')
    const paired = demoStore.pairTournamentFreeAgents(faDiv.id, fa1.registration.id, fa2.registration.id, 'Agents United')
    expect(paired.registration.status).toBe('pending_payment')
    expect(paired.registration.fee_amount).toBe(500)

    // Partner lookup by BR-code
    demoStore.login('member@brinely.info', 'member123')
    expect(() =>
      demoStore.registerForTournament({ tournament_id: codeDiv.id, mode: 'partner_code', partner_member_code: 'BR-NOPE' }),
    ).toThrow(/member code/i)
    const codeReg = demoStore.registerForTournament({
      tournament_id: codeDiv.id,
      mode: 'partner_code',
      partner_member_code: 'BR-PARTNER1',
      team_name: 'Code Pair',
    })
    expect(codeReg.registration.status).toBe('pending_partner')
    expect(codeReg.registration.invite_code).toMatch(/^TM-[0-9A-F]{10}$/)
  })

  it('supports live Rally and Doubles Side-Out scorekeeping, role gates, court conflicts, undo, reset, TV spotlight, and void reset', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const db = load()
    const memberIds = db.members.filter((m) => m.club_id === DEMO_CLUB_ID).slice(0, 8).map((m) => m.id)
    const clubCourts = db.courts.filter((c) => c.club_id === DEMO_CLUB_ID)
    const staffRole = db.clubRoles.find((r) => r.club_id === DEMO_CLUB_ID && r.role === 'staff')!

    const created = demoStore.createTournament({
      title: 'Gensan Live Smash',
      format: 'single_elimination',
      team_size: 2,
      team_mode: 'random_pairs',
      match_format: 'single_game',
      player_ids: memberIds,
    })
    const tourId = created.tournament.id
    const started = demoStore.startTournament(tourId)
    const [m1, m2] = started.matches
    demoStore.setLeaderboardScorer(staffRole.user_id, false)

    // Member, non-scorer staff, and superadmin are blocked from live scorekeeping
    demoStore.login('member@brinely.info', 'member123')
    expect(() =>
      demoStore.startLiveMatch({ tournament_id: tourId, match_id: m1.id }),
    ).toThrow(/scorers/i)

    demoStore.login('staff@brinely.info', 'staff123')
    expect(() =>
      demoStore.startLiveMatch({ tournament_id: tourId, match_id: m1.id }),
    ).toThrow(/scorers/i)

    demoStore.login('superadmin@brinely.info', 'superadmin123')
    expect(() =>
      demoStore.startLiveMatch({ tournament_id: tourId, match_id: m1.id }),
    ).toThrow(/select a club first/i)

    // Designate staff scorer -> start Rally match on court 1
    demoStore.login('admin@brinely.info', 'admin123')
    demoStore.setTournamentScorer(tourId, staffRole.user_id, true)
    demoStore.login('staff@brinely.info', 'staff123')

    const live1 = demoStore.startLiveMatch({
      tournament_id: tourId,
      match_id: m1.id,
      scoring_mode: 'rally',
      target_points: 11,
      win_by_two: true,
      serving_side: 'a',
      court_id: clubCourts[0].id,
    })
    const m1Playing = live1.matches.find((m) => m.id === m1.id)!
    expect(m1Playing).toMatchObject({ status: 'playing', live_scoring_mode: 'rally', live_score_a: 0, live_score_b: 0 })

    // Court conflict check on another match
    expect(() =>
      demoStore.startLiveMatch({ tournament_id: tourId, match_id: m2.id, court_id: clubCourts[0].id }),
    ).toThrow(/already has a live match/i)

    // Rally point, undo, empty undo, reset
    demoStore.recordLivePoint(tourId, m1.id, 'rally_a')
    const afterB = demoStore.recordLivePoint(tourId, m1.id, 'rally_b')
    expect(afterB.matches.find((m) => m.id === m1.id)).toMatchObject({
      live_score_a: 1,
      live_score_b: 1,
      live_serving_side: 'b',
      live_history_count: 2,
    })
    const undone = demoStore.undoLivePoint(tourId, m1.id)
    expect(undone.matches.find((m) => m.id === m1.id)).toMatchObject({
      live_score_a: 1,
      live_score_b: 0,
      live_serving_side: 'a',
      live_history_count: 1,
    })
    demoStore.undoLivePoint(tourId, m1.id)
    expect(() => demoStore.undoLivePoint(tourId, m1.id)).toThrow(/Nothing to undo/i)

    const reset = demoStore.resetLiveMatch(tourId, m1.id)
    expect(reset.matches.find((m) => m.id === m1.id)).toMatchObject({ status: 'ready', live_score_a: 0, live_started_at: null })

    // Doubles Side-Out (0-0-2 start -> rally_a -> rally_b -> rally_a -> rally_b -> rally_a => 1-1 serve a #1)
    demoStore.startLiveMatch({
      tournament_id: tourId,
      match_id: m1.id,
      scoring_mode: 'side_out',
      target_points: 11,
      serving_side: 'a',
      court_id: clubCourts[0].id,
    })
    for (const act of ['rally_a', 'rally_b', 'rally_a', 'rally_b', 'rally_a'] as const) {
      demoStore.recordLivePoint(tourId, m1.id, act)
    }
    const sideOutState = demoStore.clubTournament(tourId).matches.find((m) => m.id === m1.id)!
    expect(sideOutState).toMatchObject({
      live_score_a: 1,
      live_score_b: 1,
      live_serving_side: 'a',
      live_server_number: 1,
    })

    // TV spotlight exclusivity across courts
    demoStore.setFeaturedLiveMatch(tourId, m1.id, true)
    expect(() => demoStore.setFeaturedLiveMatch(tourId, m2.id, true)).toThrow(/live match in progress/i)
    demoStore.startLiveMatch({
      tournament_id: tourId,
      match_id: m2.id,
      scoring_mode: 'rally',
      target_points: 11,
      court_id: clubCourts[1]?.id ?? null,
    })
    const featuredSwap = demoStore.setFeaturedLiveMatch(tourId, m2.id, true)
    expect(featuredSwap.matches.filter((m) => m.is_featured_on_tv).map((m) => m.id)).toEqual([m2.id])

    // Finalize M1 (rejects tie, then 2-1 completes), then void -> clears live_* fields cleanly
    expect(() => demoStore.finalizeLiveMatch(tourId, m1.id)).toThrow(/cannot be tied/i)
    demoStore.recordLivePoint(tourId, m1.id, 'rally_a')
    const finished = demoStore.finalizeLiveMatch(tourId, m1.id)
    expect(finished.matches.find((m) => m.id === m1.id)).toMatchObject({ status: 'completed', winner_side: 'a', is_featured_on_tv: false })

    const voided = demoStore.voidTournamentMatch(tourId, m1.id, 'Reset after mistake')
    expect(voided.matches.find((m) => m.id === m1.id)).toMatchObject({
      status: 'ready',
      live_score_a: 0,
      live_sets_a: 0,
      live_history_count: 0,
    })
  })

  it('handles Best-of-3 set transitions, finalize validation, leaderboard sync, and PII-free publicClubLiveScoreboard', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const db = load()
    const memberIds = db.members.filter((m) => m.club_id === DEMO_CLUB_ID).slice(0, 4).map((m) => m.id)
    const court1 = db.courts.find((c) => c.club_id === DEMO_CLUB_ID)!

    const bo3 = demoStore.createTournament({
      title: 'Best of 3 Live Cup',
      format: 'single_elimination',
      team_size: 2,
      team_mode: 'random_pairs',
      match_format: 'best_of_3',
      counts_for_leaderboard: true,
      player_ids: memberIds,
    })
    const started = demoStore.startTournament(bo3.tournament.id)
    const finals = started.matches[0]

    demoStore.startLiveMatch({
      tournament_id: bo3.tournament.id,
      match_id: finals.id,
      scoring_mode: 'rally',
      target_points: 11,
      court_id: court1.id,
    })
    demoStore.setFeaturedLiveMatch(bo3.tournament.id, finals.id, true)

    // Public TV board sees featured match live while logged out (or as visitor)
    demoStore.logout()
    const liveTv = demoStore.publicClubLiveScoreboard('rally-point-gensan')!
    expect(liveTv).not.toBeNull()
    expect(liveTv.featured_match?.id).toBe(finals.id)
    expect(liveTv.live_matches.some((m) => m.id === finals.id)).toBe(true)
    expect(demoStore.publicClubLiveScoreboard('rally-point-gensan', 'missing-venue-id')?.live_matches).toEqual([])
    expect(demoStore.publicClubLiveScoreboard('no-such-club')).toBeNull()
    expect(JSON.stringify(liveTv)).not.toMatch(/email|member_code|payment_reference|live_scorer_id|brinely\.info|RP-|BR-/)

    // Admin finishes Set 1 (2-1), verifies premature finalize rejection, then wins Set 2 (2-0)
    demoStore.login('admin@brinely.info', 'admin123')
    demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'rally_a')
    demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'rally_a')
    demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'rally_b')
    const set2 = demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'end_set')
    expect(set2.matches[0]).toMatchObject({
      live_sets_a: 1,
      live_sets_b: 0,
      live_set_number: 2,
      live_score_a: 0,
      live_score_b: 0,
      live_completed_sets: [{ a: 2, b: 1 }],
    })
    expect(() => demoStore.finalizeLiveMatch(bo3.tournament.id, finals.id)).toThrow(/win 2 sets/i)

    demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'rally_a')
    demoStore.recordLivePoint(bo3.tournament.id, finals.id, 'rally_a')
    const completed = demoStore.finalizeLiveMatch(bo3.tournament.id, finals.id)
    expect(completed.matches[0]).toMatchObject({
      status: 'completed',
      winner_side: 'a',
      set_scores: [{ a: 2, b: 1 }, { a: 2, b: 0 }],
      is_featured_on_tv: false,
    })
    expect(completed.matches[0].club_match_id).toBeTruthy()
    expect(completed.tournament.status).toBe('completed')

    const afterTv = demoStore.publicClubLiveScoreboard('rally-point-gensan')!
    expect(afterTv.featured_match).toBeNull()
    expect(afterTv.recent_results.some((m) => m.id === finals.id)).toBe(true)
  })

  it('allows audited superadmin open play & tournament management across clubs while enforcing boundaries', () => {
    // Member and club admin cannot call platform* open play or roster helpers
    demoStore.login('member@brinely.info', 'member123')
    expect(() => demoStore.platformOpenPlayOptions(DEMO_CLUB_ID)).toThrow(/platform access/i)
    expect(() => demoStore.platformListOpenPlays(DEMO_CLUB_ID)).toThrow(/platform access/i)

    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.platformTournamentRoster(DEMO_CLUB_ID)).toThrow(/platform access/i)

    // Superadmin without explicit club scope is refused on tournament read & write
    demoStore.login('superadmin@brinely.info', 'superadmin123')
    setPlatformScopeClubId(null)
    expect(() => demoStore.listClubTournaments(20)).toThrow(/select a club first/i)
    expect(() =>
      demoStore.createTournament({
        title: 'Blocked Without Club',
        format: 'round_robin',
        team_size: 2,
      }),
    ).toThrow(/select a club first/i)

    // Pick Davao club explicitly and verify PII-free roster + Open Play + Tournament lifecycle + audit
    setPlatformScopeClubId(DEMO_DAVAO_CLUB_ID)
    const opts = demoStore.platformOpenPlayOptions(DEMO_DAVAO_CLUB_ID)
    expect(opts.venues.length).toBeGreaterThan(0)
    const createdOp = demoStore.platformCreateOpenPlay(DEMO_DAVAO_CLUB_ID, {
      title: 'Davao Superadmin Drop-in',
      venue_id: opts.venues[0].id,
      court_id: opts.courts[0]?.id,
      start_at: '2026-12-20T10:00:00.000Z',
      end_at: '2026-12-20T12:00:00.000Z',
      capacity: 12,
      fee: 200,
      skill_level: 'all',
    })
    expect(createdOp.title).toBe('Davao Superadmin Drop-in')
    expect(demoStore.platformListOpenPlays(DEMO_DAVAO_CLUB_ID, true).some((o) => o.id === createdOp.id)).toBe(true)

    const davaoRoster = demoStore.platformTournamentRoster(DEMO_DAVAO_CLUB_ID)
    expect(davaoRoster.length).toBeGreaterThanOrEqual(3)
    expect(davaoRoster.every((m) => m.email === null && m.phone === null)).toBe(true)

    const createdTour = demoStore.createTournament({
      title: 'Davao Superadmin Cup',
      format: 'round_robin',
      team_size: 2,
      team_mode: 'random_pairs',
      player_ids: davaoRoster.slice(0, 2).map((m) => m.id),
    })
    expect(createdTour.can_manage).toBe(true)
    expect(createdTour.can_score).toBe(true)
    expect(demoStore.listClubTournaments(20).some((t) => t.id === createdTour.tournament.id)).toBe(true)

    demoStore.addTournamentGuest(createdTour.tournament.id, 'Superadmin Guest 1')
    demoStore.addTournamentGuest(createdTour.tournament.id, 'Superadmin Guest 2')
    const started = demoStore.startTournament(createdTour.tournament.id)
    const firstMatch = started.matches[0]
    demoStore.startLiveMatch({ tournament_id: createdTour.tournament.id, match_id: firstMatch.id })
    demoStore.recordLivePoint(createdTour.tournament.id, firstMatch.id, 'rally_a')
    demoStore.finalizeLiveMatch(createdTour.tournament.id, firstMatch.id)

    const actions = demoStore.platformRecentActions(50)
    expect(actions.some((a) => a.club_id === DEMO_DAVAO_CLUB_ID && a.action === 'open_play.create')).toBe(true)
    expect(actions.some((a) => a.club_id === DEMO_DAVAO_CLUB_ID && a.action === 'tournament.create')).toBe(true)
    expect(actions.some((a) => a.club_id === DEMO_DAVAO_CLUB_ID && a.action === 'tournament.start')).toBe(true)
    expect(actions.some((a) => a.club_id === DEMO_DAVAO_CLUB_ID && a.action === 'tournament.match_operate')).toBe(true)

    // Still cannot register as a tournament player
    expect(() =>
      demoStore.registerForTournament({ tournament_id: createdTour.tournament.id, mode: 'solo' }),
    ).toThrow(/platform accounts/i)
  })

  it('supports share settings, payment privacy, waitlist offer cascade, and claim flow', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const ev = demoStore.createTournamentEvent({
      title: 'Share Link Cup',
      divisions: [
        {
          division_label: 'Singles Share Div',
          format: 'single_elimination',
          team_size: 1,
          team_mode: 'fixed',
          registration_open: true,
          max_entries: 2,
          fee_mode: 'per_player',
          entry_fee_php: 300,
          waitlist_enabled: true,
          is_published: false,
          eligibility: 'everyone',
          platform_fee_php: 25,
          waitlist_offer_minutes: 90,
        },
      ],
    })
    const divId = ev.divisions[0].id

    // Draft hidden from public until published
    demoStore.logout()
    expect(demoStore.publicTournament('rally-point-gensan', divId)).toBeNull()

    // Admin publishes share link
    demoStore.login('admin@brinely.info', 'admin123')
    const updated = demoStore.updateTournamentShareSettings({
      tournament_id: divId,
      is_published: true,
      eligibility: 'everyone',
      platform_fee_php: 25,
      waitlist_offer_minutes: 90,
    })
    expect(updated.tournament.is_published).toBe(true)
    expect(updated.tournament.platform_fee_php).toBe(25)
    expect(updated.tournament.waitlist_offer_minutes).toBe(90)

    // Visitor sees details but never club payment methods
    demoStore.logout()
    const pub = demoStore.publicTournament('rally-point-gensan', divId)
    expect(pub).not.toBeNull()
    expect(pub?.payment_methods).toEqual([])

    // Player 1 and Player 2 hold both slots with platform fee included
    demoStore.login('member@brinely.info', 'member123')
    const r1 = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(r1.registration.status).toBe('pending_payment')
    expect(r1.registration.fee_amount).toBe(325)
    expect(r1.registration.platform_fee_php).toBe(25)
    expect(r1.registration.hold_expires_at).toBeTruthy()
    expect(demoStore.publicTournament('rally-point-gensan', divId)?.payment_methods?.length).toBeGreaterThan(0)

    const dbAdd = (id: string, full_name: string, email: string) => {
      const db = load()
      db.profiles.push({ id, email, full_name, role: 'member', created_at: '2026-12-01T00:00:00Z' })
      save(db)
      setDemoPassword(email, 'password123')
    }
    dbAdd('u_tour_filler', 'Tour Filler', 'filler-tour@brinely.info')
    demoStore.login('filler-tour@brinely.info', 'password123')
    const rFill = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(rFill.registration.status).toBe('pending_payment')

    // Player 3 joins waitlist (no payment yet)
    dbAdd('u_tour_waiter', 'Tour Waiter', 'waiter-tour@brinely.info')
    demoStore.login('waiter-tour@brinely.info', 'password123')
    const r2 = demoStore.registerForTournament({ tournament_id: divId, mode: 'solo' })
    expect(r2.registration.status).toBe('waitlisted')
    expect(r2.registration.fee_amount).toBe(0)

    // Player 1 withdraws -> Player 2 receives time-limited offer with recomputed fee
    demoStore.login('member@brinely.info', 'member123')
    demoStore.withdrawTournamentRegistration(r1.registration.id)

    demoStore.login('waiter-tour@brinely.info', 'password123')
    const detailOffered = demoStore.publicTournament('rally-point-gensan', divId)
    expect(detailOffered?.my_registration?.status).toBe('offered')
    expect(detailOffered?.my_registration?.offer_expires_at).toBeTruthy()

    const claimed = demoStore.claimTournamentOffer(r2.registration.id)
    expect(claimed.registration.status).toBe('pending_payment')
    expect(claimed.registration.fee_amount).toBe(325)
    expect(claimed.registration.hold_expires_at).toBeTruthy()

    demoStore.submitTournamentPayment(r2.registration.id, 'GCASH-TOUR-1')
    demoStore.login('staff@brinely.info', 'staff123')
    const confirmed = demoStore.decideTournamentRegistration(r2.registration.id, 'confirm', null)
    expect(confirmed.registration.status).toBe('confirmed')
    expect(confirmed.detail.entries?.some((e) => e.full_name === 'Tour Waiter')).toBe(true)
  })

  it('filters draft divisions on publicTournamentEvent, enforces staff venue grant, and sweeps lapsed holds on clubTournament', () => {
    demoStore.login('admin@brinely.info', 'admin123')

    // Mixed event with one published and one draft division
    const mixed = demoStore.createTournamentEvent({
      title: 'Mixed Share Event',
      venue_id: DEMO_VENUE_ID,
      divisions: [
        { division_label: 'Published Singles', format: 'round_robin', team_size: 1, is_published: true },
        { division_label: 'Draft Singles', format: 'round_robin', team_size: 1, is_published: false },
      ],
    })
    // All-draft event
    const allDraft = demoStore.createTournamentEvent({
      title: 'All Draft Event',
      venue_id: DEMO_VENUE_ID,
      divisions: [
        { division_label: 'Hidden Singles', format: 'round_robin', team_size: 1, is_published: false },
      ],
    })

    // Public event view hides draft divisions and hides all-draft events
    demoStore.logout()
    const pubMixed = demoStore.publicTournamentEvent('rally-point-gensan', mixed.event.id)
    expect(pubMixed?.divisions.map((d) => d.division_label)).toEqual(['Published Singles'])
    expect(demoStore.publicTournamentEvent('rally-point-gensan', allDraft.event.id)).toBeNull()

    expect(pubMixed?.event.division_count).toBe(1)
    expect(demoStore.publicTournament('rally-point-gensan', pubMixed!.divisions[0].id)?.event?.division_count).toBe(1)
    for (const list of [demoStore.listPublicClubTournamentEvents('rally-point-gensan', 50)!, demoStore.listPublicTournamentEvents(null, 60)]) {
      const listed = list.find((event) => event.id === mixed.event.id)
      expect(listed?.division_count).toBe(1)
      expect(listed?.divisions?.map((division) => division.division_label)).toEqual(['Published Singles'])
      expect(list.some((event) => event.id === allDraft.event.id)).toBe(false)
    }

    // Create a paid division in a second venue to test staff venue grant denial
    demoStore.login('admin@brinely.info', 'admin123')
    const db = load()
    const otherVenueId = 'ven_other_branch'
    db.venues.push({
      id: otherVenueId,
      club_id: DEMO_CLUB_ID,
      slug: 'other-branch',
      name: 'Other Branch',
      timezone: 'Asia/Manila',
      open_hour: 6,
      close_hour: 22,
      is_active: true,
    })
    save(db)

    const otherEv = demoStore.createTournamentEvent({
      title: 'Other Branch Cup',
      venue_id: otherVenueId,
      divisions: [
        {
          division_label: 'Branch Singles',
          format: 'round_robin',
          team_size: 1,
          is_published: true,
          registration_open: true,
          max_entries: 4,
          fee_mode: 'per_player',
          entry_fee_php: 200,
        },
      ],
    })
    const otherDivId = otherEv.divisions[0].id

    demoStore.login('member@brinely.info', 'member123')
    const regRes = demoStore.registerForTournament({ tournament_id: otherDivId, mode: 'solo' })
    expect(regRes.registration.status).toBe('pending_payment')

    // Staff without grant on otherVenueId is denied
    demoStore.login('staff@brinely.info', 'staff123')
    expect(() =>
      demoStore.decideTournamentRegistration(regRes.registration.id, 'reject', 'Wrong venue'),
    ).toThrow(/assigned to this location/i)

    // Backdate hold_expires_at and verify authenticated clubTournament sweeps it to expired
    const dbAfter = load()
    const row = (dbAfter.clubTournamentRegistrations ?? []).find((r) => r.id === regRes.registration.id)!
    row.hold_expires_at = new Date(Date.now() - 60000).toISOString()
    save(dbAfter)

    demoStore.login('admin@brinely.info', 'admin123')
    const refreshed = demoStore.clubTournament(otherDivId)
    expect(refreshed.registrations?.find((r) => r.id === regRes.registration.id)?.status).toBe('expired')
  })
})
