import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { demoStore } from '../demoStore'
import { setActiveClubId, setPlatformScopeClubId } from '../clubContext'
import { formatPointRatio } from '../../types'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID } from '../tenant'

describe('leaderboard demo operations', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
    setPlatformScopeClubId(null)
  })

  afterEach(() => {
    setPlatformScopeClubId(null)
  })

  it('derives public rankings with points (+3/+1), tie-breakers, streaks, and zero private fields', () => {
    const board = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)
    expect(board).not.toBeNull()
    expect(board!.total_matches).toBe(6)
    expect(board!.entries.length).toBeGreaterThanOrEqual(6)

    // Ranked by overall Wins -> Points Diff -> Points Ratio (Mia Member: 2W-0L, diff +7 leads Jonah Cruz: 2W-1L, diff +4)
    expect(board!.entries[0]).toMatchObject({
      member_id: 'mem_001',
      full_name: 'Mia Member',
      rank: 1,
      wins: 2,
      losses: 0,
      games_played: 2,
      win_pct: 100,
      score_diff: 7,
      streak: 2,
    })
    expect(board!.entries[0].points_for).toBeGreaterThan(board!.entries[0].points_against ?? 0)
    expect(board!.entries[0].point_ratio).toBeTypeOf('number')
    expect(board!.entries[1]).toMatchObject({
      member_id: 'mem_006',
      full_name: 'Paolo Lim',
      rank: 2,
      wins: 2,
      losses: 0,
      score_diff: 6,
    })
    expect(board!.entries[2]).toMatchObject({
      member_id: 'mem_002',
      full_name: 'Jonah Cruz',
      rank: 3,
      wins: 2,
      losses: 1,
      score_diff: 4,
    })

    for (const entry of board!.entries) {
      const keys = Object.keys(entry)
      for (const forbidden of ['email', 'phone', 'member_code', 'qr_token', 'user_id', 'notes']) {
        expect(keys).not.toContain(forbidden)
      }
    }
  })

  it('filters by period (month vs all) and match format (doubles vs singles)', () => {
    const allTime = demoStore.publicClubLeaderboard('rally-point-gensan', 'all', 'all', 50)
    expect(allTime!.total_matches).toBe(8)

    const singlesOnly = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'singles', 50)
    expect(singlesOnly!.total_matches).toBe(2)
    expect(singlesOnly!.recent_matches.every((m) => m.format === 'singles')).toBe(true)

    const doublesOnly = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'doubles', 50)
    expect(doublesOnly!.total_matches).toBe(4)
    expect(doublesOnly!.recent_matches.every((m) => m.format === 'doubles')).toBe(true)
  })

  it('returns null for unknown or suspended clubs on public endpoints', () => {
    expect(demoStore.publicClubLeaderboard('does-not-exist', 'month', 'all', 20)).toBeNull()
    expect(demoStore.publicPlayerMatches('does-not-exist', 'mem_001', 10)).toBeNull()
    const matches = demoStore.publicPlayerMatches('rally-point-gensan', 'mem_001', 10)
    expect(matches).toHaveLength(3)
  })

  it('enforces designated scorer permissions and validates match inputs', () => {
    demoStore.login('member@brinely.info', 'member123')
    const memberBoard = demoStore.clubLeaderboard('month', 'all', 100)
    expect(memberBoard.can_score).toBe(false)
    expect(memberBoard.my_member_id).toBe('mem_001')
    expect(memberBoard.my_entry?.points).toBe(6)

    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
      }),
    ).toThrow(/designated scorers/i)

    // Designated staff (user_staff) can score 1-tap wins without scores
    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.clubLeaderboard('month', 'all', 100).can_score).toBe(true)

    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_001'],
        winner_side: 'a',
      }),
    ).toThrow(/different players/i)

    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
        score_a: 6,
        score_b: 11,
      }),
    ).toThrow(/higher than the losing/i)

    const recorded = demoStore.recordClubMatch({
      format: 'singles',
      team_a: ['mem_001'],
      team_b: ['mem_003'],
      winner_side: 'a',
      notes: '  Tie break game  ',
    })
    expect(recorded.notes).toBe('Tie break game')

    // Mia Member went from 6 pts to 9 pts
    expect(demoStore.clubLeaderboard('month', 'all', 100).my_entry).toBeNull()
    const afterPublic = demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!
    expect(afterPublic.entries.find((e) => e.member_id === 'mem_001')?.points).toBe(9)

    // Voiding recalculates points back to 6, while retaining voided match for staff/admin
    demoStore.voidClubMatch(recorded.id, 'Entered by mistake')
    expect(
      demoStore.publicClubLeaderboard('rally-point-gensan', 'month', 'all', 50)!
        .entries.find((e) => e.member_id === 'mem_001')?.points,
    ).toBe(6)
    expect(
      demoStore.clubLeaderboard('month', 'all', 100).recent_matches.find((m) => m.id === recorded.id)?.status,
    ).toBe('voided')
  })

  it('lets club admins grant and revoke staff scoring and isolates clubs', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const initialScorers = demoStore.listLeaderboardScorers()
    expect(initialScorers).toHaveLength(1)
    expect(initialScorers[0]).toMatchObject({ user_id: 'user_staff', can_score: true })

    demoStore.setLeaderboardScorer('user_staff', false)
    expect(demoStore.listLeaderboardScorers()[0].can_score).toBe(false)

    demoStore.login('staff@brinely.info', 'staff123')
    expect(demoStore.clubLeaderboard('month', 'all', 100).can_score).toBe(false)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
      }),
    ).toThrow(/designated scorers/i)

    // Switch to Davao club: Gensan matches stay in Gensan, Davao stays isolated
    demoStore.login('davao.admin@brinely.info', 'davao123')
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    const davaoBoard = demoStore.clubLeaderboard('all', 'all', 100)
    expect(davaoBoard.club?.id).toBe(DEMO_DAVAO_CLUB_ID)
    expect(davaoBoard.total_matches).toBe(0)

    // Rejects cross-club player, invalid court, and mismatched score pairs
    const davaoMember = demoStore.members()[0]
    expect(davaoMember).toBeDefined()
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: [davaoMember.id],
        team_b: ['mem_001'],
        winner_side: 'a',
      }),
    ).toThrow(/belong to this club/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: [davaoMember.id],
        team_b: [davaoMember.id],
        winner_side: 'a',
      }),
    ).toThrow(/different players/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'doubles',
        team_a: [davaoMember.id],
        team_b: ['mem_002'],
        winner_side: 'a',
      }),
    ).toThrow(/2 player/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: [davaoMember.id],
        team_b: [davaoMember.id],
        winner_side: 'a',
        score_a: 11,
        score_b: null,
      }),
    ).toThrow(/different players/i)
    expect(() => demoStore.voidClubMatch('missing-match')).toThrow(/not found/i)

    setActiveClubId(DEMO_CLUB_ID)
  })

  it('validates score pairs, non-existent courts/venues, and non-staff scorer assignment', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.setLeaderboardScorer('user_member', true)).toThrow(/Active staff member/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
        score_a: 11,
        score_b: null,
      }),
    ).toThrow(/scores for both teams/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
        score_a: 105,
        score_b: 5,
      }),
    ).toThrow(/between 0 and 99/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
        court_id: 'no-such-court',
      }),
    ).toThrow(/Court not found/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
        venue_id: 'no-such-venue',
      }),
    ).toThrow(/Venue not found/i)

    const withCourt = demoStore.recordClubMatch({
      format: 'doubles',
      team_a: ['mem_001', 'mem_002'],
      team_b: ['mem_004', 'mem_005'],
      winner_side: 'b',
      score_a: 9,
      score_b: 11,
      court_id: 'court_1',
    })
    expect(withCourt.court_name).toBe('Court A')
    expect(withCourt.winner_side).toBe('b')
  })

  it('lets platform superadmin manage a scoped club leaderboard with audit logging', () => {
    demoStore.login('superadmin@brinely.info', 'superadmin123')

    // Missing explicit club scope is denied across reads and writes
    expect(() => demoStore.clubLeaderboard('month', 'all', 100)).toThrow(/Select a club first/i)
    expect(() =>
      demoStore.recordClubMatch({
        format: 'singles',
        team_a: ['mem_001'],
        team_b: ['mem_002'],
        winner_side: 'a',
      }),
    ).toThrow(/Select a club first/i)
    expect(() => demoStore.listLeaderboardScorers()).toThrow(/Select a club first/i)

    // Scoping to Gensan allows full leaderboard management + writes audit entries
    setPlatformScopeClubId(DEMO_CLUB_ID)
    const board = demoStore.clubLeaderboard('month', 'all', 100)
    expect(board.club?.id).toBe(DEMO_CLUB_ID)
    expect(board.can_score).toBe(true)

    const recorded = demoStore.recordClubMatch({
      format: 'singles',
      team_a: ['mem_001'],
      team_b: ['mem_003'],
      winner_side: 'a',
      score_a: 11,
      score_b: 4,
    })
    expect(recorded.status).toBe('completed')

    demoStore.voidClubMatch(recorded.id, 'Duplicate entry')
    const afterVoid = demoStore.clubLeaderboard('month', 'all', 100)
    expect(afterVoid.recent_matches.find((m) => m.id === recorded.id)?.status).toBe('voided')

    const scorers = demoStore.listLeaderboardScorers()
    expect(scorers.some((s) => s.user_id === 'user_staff')).toBe(true)
    demoStore.setLeaderboardScorer('user_staff', false)
    expect(demoStore.listLeaderboardScorers().find((s) => s.user_id === 'user_staff')?.can_score).toBe(false)

    const actions = demoStore.platformRecentActions(20).map((a) => a.action)
    expect(actions).toContain('leaderboard.match_record')
    expect(actions).toContain('leaderboard.match_void')
    expect(actions).toContain('leaderboard.scorer_set')

    // Switching scope to Davao isolates data
    setPlatformScopeClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.clubLeaderboard('all', 'all', 100).club?.id).toBe(DEMO_DAVAO_CLUB_ID)
  })

  it('breaks Wins and Points Difference ties using Points Ratio (including shutouts)', () => {
    demoStore.login('davao.admin@brinely.info', 'davao123')
    for (const name of ['Ratio A', 'Ratio B', 'Ratio C', 'Ratio D']) {
      demoStore.upsertMember({ full_name: name, membership_type: 'standard' })
    }
    const roster = demoStore.members().filter((m) => m.full_name.startsWith('Ratio '))
    const [m1, m2, m3, m4] = roster

    // m1 beats m3 15-7 (1W, diff +8, ratio 2.14)
    demoStore.recordClubMatch({
      format: 'singles',
      team_a: [m1.id],
      team_b: [m3.id],
      winner_side: 'a',
      score_a: 15,
      score_b: 7,
    })
    // m2 beats m4 11-3 (1W, diff +8, ratio 3.67) -> ranks ahead of m1!
    demoStore.recordClubMatch({
      format: 'singles',
      team_a: [m2.id],
      team_b: [m4.id],
      winner_side: 'a',
      score_a: 11,
      score_b: 3,
    })

    const board = demoStore.clubLeaderboard('all', 'singles', 100)
    expect(board.entries[0].member_id).toBe(m2.id)
    expect(board.entries[0].points_for).toBe(11)
    expect(board.entries[0].points_against).toBe(3)
    expect(board.entries[0].point_ratio).toBe(3.67)
    expect(board.entries[1].member_id).toBe(m1.id)
    expect(board.entries[1].point_ratio).toBe(2.14)

    expect(formatPointRatio(22, 3)).toBe('7.33')
    expect(formatPointRatio(22, 5)).toBe('4.40')
    expect(formatPointRatio(11, 0)).toBe('Perfect')
    expect(formatPointRatio(0, 0)).toBe('—')
  })
})
