import { describe, expect, it } from 'vitest'
import {
  buildRallyCourtList,
  evaluateRallyScore,
  formatRallyRuleSummary,
  isRallyGameWon,
  resolveMatchRules,
} from './rallyRules'
import type { RallyCourtOption } from '../types'

describe('rallyRules', () => {
  it('resolves match rules from match snapshot before session defaults', () => {
    const resolved = resolveMatchRules(
      {
        live_scoring_mode: 'side_out',
        live_win_by_two: true,
        target_points: 11,
        team_size: 2,
      },
      {
        scoring_mode: 'rally',
        scoring_target: 7,
        win_by_two: false,
        team_size: 1,
      },
    )
    expect(resolved).toEqual({
      scoringMode: 'side_out',
      targetPoints: 11,
      winByTwo: true,
      teamSize: 2,
    })
    expect(formatRallyRuleSummary(resolved)).toBe('Side-out · To 11 · Win by 2')
  })

  it('falls back to session rules when match snapshot fields are absent', () => {
    const resolved = resolveMatchRules(
      {},
      {
        scoring_mode: 'rally',
        scoring_target: 7,
        win_by_two: false,
        team_size: 1,
      },
    )
    expect(resolved).toEqual({
      scoringMode: 'rally',
      targetPoints: 7,
      winByTwo: false,
      teamSize: 1,
    })
    expect(formatRallyRuleSummary(resolved)).toBe('Rally · To 7 · Win by 1')
  })

  it('evaluates 11-10 as a valid win with Win by 1 and needs_margin with Win by 2', () => {
    expect(evaluateRallyScore(11, 10, 11, false)).toEqual({ status: 'valid_win', winner: 'a' })
    expect(isRallyGameWon(11, 10, 11, false)).toBe(true)

    const winByTwo = evaluateRallyScore(11, 10, 11, true)
    expect(winByTwo.status).toBe('needs_margin')
    expect(winByTwo.winner).toBe('a')
    expect(winByTwo.message).toMatch(/Win by 2/i)
    expect(isRallyGameWon(11, 10, 11, true)).toBe(false)

    expect(evaluateRallyScore(12, 10, 11, true)).toEqual({ status: 'valid_win', winner: 'a' })
    expect(isRallyGameWon(12, 10, 11, true)).toBe(true)
  })

  it('supports custom target points and flags below_target, tie, and invalid scores', () => {
    expect(evaluateRallyScore(7, 5, 7, true)).toEqual({ status: 'valid_win', winner: 'a' })
    expect(evaluateRallyScore(6, 7, 7, false)).toEqual({ status: 'valid_win', winner: 'b' })
    expect(evaluateRallyScore(7, 6, 7, true).status).toBe('needs_margin')

    const early = evaluateRallyScore(6, 4, 11, false)
    expect(early.status).toBe('below_target')
    expect(early.winner).toBe('a')
    expect(early.message).toMatch(/Ended early/i)

    expect(evaluateRallyScore(9, 9, 11, false).status).toBe('tie')
    expect(evaluateRallyScore(-1, 5, 11, false).status).toBe('invalid')
    expect(evaluateRallyScore(11.5, 5, 11, false).status).toBe('invalid')
    expect(evaluateRallyScore(100, 5, 11, false).status).toBe('invalid')
  })

  it('builds virtual Court 1..N labels when a venue has no courts listed', () => {
    const virtual = buildRallyCourtList([], [], 3)
    expect(virtual).toEqual([
      { id: '', name: 'Court 1', status: 'available' },
      { id: '', name: 'Court 2', status: 'available' },
      { id: '', name: 'Court 3', status: 'available' },
    ])
  })

  it('uses selected venue courts or returns virtual Court 1..N in Open floor mode', () => {
    const venueCourts: RallyCourtOption[] = [
      { id: 'c1', name: 'Court A', status: 'available' },
      { id: 'c2', name: 'Court B', status: 'available' },
      { id: 'c3', name: 'Court C', status: 'available' },
    ]
    expect(buildRallyCourtList(venueCourts, ['c2', 'c3'], 2).map((c) => c.id)).toEqual(['c2', 'c3'])
    expect(buildRallyCourtList(venueCourts, [], 2)).toEqual([
      { id: '', name: 'Court 1', status: 'available' },
      { id: '', name: 'Court 2', status: 'available' },
    ])
  })
})
