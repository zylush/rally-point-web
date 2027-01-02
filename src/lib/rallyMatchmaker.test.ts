import { describe, expect, it } from 'vitest'
import { generateNextRallyMatches } from './rallyMatchmaker'
import type { RallyCourtOption, RallyMatch, RallyPlayer } from '../types'

function makePlayer(id: string, name: string, overrides: Partial<RallyPlayer> = {}): RallyPlayer {
  return {
    id,
    rally_session_id: 'rs-1',
    display_name: name,
    public_display_name: name,
    skill_rating: 1200,
    is_active: true,
    games_played: 0,
    wins: 0,
    losses: 0,
    points_for: 0,
    points_against: 0,
    score_diff: 0,
    win_streak: 0,
    last_played_round: 0,
    ...overrides,
  }
}

const courts: RallyCourtOption[] = [
  { id: 'c1', name: 'Court 1', status: 'available' },
  { id: 'c2', name: 'Court 2', status: 'available' },
]

describe('rallyMatchmaker', () => {
  it('assigns players with fewest games first in fair rotation doubles', () => {
    const players = [
      makePlayer('p1', 'Alice', { games_played: 3, last_played_round: 3 }),
      makePlayer('p2', 'Bob', { games_played: 0, last_played_round: 0 }),
      makePlayer('p3', 'Cara', { games_played: 0, last_played_round: 0 }),
      makePlayer('p4', 'Dan', { games_played: 1, last_played_round: 1 }),
      makePlayer('p5', 'Eve', { games_played: 0, last_played_round: 0 }),
    ]
    const drafts = generateNextRallyMatches({
      mode: 'fair_rotation',
      teamSize: 2,
      courts: [courts[0]],
      players,
      matches: [],
    })
    expect(drafts).toHaveLength(1)
    const picked = [...drafts[0].team_a_player_ids, ...drafts[0].team_b_player_ids]
    expect(picked).toContain('p2')
    expect(picked).toContain('p3')
    expect(picked).toContain('p5')
    expect(picked).toContain('p4')
    expect(picked).not.toContain('p1')
  })

  it('avoids repeating previous partners when rotating the same four players', () => {
    const players = [
      makePlayer('p1', 'A'),
      makePlayer('p2', 'B'),
      makePlayer('p3', 'C'),
      makePlayer('p4', 'D'),
    ]
    const history: RallyMatch[] = [
      {
        id: 'm1',
        rally_session_id: 'rs-1',
        round_number: 1,
        court_id: 'c1',
        court_name: 'Court 1',
        status: 'completed',
        team_a_player_ids: ['p1', 'p2'],
        team_b_player_ids: ['p3', 'p4'],
        score_a: 11,
        score_b: 7,
        winner_side: 'a',
        started_at: '2026-12-23T01:00:00Z',
        completed_at: '2026-12-23T01:15:00Z',
      },
    ]
    const drafts = generateNextRallyMatches({
      mode: 'fair_rotation',
      teamSize: 2,
      courts: [courts[0]],
      players,
      matches: history,
    })
    const teamA = new Set(drafts[0].team_a_player_ids)
    expect(teamA.has('p1') && teamA.has('p2')).toBe(false)
    expect(teamA.has('p3') && teamA.has('p4')).toBe(false)
  })

  it('keeps winners on court in King of the Court until streak cap is reached', () => {
    const players = [
      makePlayer('p1', 'King1', { win_streak: 1, games_played: 1, last_played_round: 1 }),
      makePlayer('p2', 'King2', { win_streak: 1, games_played: 1, last_played_round: 1 }),
      makePlayer('p3', 'Chal1', { games_played: 0 }),
      makePlayer('p4', 'Chal2', { games_played: 0 }),
    ]
    const last: RallyMatch[] = [
      {
        id: 'm1',
        rally_session_id: 'rs-1',
        round_number: 1,
        court_id: 'c1',
        court_name: 'Court 1',
        status: 'completed',
        team_a_player_ids: ['p1', 'p2'],
        team_b_player_ids: ['p3', 'p4'],
        score_a: 11,
        score_b: 4,
        winner_side: 'a',
        started_at: '2026-12-23T01:00:00Z',
        completed_at: '2026-12-23T01:15:00Z',
      },
    ]
    const staying = generateNextRallyMatches({
      mode: 'king_of_the_court',
      teamSize: 2,
      courts: [courts[0]],
      players,
      matches: last,
      kotcStreakCap: 3,
    })
    expect(staying[0].team_a_player_ids).toEqual(['p1', 'p2'])
    expect(staying[0].team_b_player_ids).toEqual(['p3', 'p4'])

    // Once streak reaches cap, kings rotate out
    const cappedPlayers = players.map((p) => (p.id === 'p1' || p.id === 'p2' ? { ...p, win_streak: 3 } : p))
    const rotated = generateNextRallyMatches({
      mode: 'king_of_the_court',
      teamSize: 2,
      courts: [courts[0]],
      players: cappedPlayers,
      matches: last,
      kotcStreakCap: 3,
    })
    expect(rotated[0].team_a_player_ids).not.toEqual(['p1', 'p2'])
  })

  it('generates matches across virtual courts (empty id) for both Random Rotation and King of the Court', () => {
    const virtualCourts: RallyCourtOption[] = [
      { id: '', name: 'Court 1', status: 'available' },
      { id: '', name: 'Court 2', status: 'available' },
    ]
    const players = [
      makePlayer('p1', 'A'),
      makePlayer('p2', 'B'),
      makePlayer('p3', 'C'),
      makePlayer('p4', 'D'),
      makePlayer('p5', 'E'),
      makePlayer('p6', 'F'),
      makePlayer('p7', 'G'),
      makePlayer('p8', 'H'),
    ]

    const randomDrafts = generateNextRallyMatches({
      mode: 'fair_rotation',
      teamSize: 2,
      courts: virtualCourts,
      players,
      matches: [],
    })
    expect(randomDrafts.map((d) => d.court_name)).toEqual(['Court 1', 'Court 2'])
    expect(randomDrafts.every((d) => d.court_id === '')).toBe(true)

    const running: RallyMatch[] = [
      {
        id: 'm1',
        rally_session_id: 'rs-1',
        round_number: 1,
        court_id: null,
        court_name: 'Court 1',
        status: 'playing',
        team_a_player_ids: ['p1', 'p2'],
        team_b_player_ids: ['p3', 'p4'],
        started_at: '2026-12-23T01:00:00Z',
      },
    ]
    const kotcDrafts = generateNextRallyMatches({
      mode: 'king_of_the_court',
      teamSize: 2,
      courts: virtualCourts,
      players,
      matches: running,
      kotcStreakCap: 3,
    })
    expect(kotcDrafts).toHaveLength(1)
    expect(kotcDrafts[0].court_name).toBe('Court 2')
    expect(kotcDrafts[0].court_id).toBe('')
  })

  it('never pairs offline or removed players, including KOTC winners who checked out', () => {
    const players: RallyPlayer[] = [
      { ...makePlayer('p1', 'Winner Out', { wins: 1, win_streak: 1 }), is_active: false, attendance_status: 'offline' },
      { ...makePlayer('p2', 'Winner In', { wins: 1, win_streak: 1 }), is_active: true, attendance_status: 'checked_in' },
      { ...makePlayer('p3', 'Removed Player'), is_active: false, attendance_status: 'removed' },
      { ...makePlayer('p4', 'Ready 1'), is_active: true, attendance_status: 'checked_in' },
      { ...makePlayer('p5', 'Ready 2'), is_active: true, attendance_status: 'checked_in' },
      { ...makePlayer('p6', 'Ready 3'), is_active: true, attendance_status: 'checked_in' },
    ]
    const completed: RallyMatch[] = [
      {
        id: 'm1',
        rally_session_id: 'rs-1',
        round_number: 1,
        court_id: 'c1',
        court_name: 'Court 1',
        status: 'completed',
        team_a_player_ids: ['p1', 'p2'],
        team_b_player_ids: ['p4', 'p5'],
        score_a: 11,
        score_b: 7,
        winner_side: 'a',
        started_at: '2026-12-23T01:00:00Z',
        completed_at: '2026-12-23T01:15:00Z',
      },
    ]

    const drafts = generateNextRallyMatches({
      mode: 'king_of_the_court',
      teamSize: 2,
      courts: [{ id: 'c1', name: 'Court 1', status: 'available' }],
      players,
      matches: completed,
      kotcStreakCap: 3,
    })

    expect(drafts).toHaveLength(1)
    const picked = [...drafts[0].team_a_player_ids, ...drafts[0].team_b_player_ids]
    expect(picked).not.toContain('p1')
    expect(picked).not.toContain('p3')
    expect(new Set(picked)).toEqual(new Set(['p2', 'p4', 'p5', 'p6']))
  })
})
